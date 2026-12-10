<script lang="ts">
  import { createEventDispatcher, onDestroy } from 'svelte'
  import type { GenAiFinding } from './genai'
  import type { ConformanceReport } from './types'
  import type { ManifestSignalsResult } from './rubrics/types'
  import { getClaimInfo, getSignatureInfo, getIngredientsFromManifest } from './crjson'
  import { generateManifestSummary, getSignerName, cleanAgentName } from './generateSummary'
  import type { ReportVerdict } from './verdict'

  export let report: ConformanceReport
  export let file: File | null = null
  export let verdict: ReportVerdict
  /** Signals for the active manifest; null while loading or unavailable. */
  export let signals: ManifestSignalsResult | null = null
  /** Generative-AI signals found anywhere in this file's provenance tree. */
  export let genAi: GenAiFinding[] = []

  const dispatch = createEventDispatcher<{ selectnode: string }>()

  /** Briefly outlines the card, e.g. when the tree's root card points here. */
  export let highlighted = false

  let showRevocationHelp = false
  let showItlHelp = false

  const BROWSER_PREVIEWABLE_IMAGES = new Set([
    'image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp',
    'image/avif', 'image/svg+xml', 'image/bmp', 'image/ico', 'image/x-icon',
  ])

  let mediaUrl: string | null = null
  let dimensions: string | null = null
  $: {
    if (mediaUrl) URL.revokeObjectURL(mediaUrl)
    mediaUrl = file ? URL.createObjectURL(file) : null
    dimensions = null
  }
  onDestroy(() => { if (mediaUrl) URL.revokeObjectURL(mediaUrl) })

  $: lowerName = file?.name.toLowerCase() ?? ''
  $: mediaType = !file
    ? 'none'
    : file.type === 'application/c2pa' || lowerName.endsWith('.c2pa')
      ? 'sidecar'
      : BROWSER_PREVIEWABLE_IMAGES.has(file.type)
        ? 'image'
        : file.type.startsWith('video/')
          ? 'video'
          : file.type.startsWith('audio/')
            ? 'audio'
            : 'other'

  $: formatLabel = file
    ? (file.name.includes('.') ? file.name.split('.').pop()!.toUpperCase() : (file.type || 'Unknown'))
    : ''
  $: sizeLabel = file ? formatBytes(file.size) : ''

  function formatBytes(n: number): string {
    if (n < 1024) return `${n} B`
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
    return `${(n / 1024 / 1024).toFixed(1)} MB`
  }

  function onImageLoad(e: Event) {
    const img = e.currentTarget as HTMLImageElement
    if (img.naturalWidth) dimensions = `${img.naturalWidth} × ${img.naturalHeight}`
  }
  function onVideoMeta(e: Event) {
    const v = e.currentTarget as HTMLVideoElement
    if (v.videoWidth) dimensions = `${v.videoWidth} × ${v.videoHeight}`
  }

  $: manifest = report.manifests?.[0] ?? null
  $: sig = manifest ? getSignatureInfo(manifest) : undefined
  $: claim = manifest ? getClaimInfo(manifest) : undefined
  $: ingredients = manifest ? getIngredientsFromManifest(manifest) : []
  $: signer = manifest ? getSignerName(manifest, report.usedITL === true) : ''
  $: signedOn = sig?.time
    ? new Date(sig.time).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    : ''
  $: madeWith = (() => {
    const g = claim?.claim_generator_info?.[0]
    if (g?.name) return `${cleanAgentName(g.name)}${g.version ? ` ${g.version}` : ''}`
    return claim?.claim_generator ? cleanAgentName(claim.claim_generator) : ''
  })()
  $: origin = signals?.localInceptions.map(h => h.reportText).join(', ') ?? ''
  $: edits = signals?.localTransformations.map(h => h.reportText).join(', ') ?? ''
  $: summary = generateManifestSummary(manifest, signals, ingredients, file?.type ?? '', report.usedITL === true, verdict.level === 'trusted')

  // The list this file's signer is on, even when something else (revocation,
  // a broken hash) stops the file as a whole from being trusted.
  $: trustList = verdict.signerTrustSource === 'itl'
    ? 'Interim Trust List'
    : verdict.signerTrustSource === 'test'
      ? 'Test certificate'
      : verdict.signerTrustSource === 'c2pa'
        ? 'C2PA Trust List'
        : 'Not on a trust list'

  $: revocation = {
    'full-chain': { text: 'Not revoked (full chain)', tone: 'good' },
    good: { text: 'Not revoked', tone: 'good' },
    revoked: { text: 'Revoked', tone: 'bad' },
    unchecked: { text: 'Not checked', tone: 'muted' },
  }[verdict.revocation]
