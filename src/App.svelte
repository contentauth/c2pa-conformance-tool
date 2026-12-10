<svelte:head>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin="anonymous" >
  <link href="https://fonts.googleapis.com/css2?family=Inter:ital,opsz,wght@0,14..32,100..900;1,14..32,100..900&display=swap" rel="stylesheet">
</svelte:head>

<script lang="ts">
  import { onMount, tick } from 'svelte'
  import FileUpload from './lib/FileUpload.svelte'
  import ReportViewer from './lib/ReportViewer.svelte'
  import CertificateManager from './lib/CertificateManager.svelte'
  import { processFile, processSidecarWithAsset, isSidecarFile, processRemoteManifest, revalidateRemoteManifest } from './lib/c2pa'
  import { testTrustListFetch } from './lib/trustListTest'
  import { readSourceParam, fetchSourceFile, clearSourceParam } from './lib/sourceUrl'
  import type { ConformanceReport } from './lib/types'

  type Page = 'main' | 'test-certificates'
  // 'embedded' = normal asset with in-band manifest.
  // 'sidecar+asset' = user supplied both the .c2pa and the asset; manifest is
  //   read from the sidecar and the asset is shown for context only.
  // 'sidecar-only' = user supplied a .c2pa without the asset; manifest is
  //   parsed and inspected directly.
  type ValidationMode = 'embedded' | 'sidecar+asset' | 'sidecar-only'
  type FocusableFileUpload = { focus: () => void }

  let report: ConformanceReport | null = null
  let error: string | null = null
  let noManifest = false
  let processing = false
  let globalDragOver = false
  let testCertificates: string[] = []
  let usedTestCertificates = false
  let selectedFile: File | null = null
  let sidecarFile: File | null = null       // companion file when we processed a sidecar+asset pair
  let pendingSidecar: File | null = null    // sidecar dropped, waiting for user to supply the asset
  let pendingRemoteManifestUrl: string | null = null  // asset has no embedded manifest, only a remote reference — awaiting consent to fetch
  let remoteManifestBytes: Uint8Array | null = null   // cached bytes once fetched, so reprocessing doesn't re-fetch or re-prompt
  let remoteManifestUrl: string | null = null          // URL the cached bytes above came from
  let validationMode: ValidationMode = 'embedded'
  let darkMode = false
  let infoSectionExpanded = false
  let testModeEnabled = false
  let testRootLoaded = false
  let processingStatus = 'Processing file...'
  let currentPage: Page = 'main'
  let menuOpen = false
  let remoteManifestConsentPanel: HTMLDivElement
  let processingRegion: HTMLDivElement
  let resultsRegion: HTMLDivElement
  let errorRegion: HTMLDivElement
  let mainFileUpload: FocusableFileUpload | null = null
  // Set while a file named by ?source=<url> is loading or shown, so the
  // report can say where it came from. Cleared when the user picks a file.
  let sourceUrl: string | null = null
  let loadingFromSource = false
  // Test trust list fetching on component mount
  onMount(() => {
    console.log('=== C2PA Conformance Tool Initialized ===')
    testTrustListFetch().catch(err => {
      console.warn('Trust list fetch test failed:', err)
    })

    // Initialize dark mode from localStorage or system preference
    const savedTheme = localStorage.getItem('theme')
    if (savedTheme === 'dark') {
      darkMode = true
      document.documentElement.classList.add('dark')
    } else if (savedTheme === 'light') {
      darkMode = false
      document.documentElement.classList.remove('dark')
    } else {
      const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches
      darkMode = prefersDark
      if (prefersDark) {
        document.documentElement.classList.add('dark')
      }
    }

    const infoExpanded = sessionStorage.getItem('infoSectionExpanded')
    if (infoExpanded === 'true') infoSectionExpanded = true

    // ?source=<url> loads a file from the web instead of a drag and drop,
    // matching verify.contentauthenticity.org.
    const source = readSourceParam(window.location.search)
    if (source) void loadFromSource(source)

    const preventDefaults = (e: DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
    }

    const handleWindowDrop = (e: DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      globalDragOver = false
      const files = e.dataTransfer?.files
      if (files && files.length > 0) {
        void handleFilesDropped(Array.from(files))
      }
    }

    const handleWindowDragLeave = (e: DragEvent) => {
      if (!e.relatedTarget || e.relatedTarget === null) {
        globalDragOver = false
      }
    }

    const handleFileSelectedEvent = (e: Event) => {
      const customEvent = e as CustomEvent<File>
      void handleFilesDropped([customEvent.detail])
    }

    window.addEventListener('dragover', preventDefaults, false)
    window.addEventListener('dragleave', handleWindowDragLeave, false)
    window.addEventListener('drop', handleWindowDrop, false)
    window.addEventListener('file-selected', handleFileSelectedEvent as EventListener)

    return () => {
      window.removeEventListener('dragover', preventDefaults, false)
      window.removeEventListener('dragleave', handleWindowDragLeave, false)
      window.removeEventListener('drop', handleWindowDrop, false)
      window.removeEventListener('file-selected', handleFileSelectedEvent as EventListener)
    }
  })

  /**
   * Entry point for any drop. Handles three pairing cases:
   *   1. Two files dropped together, exactly one a .c2pa → auto-pair.
   *   2. A single .c2pa, sidecar+asset supported, nothing pending → enter
   *      "awaiting asset" state (show a prompt, don't process yet).
   *   3. A single asset while a sidecar is pending → pair them.
   *   4. Anything else → fall through to single-file processing.
   */
  async function loadFromSource(source: { url: string } | { error: string }) {
    currentPage = 'main'
    report = null
    noManifest = false
    if ('error' in source) {
      error = source.error
      return
    }
    sourceUrl = source.url
    error = null
    processing = true
    processingStatus = `Downloading from ${new URL(source.url).host}…`
    try {
      const file = await fetchSourceFile(source.url)
      loadingFromSource = true
      await handleFilesDropped([file])
    } catch (err) {
      processing = false
      processingStatus = 'Processing file...'
      sourceUrl = null
      error = err instanceof Error ? err.message : String(err)
    } finally {
      loadingFromSource = false
    }
  }

  async function handleFilesDropped(files: File[]) {
    if (files.length === 0) return
    // A file the user picked replaces one loaded from ?source=, so drop the
    // parameter: the address bar should never name a different file.
    if (!loadingFromSource && sourceUrl) {
      sourceUrl = null
      clearSourceParam()
    }

    // Case 1: Exactly one sidecar + one asset dropped together → pair them.
    if (files.length >= 2) {
      const sidecars = files.filter(isSidecarFile)
      const assets = files.filter(f => !isSidecarFile(f))
      if (sidecars.length === 1 && assets.length === 1) {
        await processSidecarPair(sidecars[0], assets[0])
        return
      }
    }

    const file = files[0]

    // Case 3: Pending sidecar + user supplied an asset → pair them.
    if (pendingSidecar && !isSidecarFile(file)) {
      await processSidecarPair(pendingSidecar, file)
      return
    }

    // Case 2: Single sidecar, no asset yet → park it and prompt for the asset.
    // We do this regardless of sidecarSupported so that even the packaged-SDK
    // fallback path (no local WASM) shows the pairing prompt.
    if (isSidecarFile(file) && !pendingSidecar) {
      pendingSidecar = file
      selectedFile = file
      report = null
      error = null
      noManifest = false
      processing = false
      currentPage = 'main'
      menuOpen = false
      return
    }

    // Case 4 (default): single-file processing. Covers plain assets and —
    //   when sidecar+asset validation isn't available — lone .c2pa files
    //   which we just inspect without hash verification.
    await handleFileSelect({ detail: file } as CustomEvent<File>)
  }

  async function handleFileSelect(event: CustomEvent<File>) {
    const file = event.detail
    console.log('📄 File selected:', file.name, file.type, file.size, 'bytes')

    // Navigate to main view if on a sub-page
    currentPage = 'main'
    menuOpen = false

    processing = true
    error = null
    noManifest = false
    report = null
    selectedFile = file
    sidecarFile = null
    pendingSidecar = null
    pendingRemoteManifestUrl = null
    remoteManifestBytes = null
    remoteManifestUrl = null
    validationMode = isSidecarFile(file) ? 'sidecar-only' : 'embedded'
    usedTestCertificates = testCertificates.length > 0

    try {
      console.log('⏳ Starting file processing...')
      processingStatus = 'Initializing C2PA SDK...'
      await new Promise(resolve => setTimeout(resolve, 100))

      processingStatus = 'Fetching trust lists...'
      await new Promise(resolve => setTimeout(resolve, 100))

      processingStatus = 'Validating signatures...'
      if (testCertificates.length > 0) {
        console.log('⚠️  Using', testCertificates.length, 'test certificate(s)')
      }

      report = await processFile(file, testCertificates)

      processingStatus = 'Building report...'
      await new Promise(resolve => setTimeout(resolve, 100))

      console.log('✅ File processed successfully:', report)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'An error occurred processing the file'
      const remoteManifestMatch = msg.match(/^Remote manifest reference: (.+)$/)
      if (remoteManifestMatch) {
        pendingRemoteManifestUrl = remoteManifestMatch[1]
      } else if (msg.includes('No C2PA manifest')) {
        noManifest = true
      } else {
        error = msg
      }
      console.error('❌ Error processing file:', err)
    } finally {
      console.log('🏁 Processing complete. Report:', !!report, 'Error:', !!error)
      processing = false
      processingStatus = 'Processing file...'
      if (pendingRemoteManifestUrl) {
        await tick()
        remoteManifestConsentPanel?.focus()
      }
    }
  }

  async function processSidecarPair(sidecar: File, asset: File) {
    console.log('🔗 Pairing sidecar with asset:', sidecar.name, '+', asset.name)

    currentPage = 'main'
    menuOpen = false

    processing = true
    error = null
    noManifest = false
    report = null
    selectedFile = asset
    sidecarFile = sidecar
    pendingSidecar = null
    pendingRemoteManifestUrl = null
    remoteManifestBytes = null
    remoteManifestUrl = null
    validationMode = 'sidecar+asset'
    usedTestCertificates = testCertificates.length > 0

    try {
      processingStatus = 'Initializing C2PA SDK...'
      await new Promise(resolve => setTimeout(resolve, 100))

      processingStatus = 'Validating manifest against asset...'
      report = await processSidecarWithAsset(sidecar, asset, testCertificates)

      processingStatus = 'Building report...'
      await new Promise(resolve => setTimeout(resolve, 100))
      console.log('✅ Sidecar+asset processed successfully:', report)
    } catch (err) {
      // Sidecar files should always contain a manifest — failures are errors, not "no credentials".
      error = err instanceof Error ? err.message : 'An error occurred processing the files'
      console.error('❌ Error processing sidecar pair:', err)
    } finally {
      processing = false
      processingStatus = 'Processing file...'
    }
  }

  function cancelPendingSidecar() {
    pendingSidecar = null
    selectedFile = null
  }

  async function declineRemoteManifest() {
    pendingRemoteManifestUrl = null
    selectedFile = null
    await tick()
    mainFileUpload?.focus()
  }

  async function fetchRemoteManifest() {
    if (!selectedFile || !pendingRemoteManifestUrl) return
    const url = pendingRemoteManifestUrl
    pendingRemoteManifestUrl = null
    processing = true
    error = null
    processingStatus = 'Fetching remote manifest...'
    await tick()
    processingRegion?.focus()
    try {
      const { report: fetchedReport, manifestBytes } = await processRemoteManifest(selectedFile, url, testCertificates)
      report = fetchedReport
      remoteManifestBytes = manifestBytes
      remoteManifestUrl = url
      console.log('✅ Remote manifest fetched and validated:', url)
    } catch (err) {
      error = err instanceof Error ? err.message : 'An error occurred fetching the remote manifest'
      console.error('❌ Error fetching remote manifest:', err)
    } finally {
      processing = false
      processingStatus = 'Processing file...'
      await tick()
      if (report) {
        resultsRegion?.focus()
      } else if (error) {
        errorRegion?.focus()
      }
    }
  }

  function inspectSidecarWithoutAsset() {
    if (!pendingSidecar) return
    const sidecar = pendingSidecar
    pendingSidecar = null
    void handleFileSelect({ detail: sidecar } as CustomEvent<File>)
  }

  async function reprocessCurrentFile() {
    if (!selectedFile || !report) return
    processing = true
    error = null
    noManifest = false
    report = null
    usedTestCertificates = testCertificates.length > 0
    try {
      await new Promise(resolve => setTimeout(resolve, 0))
      if (remoteManifestBytes && remoteManifestUrl) {
        report = await revalidateRemoteManifest(selectedFile, remoteManifestBytes, remoteManifestUrl, testCertificates)
      } else if (sidecarFile) {
        report = await processSidecarWithAsset(sidecarFile, selectedFile, testCertificates)
      } else {
        report = await processFile(selectedFile, testCertificates)
      }
      console.log('✅ File reprocessed successfully')
    } catch (err) {
      error = err instanceof Error ? err.message : 'An error occurred processing the file'
      console.error('❌ Error reprocessing file:', err)
    } finally {
      processing = false
    }
  }

  async function handleTestModeChanged(event: CustomEvent<{ enabled: boolean; rootLoaded: boolean }>) {
    testModeEnabled = event.detail.enabled
    testRootLoaded = event.detail.rootLoaded
    if (selectedFile && report) {
      console.log('🔄 Test mode changed, reprocessing file...')
      await reprocessCurrentFile()
    }
  }

  async function handleCertificatesUpdated(event: CustomEvent<string[]>) {
    console.log('🔔 handleCertificatesUpdated called with', event.detail.length, 'certificates')
    testCertificates = event.detail
    if (selectedFile && report) {
      console.log('🔄 Reprocessing file with updated certificates...')
      await reprocessCurrentFile()
    }
  }

  function handleGlobalDragEnter(event: DragEvent) {
    event.preventDefault()
    event.stopPropagation()
    globalDragOver = true
  }

  function handleGlobalDragOver(event: DragEvent) {
    event.preventDefault()
    event.stopPropagation()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
    globalDragOver = true
  }

  function handleGlobalDragLeave(event: DragEvent) {
    event.preventDefault()
    event.stopPropagation()
    if (event.target === document.body || !(event.target instanceof Node) || !document.body.contains(event.relatedTarget as Node)) {
      globalDragOver = false
    }
  }

  function handleGlobalDrop(event: DragEvent) {
    event.preventDefault()
    event.stopPropagation()
    globalDragOver = false
    const files = event.dataTransfer?.files
    if (files && files.length > 0) {
      void handleFilesDropped(Array.from(files))
    }
  }

  function resetToHome() {
    report = null
    error = null
    noManifest = false
    processing = false
    selectedFile = null
    pendingRemoteManifestUrl = null
    remoteManifestBytes = null
    remoteManifestUrl = null
    currentPage = 'main'
    menuOpen = false
  }

  function navigateTo(page: Page) {
    currentPage = page
    menuOpen = false
  }

  function toggleDarkMode() {
    darkMode = !darkMode
    if (darkMode) {
      document.documentElement.classList.add('dark')
      localStorage.setItem('theme', 'dark')
    } else {
      document.documentElement.classList.remove('dark')
      localStorage.setItem('theme', 'light')
    }
  }

  function toggleInfoSection() {
    infoSectionExpanded = !infoSectionExpanded
    sessionStorage.setItem('infoSectionExpanded', String(infoSectionExpanded))
  }
</script>

<main
  on:dragenter={handleGlobalDragEnter}
  on:dragover={handleGlobalDragOver}
  on:dragleave={handleGlobalDragLeave}
  on:drop={handleGlobalDrop}
  class="relative min-h-screen flex flex-col"
  class:pointer-events-none={globalDragOver}
>
  {#if globalDragOver}
    <div class="fixed inset-0 z-50 flex items-center justify-center bg-gradient-to-br from-blue-100 to-blue-100 dark:from-gray-700 dark:to-gray-800 bg-opacity-98 backdrop-blur-md transition-all duration-100">
      <div class="text-center text-blue-900 dark:text-white">
        <div class="mb-8 animate-bounce">
          <div class="inline-flex items-center justify-center w-32 h-32 bg-blue-900 dark:bg-gray-600 rounded-2xl shadow-lg">
            <svg class="w-20 h-20 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path stroke="none" d="M0 0h24v24H0z" fill="none"/><path d="M7 18a4.6 4.4 0 0 1 0 -9a5 4.5 0 0 1 11 2h1a3.5 3.5 0 0 1 0 7h-1" /><path d="M9 15l3 -3l3 3" /><path d="M12 12l0 9" /></svg>
          </div>
        </div>
        <p class="text-3xl font-bold mb-4">Drop file to analyze</p>
        <p class="text-xl opacity-90">We'll validate it instantly</p>
      </div>
    </div>
  {/if}

  <!-- Navigation Bar (always shown) -->
  <nav class="bg-white dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700 shadow-sm sticky top-0 z-40 backdrop-blur-sm bg-white/95 dark:bg-gray-800/95">
    <div class="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8">
      <div class="flex items-center justify-between h-16 gap-4">
        <!-- Left: Title (clickable to return home) -->
        <div class="flex items-center justify-start flex-1">
          {#if report || processing || currentPage !== 'main'}
            <h1>
              <button
                on:click={resetToHome}
                class="flex items-center gap-2 text-xl font-bold text-gray-900 dark:text-white hover:text-blue-600 dark:hover:text-gray-300 transition-colors duration-200 cursor-pointer"
                aria-label="Return to home"
              >
                C2PA Verify
                <span class="badge tracking-wide bg-gray-200 text-gray-700 dark:bg-blue-900/60 dark:text-blue-300">Beta</span>
              </button>
            </h1>
          {:else}
            <h1 class="flex items-center gap-2 text-xl font-bold text-gray-900 dark:text-white">
              C2PA Verify
              <span class="badge tracking-wide bg-gray-200 text-gray-700 dark:bg-blue-900/60 dark:text-blue-300">Beta</span>
            </h1>
          {/if}
        </div>

        <!-- Right: Test Mode Badge + Dark mode toggle + C2PA Logo + Hamburger -->
        <div class="flex items-center justify-end gap-4">
          {#if testModeEnabled}
            <button
              on:click={() => navigateTo('test-certificates')}
              class="btn btn-warning"
              title="Test mode active - click to manage certificates"
            >
              <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path stroke="none" d="M0 0h24v24H0z" fill="none"/><path d="M9 3l6 0" /><path d="M10 9l4 0" /><path d="M10 3v6l-4 11a.7 .7 0 0 0 .5 1h11a.7 .7 0 0 0 .5 -1l-4 -11v-6" /></svg>
              Test Mode ({testCertificates.length})
            </button>
          {/if}
          <button
            on:click={toggleDarkMode}
            class="btn-icon group"
            aria-label="Toggle dark mode"
            title={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
          >
            {#if darkMode}
              <svg class="w-5 h-5 text-blue-500 group-hover:text-blue-400 transition-colors" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path stroke="none" d="M0 0h24v24H0z" fill="none"/><path d="M12 3c.132 0 .263 0 .393 0a7.5 7.5 0 0 0 7.92 12.446a9 9 0 1 1 -8.313 -12.454l0 .008" /></svg>
            {:else}
              <svg class="w-5 h-5 text-gray-700 dark:text-gray-300 group-hover:text-[#1e293b] dark:group-hover:text-white transition-colors" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path stroke="none" d="M0 0h24v24H0z" fill="none"/><path d="M12 3c.132 0 .263 0 .393 0a7.5 7.5 0 0 0 7.92 12.446a9 9 0 1 1 -8.313 -12.454l0 .008" /></svg>
            {/if}
          </button>
          <!-- Hamburger menu -->
          <div class="relative">
            <button
              on:click={() => menuOpen = !menuOpen}
              class="btn-icon"
              aria-label={menuOpen ? 'Close menu' : 'Open menu'}
              aria-expanded={menuOpen}
            >
              {#if menuOpen}
                <!-- X icon -->
                <svg class="w-5 h-5 text-gray-700 dark:text-gray-300" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path stroke="none" d="M0 0h24v24H0z" fill="none"/><path d="M18 6l-12 12" /><path d="M6 6l12 12" /></svg>
              {:else}
                <!-- Hamburger icon -->
                <svg class="w-5 h-5 text-gray-700 dark:text-gray-300" viewBox="0 0 24 24" fill="currentColor"><path stroke="none" d="M0 0h24v24H0z" fill="none"/><path d="M21 6a1 1 0 0 1 -1 1h-16a1 1 0 1 1 0 -2h16a1 1 0 0 1 1 1" /><path d="M21 12a1 1 0 0 1 -1 1h-16a1 1 0 0 1 0 -2h16a1 1 0 0 1 1 1" /><path d="M21 18a1 1 0 0 1 -1 1h-16a1 1 0 0 1 0 -2h16a1 1 0 0 1 1 1" /></svg>
              {/if}
            </button>

            {#if menuOpen}
              <!-- Click-outside overlay -->
              <button
                class="fixed inset-0 z-40 cursor-default"
                aria-hidden="true"
                tabindex="-1"
                on:click={() => menuOpen = false}
              ></button>

              <!-- Dropdown panel -->
              <div class="absolute right-0 mt-2 w-56 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl shadow-lg z-50 py-1 animate-fade-in">
                <div class="px-4 py-2 text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                  Advanced
                </div>
                <button
                  on:click={() => navigateTo('test-certificates')}
                  class="w-full flex items-center gap-4 px-4 py-2 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors text-left"
                >
                  <svg class="w-4 h-4 text-amber-600 dark:text-gray-400 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path stroke="none" d="M0 0h24v24H0z" fill="none"/><path d="M9 3l6 0" /><path d="M10 9l4 0" /><path d="M10 3v6l-4 11a.7 .7 0 0 0 .5 1h11a.7 .7 0 0 0 .5 -1l-4 -11v-6" /></svg>
                  <span>Test Certificates</span>
                  {#if testCertificates.length > 0}
                    <span class="ml-auto badge bg-amber-700 dark:bg-gray-600 text-white">{testCertificates.length}</span>
                  {/if}
                </button>
              </div>
            {/if}
          </div>
        </div>
      </div>
    </div>
  </nav>

  <div class="flex-1 flex flex-col">
  <!-- ── Test Certificates page ── -->
  {#if currentPage === 'test-certificates'}
    <div class="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
      <div class="mb-8">
        <button
          on:click={() => navigateTo('main')}
          class="btn-ghost"
        >
          <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path stroke="none" d="M0 0h24v24H0z" fill="none"/><path d="M15 6l-6 6l6 6" /></svg>
          Back to main view
        </button>
        <h2 class="mt-4 text-2xl font-bold text-[#1e293b] dark:text-white">Test Certificates</h2>
        <p class="mt-1 text-sm text-gray-600 dark:text-gray-400">
          Load custom certificates to validate files signed outside the official C2PA Trust List. Test certificates are session-only and clearly marked in results.
        </p>
      </div>
      <CertificateManager
        bind:testCertificates={testCertificates}
        bind:testModeEnabled={testModeEnabled}
        bind:testRootLoaded={testRootLoaded}
        on:certificatesUpdated={handleCertificatesUpdated}
        on:testModeChanged={handleTestModeChanged}
      />
    </div>

  <!-- ── Main page ── -->
  {:else}
    {#if !report && !processing}
      <!-- Hero Section -->
      <div class="w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 text-center mb-12 mt-10">
        <div class="mb-10">
          <h2 class="text-3xl sm:text-5xl font-bold text-gray-900 dark:text-white mb-4 tracking-wide leading-tight">
             Content Credentials<br />
            <span class="text-gray-900 dark:text-white">
              Validator & Testing Tool
            </span>
          </h2>
          <p class="text-lg text-gray-600 dark:text-gray-400 max-w-2xl mx-auto">
            Verify C2PA manifests against official trust lists, locally in your browser.
          </p>
        </div>

        <!-- Collapsible Info Section -->
        <div class="mb-6">
          <button
            on:click={toggleInfoSection}
            class="inline-flex items-center gap-2 px-4 py-2 bg-blue-100 dark:bg-gray-800 hover:bg-blue-200 dark:hover:bg-gray-700 text-blue-900 dark:text-gray-100 rounded-lg transition-colors text-sm font-semibold"
            aria-expanded={infoSectionExpanded}
            aria-controls="content-credentials-explanation"
          >
            <svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path stroke="none" d="M0 0h24v24H0z" fill="none"/><path d="M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0" /><path d="M12 9h.01" /><path d="M11 12h1v4h1" /></svg>
            What is this all about?
            <svg class="w-4 h-4 transition-transform {infoSectionExpanded ? 'rotate-180' : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path stroke="none" d="M0 0h24v24H0z" fill="none"/><path d="M6 9l6 6l6 -6" /></svg>
          </button>

          {#if infoSectionExpanded}
            <div id="content-credentials-explanation" class="bg-blue-100 dark:bg-gray-900 border-2 border-blue-400 dark:border-gray-700 rounded-2xl p-8 mt-4 text-left shadow-sm">
              <p class="text-gray-700 dark:text-gray-300 mb-4 leading-relaxed">
                <a href="https://contentcredentials.org/" target="_blank" rel="noopener noreferrer" class="underline">Content Credentials</a> from the <a href="https://c2pa.org" target="_blank" rel="noopener noreferrer" class="underline">Coalition for Content Provenance and Authenticity (C2PA)</a> is the technical standard for digital provenance. It provides verifiable assertions about the origin and history of digital content including images, video, audio, and documents.
              </p>
              <div class="grid sm:grid-cols-3 gap-4">
                <div class="bg-white dark:bg-gray-800 rounded-2xl p-4 backdrop-blur-sm">
                  <div class="text-3xl mb-2">
                    <!-- photo-search / inspect icon -->
                    <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path stroke="none" d="M0 0h24v24H0z" fill="none"/><path d="M15 8h.01" /><path d="M11 20h-4a3 3 0 0 1 -3 -3v-10a3 3 0 0 1 3 -3h10a3 3 0 0 1 3 3v4" /><path d="M4 15l4 -4c.928 -.893 2.072 -.893 3 0l3 3" /><path d="M14 14l1 -1c.617 -.593 1.328 -.793 2.009 -.598" /><path d="M18 18m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0" /><path d="M20.2 20.2l1.8 1.8" /></svg>
                  </div>
                  <h4 class="font-semibold text-gray-900 dark:text-white mb-1">Explore media manifests</h4>
                  <p class="text-sm text-gray-600 dark:text-gray-400">Inspect assertions, actions, ingredients, and provenance history in any C2PA-signed file</p>
                </div>
                <div class="bg-white dark:bg-gray-800 rounded-2xl p-4 backdrop-blur-sm">
                  <div class="text-3xl mb-2">
                    <!-- clipboard-check icon -->
                    <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path stroke="none" d="M0 0h24v24H0z" fill="none"/><path d="M9 5h-2a2 2 0 0 0 -2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2 -2v-12a2 2 0 0 0 -2 -2h-2" /><path d="M9 3m0 2a2 2 0 0 1 2 -2h2a2 2 0 0 1 2 2v0a2 2 0 0 1 -2 2h-2a2 2 0 0 1 -2 -2z" /><path d="M9 14l2 2l4 -4" /></svg>
                  </div>
                  <h4 class="font-semibold text-gray-900 dark:text-white mb-1">Test & prepare for Conformance</h4>
                  <p class="text-sm text-gray-600 dark:text-gray-400">Run structured rubric checks against C2PA spec versions before submitting to the <a href="https://c2pa.org/conformance" target="_blank" rel="noopener noreferrer" class="underline hover:text-gray-800 dark:hover:text-gray-200 transition-colors">Conformance Program</a></p>
                </div>
                <div class="bg-white dark:bg-gray-800 rounded-2xl p-4 backdrop-blur-sm">
                  <div class="text-3xl mb-2">
                    <!-- shield-check / trust icon -->
                    <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path stroke="none" d="M0 0h24v24H0z" fill="none"/><path d="M11.46 20.846a12 12 0 0 1 -7.96 -14.846a12 12 0 0 0 8.5 -3a12 12 0 0 0 8.5 3a12 12 0 0 1 -.09 7.06" /><path d="M15 19l2 2l4 -4" /></svg>
                  </div>
                  <h4 class="font-semibold text-gray-900 dark:text-white mb-1">Validate signatures & trust</h4>
                  <p class="text-sm text-gray-600 dark:text-gray-400">Check signing chains against the official C2PA Trust List, Interim Trust List, and custom test certificates</p>
                </div>
              </div>
            </div>
          {/if}
        </div>

        {#if noManifest}
          <div class="bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-2xl p-8 mb-10 shadow-sm text-left">
            <div class="flex items-start gap-4">
              <div class="flex-shrink-0 w-12 h-12 bg-gray-400 dark:bg-gray-500 rounded-full flex items-center justify-center text-white">
                <svg class="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path stroke="none" d="M0 0h24v24H0z" fill="none"/><path d="M10 10m-7 0a7 7 0 1 0 14 0a7 7 0 1 0 -14 0" /><path d="M21 21l-6 -6" /></svg>
              </div>
              <div class="flex-1">
                <h2 class="text-2xl font-bold text-gray-700 dark:text-gray-200 mb-4">No C2PA Content Credentials Found</h2>
                <p class="text-gray-600 dark:text-gray-300 leading-relaxed mb-4">This file doesn't appear to contain C2PA Content Credentials.</p>
                <button
                  on:click={resetToHome}
                  class="btn btn-secondary"
                >
                  Try Another File
                </button>
              </div>
            </div>
          </div>
        {/if}

        {#if error}
          <div
            bind:this={errorRegion}
            class="bg-red-50 dark:bg-gray-900 border border-red-200 dark:border-gray-700 rounded-2xl p-8 mb-10 shadow-sm text-left focus:outline-none focus:ring-2 focus:ring-red-600 focus:ring-inset"
            role="alert"
            tabindex="-1"
          >
            <div class="flex items-start gap-4">
              <div class="flex-shrink-0 w-12 h-12 bg-red-600 dark:bg-gray-600 rounded-full flex items-center justify-center text-white">
                <svg class="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path stroke="none" d="M0 0h24v24H0z" fill="none"/><path d="M12 9v4" /><path d="M10.363 3.591l-8.106 13.534a1.914 1.914 0 0 0 1.636 2.871h16.214a1.914 1.914 0 0 0 1.636 -2.87l-8.106 -13.536a1.914 1.914 0 0 0 -3.274 0z" /><path d="M12 16h.01" /></svg>
              </div>
              <div class="flex-1">
                <h2 class="text-2xl font-bold text-red-700 dark:text-gray-300 mb-4">Error Processing File</h2>
                <p class="text-red-700 dark:text-gray-300 leading-relaxed mb-4">{error}</p>
                <button
                  on:click={resetToHome}
                  class="btn btn-danger"
                >
                  Try Another File
                </button>
              </div>
            </div>
          </div>
        {/if}

        {#if pendingRemoteManifestUrl}
          <!-- Asset has no embedded manifest, only a reference to one hosted remotely.
               Never fetched automatically — fetching would reveal the user's IP address
               and that this specific file is being validated to a third-party host. -->
          <div
            bind:this={remoteManifestConsentPanel}
            class="bg-blue-100 dark:bg-gray-900 border-2 border-blue-400 dark:border-gray-600 border-dashed rounded-2xl p-8 mb-6 text-left shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-700 focus:ring-inset"
            role="region"
            aria-labelledby="remote-manifest-consent-heading"
            tabindex="-1"
          >
            <div class="flex items-start gap-4">
              <div class="flex-shrink-0 w-12 h-12 bg-blue-600 dark:bg-gray-600 rounded-full flex items-center justify-center text-white">
                <svg aria-hidden="true" class="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path stroke="none" d="M0 0h24v24H0z" fill="none"/><path d="M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0" /><path d="M12 3a9 9 0 0 0 0 18" /><path d="M12 3a9 9 0 0 1 0 18" /><path d="M3 12h18" /></svg>
              </div>
              <div class="flex-1 min-w-0">
                <h3 id="remote-manifest-consent-heading" class="text-lg font-bold text-blue-900 dark:text-white mb-1">This file's manifest is hosted remotely</h3>
                <p class="text-sm text-blue-700 dark:text-gray-300 mb-1">
                  No manifest is embedded in this file — it only references one hosted at:
                </p>
                <p class="text-sm font-mono text-blue-900 dark:text-gray-200 bg-blue-50 dark:bg-gray-800 rounded-lg px-3 py-2 mb-4 break-all select-all">
                  {pendingRemoteManifestUrl}
                </p>
                <p class="text-sm text-blue-700 dark:text-gray-300 mb-4">
                  Fetching it will send a request to that host, which will be able to see your IP address and that this file is being validated. No request has been made yet.
                </p>
                <div class="flex flex-wrap gap-4">
                  <button
                    on:click={fetchRemoteManifest}
                    class="btn btn-primary"
                  >
                    Fetch &amp; Validate
                  </button>
                  <button
                    on:click={declineRemoteManifest}
                    class="btn-outline"
                  >
                    Don't Fetch
                  </button>
                </div>
              </div>
            </div>
          </div>
        {/if}

        {#if pendingSidecar}
          <!-- Pending sidecar: waiting for the matching asset to be dropped -->
          <div class="bg-blue-100 dark:bg-gray-900 border-2 border-blue-400 dark:border-gray-600 border-dashed rounded-2xl p-8 mb-6 text-left shadow-sm">
            <div class="flex items-start gap-4">
              <div class="flex-shrink-0 w-12 h-12 bg-blue-600 dark:bg-gray-600 rounded-full flex items-center justify-center text-white">
                <svg class="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path stroke="none" d="M0 0h24v24H0z" fill="none"/><path d="M15 13l-3.5 3.5a1.5 1.5 0 0 1 -2 0l-.5 -.5a1.5 1.5 0 0 1 0 -2l3.5 -3.5" /><path d="M9 11l-1.5 -1.5a1.5 1.5 0 0 1 0 -2l.5 -.5a1.5 1.5 0 0 1 2 0l1.5 1.5" /><path d="M13 11l1 1" /><path d="M11 13l1 1" /><path d="M14 4l-2 2" /><path d="M5 13l-1 1" /><path d="M4 14l-1 2l1 3l3 1l2 -1" /><path d="M14 20l2 1l3 -1l1 -3l-1 -2" /><path d="M20 10l1 -2l-1 -3l-3 -1l-2 1" /></svg>
              </div>
              <div class="flex-1 min-w-0">
                <h3 class="text-lg font-bold text-blue-900 dark:text-white mb-1">Sidecar received — now drop the matching asset</h3>
                <p class="text-sm text-blue-700 dark:text-gray-300 mb-1 truncate">
                  <span class="font-mono">{pendingSidecar.name}</span>
                </p>
                <p class="text-sm text-blue-600 dark:text-gray-400 mb-4">
                  Drop or select the asset file this sidecar belongs to. The asset will be shown alongside the manifest for context.
                </p>
                <div class="flex flex-wrap gap-4">
                  <FileUpload on:fileselect={(e) => handleFilesDropped([e.detail])} compact={true} />
                  <button
                    on:click={inspectSidecarWithoutAsset}
                    class="btn-outline"
                  >
                    Inspect sidecar only (no asset)
                  </button>
                  <button
                    on:click={cancelPendingSidecar}
                    class="btn-ghost px-4 py-2"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            </div>
          </div>
        {:else}
          <!-- Upload Area -->
          <!--
            Always route through the pairing dispatcher so that selecting a
            .c2pa via Browse Files lands in the same "waiting for asset"
            state as dragging one in. Going directly to handleFileSelect
            here would skip the pending-sidecar branch and process the
            sidecar alone, which is exactly what we don't want.
          -->
          <div class="mb-6">
            <FileUpload
              bind:this={mainFileUpload}
              on:fileselect={(e) => handleFilesDropped([e.detail])}
              compact={false}
            />
          </div>
        {/if}
      </div>
    {/if}

    <div class="w-full max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 flex-1 flex flex-col">
      {#if processing}
        <div
          bind:this={processingRegion}
          class="flex flex-col items-center gap-6 py-20"
          aria-live="polite"
          aria-busy="true"
          aria-label="Processing file"
          tabindex="-1"
        >
          <div class="relative" aria-hidden="true">
            <div class="w-20 h-20 border-4 border-blue-200 dark:border-gray-700 rounded-full"></div>
            <div class="w-20 h-20 border-4 border-blue-600 dark:border-gray-400 border-t-transparent rounded-full animate-spin absolute top-0 left-0"></div>
          </div>
          <div class="text-center">
            <p class="text-xl font-semibold text-[#1e293b] dark:text-gray-100 mb-2">{processingStatus}</p>
            <p class="text-sm text-gray-600 dark:text-gray-400">Please wait while we validate your file</p>
          </div>
        </div>
      {/if}

      {#if report}
        <div
          bind:this={resultsRegion}
          class="flex-1 flex flex-col min-h-0 focus:outline-none"
          role="region"
          aria-label="Validation results"
          tabindex="-1"
        >
          <ReportViewer
            {report}
            {usedTestCertificates}
            {sourceUrl}
            file={selectedFile}
          />
        </div>
      {/if}
    </div>

  {/if}

  </div><!-- end flex-1 content -->

  <!-- Footer (always shown) -->
  <footer class="bg-[#f3f4f6] dark:bg-gray-900">
    <div class="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-4 flex items-center justify-between">
      <span class="text-xs text-gray-600 dark:text-gray-400">Built with ❤️ by the C2PA Conformance community</span>
      <div class="flex items-center gap-4">
        <a href="https://contentcredentials.org" target="_blank" rel="noopener noreferrer" aria-label="Visit Content Credentials website">
          <img src="{import.meta.env.BASE_URL}content_credentials_icon.svg" alt="Content Credentials" class="h-6 w-auto opacity-60 hover:opacity-100 transition-opacity dark:brightness-0 dark:invert" />
        </a>
        <a href="https://c2pa.org" target="_blank" rel="noopener noreferrer" aria-label="Visit C2PA website">
          <img src="{import.meta.env.BASE_URL}c2pa_icon.svg" alt="C2PA" class="h-6 w-auto opacity-60 hover:opacity-100 transition-opacity dark:brightness-0 dark:invert" />
        </a>
      </div>
    </div>
  </footer>
</main>