</script>

<aside
  id="file-card"
  tabindex="-1"
  class="bg-white dark:bg-gray-800 border rounded-2xl p-5 shadow-sm self-start lg:sticky lg:top-24 scroll-mt-24 focus:outline-none transition-[box-shadow,border-color] duration-300 motion-reduce:transition-none {highlighted ? 'border-blue-500 ring-2 ring-blue-500/40' : 'border-gray-200 dark:border-gray-700'}"
  aria-label="File details"
>
  <!-- Preview -->
  <div class="rounded-xl overflow-hidden bg-gray-50 dark:bg-gray-900 flex items-center justify-center min-h-[180px]">
    {#if mediaType === 'image' && mediaUrl}
      <img src={mediaUrl} alt="Preview of {file?.name}" class="w-full h-auto max-h-[420px] object-contain" on:load={onImageLoad} />
    {:else if mediaType === 'video' && mediaUrl}
      <video src={mediaUrl} controls playsinline class="w-full h-auto max-h-[420px] object-contain" on:loadedmetadata={onVideoMeta}>
        <track kind="captions" />
      </video>
    {:else}
      <div class="flex flex-col items-center gap-3 p-6 text-center text-gray-500 dark:text-gray-400">
        <svg class="w-12 h-12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          {#if mediaType === 'audio'}
            <path d="M3 17a3 3 0 1 0 6 0a3 3 0 0 0-6 0"/><path d="M6 17v-13l12-2v13"/><path d="M15 15a3 3 0 1 0 6 0a3 3 0 0 0-6 0"/>
          {:else}
            <path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M17 21h-10a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2h7l5 5v11a2 2 0 0 1 -2 2z"/>
          {/if}
        </svg>
        <p class="text-sm">
          {#if mediaType === 'sidecar'}Standalone manifest (.c2pa) — no media to preview
          {:else if mediaType === 'audio'}Audio file
          {:else if mediaType === 'none'}No file available
          {:else}Preview not available for this file type{/if}
        </p>
        {#if mediaType === 'audio' && mediaUrl}
          <audio src={mediaUrl} controls class="w-full max-w-[260px]">Your browser does not support audio playback.</audio>
        {/if}
      </div>
    {/if}
  </div>

  {#if file}
    <!-- The file name is already the page heading; just the facts here. -->
    <div class="mt-3 text-center">
      <p class="text-sm text-gray-500 dark:text-gray-400">
        {[sizeLabel, dimensions, formatLabel].filter(Boolean).join(' · ')}
      </p>
    </div>
  {/if}

  {#if summary.sentence}
    <p class="mt-4 text-sm text-gray-700 dark:text-gray-300 leading-relaxed">{summary.sentence}</p>
  {/if}

  {#if genAi.length > 0}
    <!-- GenAI use anywhere in the history, not just on this file's own
         manifest, so the file says so even when it came in via an ingredient. -->
    <section class="mt-4 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/50 px-4 py-3" aria-labelledby="genai-heading">
      <h4 id="genai-heading" class="flex items-center gap-1.5 text-sm font-semibold text-gray-900 dark:text-white">
        <svg class="w-4 h-4 text-gray-500 dark:text-gray-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 18a2 2 0 0 1 2 2a2 2 0 0 1 2 -2a2 2 0 0 1 -2 -2a2 2 0 0 1 -2 2zm0 -12a2 2 0 0 1 2 2a2 2 0 0 1 2 -2a2 2 0 0 1 -2 -2a2 2 0 0 1 -2 2zm-7 12a6 6 0 0 1 6 -6a6 6 0 0 1 -6 -6a6 6 0 0 1 -6 6a6 6 0 0 1 6 6z" /></svg>
        Generative AI
      </h4>
      <ul class="mt-2 space-y-2 text-sm">
        {#each genAi as finding (finding.trait)}
          <li>
            <span class="text-gray-900 dark:text-gray-100">{finding.reportText}</span>
            <span class="block text-xs text-gray-500 dark:text-gray-400">
              {#each finding.sources as src, i}
                {#if i > 0}, {/if}
                {#if src.isThisFile}
                  in this file
                {:else}
                  in <button type="button" class="text-blue-700 dark:text-blue-300 hover:underline font-medium" on:click={() => dispatch('selectnode', src.id)}>{src.title}</button>
                {/if}
                {#if src.unverified}
                  <span class="text-red-700 dark:text-red-300" title="This manifest failed validation, so this can’t be attributed to its signer.">(unverified)</span>
                {/if}
              {/each}
            </span>
          </li>
        {/each}
      </ul>
    </section>
  {/if}

  <dl class="mt-4 divide-y divide-gray-100 dark:divide-gray-700 text-sm">
    {#if signer}
      <div class="fact"><dt>Signed by</dt><dd>{signer}</dd></div>
    {/if}
    {#if sig?.issuer}
      <div class="fact"><dt>Certificate issuer</dt><dd>{sig.issuer}</dd></div>
    {/if}
    {#if signedOn}
      <div class="fact"><dt>Signed on</dt><dd>{signedOn}</dd></div>
    {/if}
    {#if madeWith}
      <div class="fact"><dt>Made with</dt><dd>{madeWith}</dd></div>
    {/if}
    <div class="fact">
      <dt>Origin</dt>
      <dd class:muted={!origin}>{signals ? (origin || 'Not declared') : 'Loading…'}</dd>
    </div>
    <div class="fact">
      <dt>Edits</dt>
      <dd class:muted={!edits}>{signals ? (edits || 'None declared') : 'Loading…'}</dd>
    </div>
    <div class="py-2.5">
      <div class="fact !p-0">
        <dt>Trust list</dt>
        <dd class:good={verdict.level === 'trusted' && verdict.trustSource !== 'test'} class:test={verdict.signerTrustSource === 'test'} class:muted={verdict.signerTrustSource === null}>
          {trustList}
          {#if verdict.signerTrustSource === 'itl'}
            <button
              type="button"
              class="info-link rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              aria-expanded={showItlHelp}
              aria-controls="itl-help"
              aria-label="What is the Interim Trust List?"
              on:click={() => showItlHelp = !showItlHelp}
            >ⓘ</button>
          {/if}
        </dd>
      </div>
      {#if showItlHelp && verdict.signerTrustSource === 'itl'}
        <p id="itl-help" class="mt-1.5 text-xs text-gray-600 dark:text-gray-400">
          The Interim Trust List (ITL) predates the official C2PA TL and remains in place to support legacy systems. It was frozen in January 2026 and holds certificates from signers who produced assets prior to the launch of the C2PA Conformance Program.
        </p>
      {/if}
    </div>
    <div class="py-2.5">
      <div class="fact !p-0">
        <dt>
          Revocation
          <button
            type="button"
            class="info-link rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            aria-expanded={showRevocationHelp}
            aria-controls="revocation-help"
            aria-label="What does revocation mean?"
            on:click={() => showRevocationHelp = !showRevocationHelp}
          >ⓘ</button>
        </dt>
        <dd class:good={revocation.tone === 'good'} class:bad={revocation.tone === 'bad'} class:muted={revocation.tone === 'muted'}>{revocation.text}</dd>
      </div>
      {#if showRevocationHelp}
        <p id="revocation-help" class="mt-1.5 text-xs text-gray-600 dark:text-gray-400">
          Whether the certificate authority confirmed, with a live OCSP check, that the signing certificate hasn’t been revoked.
        </p>
      {/if}
    </div>
    {#if sig?.alg}
      <div class="fact"><dt>Algorithm</dt><dd class="font-mono">{sig.alg}</dd></div>
    {/if}
  </dl>
</aside>

<style>
  .fact {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 1rem;
    padding: 0.625rem 0;
  }
  .fact dt {
    flex-shrink: 0;
    color: rgb(107 114 128);
  }
  .fact dd {
    text-align: right;
    min-width: 0;
    overflow-wrap: anywhere;
    color: rgb(17 24 39);
    font-weight: 500;
  }
  :global(.dark) .fact dt { color: rgb(156 163 175); }
  :global(.dark) .fact dd { color: rgb(243 244 246); }
  .fact dd.good { color: rgb(21 128 61); }
  .fact dd.bad { color: rgb(185 28 28); }
  .fact dd.test { color: rgb(109 40 217); }
  :global(.dark) .fact dd.test { color: rgb(196 181 253); }
  .fact dd.muted { color: rgb(107 114 128); font-weight: 400; }
  :global(.dark) .fact dd.good { color: rgb(134 239 172); }
  :global(.dark) .fact dd.bad { color: rgb(252 165 165); }
  :global(.dark) .fact dd.muted { color: rgb(156 163 175); }
  .info-link {
    margin-left: 0.25rem;
    color: rgb(37 99 235);
    text-decoration: none;
  }
  :global(.dark) .info-link { color: rgb(147 197 253); }
</style>
