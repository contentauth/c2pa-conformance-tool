<script lang="ts">
  import { createEventDispatcher, onDestroy, onMount, tick } from 'svelte'
  import { fly } from 'svelte/transition'
  import TreeNode from './TreeNode.svelte'
  import StatusPill from './StatusPill.svelte'
  import type { OverviewNode, ConformanceReport, CrJsonManifestEntry, CrJsonValidationResults } from './types'
  import type { IngredientEdge, SignalsRubricResult } from './rubrics/types'
  import { getClaimInfo, getSignatureInfo, getManifestValidationStatus, type CrJsonValidationStatus } from './crjson'
  import { evaluateReportSignals } from './summarySignals'
  import { getSignerName, cleanAgentName } from './generateSummary'
  import { isOcspNotRevokedCode, isOcspRevokedCode, VALIDATION_FAILURE_DESCRIPTIONS } from './constants'
  import { getNodeVerdict, getNodeFailures, describeFailure } from './verdict'
  import { collectGenAi, type GenAiFinding } from './genai'

  export let report: ConformanceReport
  export let file: File | null = null

  const dispatch = createEventDispatcher<{ opentechnical: number; selectroot: void }>()

  // Object URL for the opened file — revoked when file changes or component is destroyed
  let fileSrc: string | undefined
  $: {
    if (fileSrc) URL.revokeObjectURL(fileSrc)
    fileSrc = file ? URL.createObjectURL(file) : undefined
  }
  onDestroy(() => {
    if (fileSrc) URL.revokeObjectURL(fileSrc)
    clearTimeout(_panAnimTimer)
    document.removeEventListener('mousemove', onDocMouseMove)
    document.removeEventListener('mouseup', onDocMouseUp)
  })

  let signals: SignalsRubricResult | null = null

  // Reload signals whenever report changes
  $: {
    const current = report
    signals = null
    evaluateReportSignals(current).then(result => {
      if (report === current) signals = result
    })
  }

  $: labelIndex = (() => {
    const m = new Map<string, number>()
    report.manifests?.forEach((mf, i) => {
      if (typeof mf.label === 'string') m.set(mf.label, i)
    })
    return m
  })()

  $: tree = finalizeTree(buildTree(0, report, signals, labelIndex), file, report)

  /** Give every node a stable path id and the root its file name. */
  function finalizeTree(root: OverviewNode | null, f: File | null, r: ConformanceReport): OverviewNode | null {
    if (!root) return null
    const walk = (n: OverviewNode, id: string) => {
      n.id = id
      n.children.forEach((c, i) => walk(c, `${id}.${i}`))
    }
    walk(root, '0')
    if (f && !root.title) root.title = f.name
    // usedTestCerts is decided from this file's own signer, so it applies to
    // the root only; ingredients don't record which list trusted them.
    root.testTrust = r.usedTestCerts === true
    return root
  }

  /** GenAI signals anywhere in the tree; read by the file card via bind:. */
  export let genAi: GenAiFinding[] = []
  $: genAi = collectGenAi(tree)

  /** Select a card from outside the tree (e.g. a link in the file card). */
  export async function selectNode(id: string) {
    if (id === '0') return
    if (selectedId !== id) await select(id)
    // Below xl, select() already scrolls the stacked details into view. From
    // xl up, bring the tree (with its floating details) into view instead.
    if (isWide) canvasEl?.scrollIntoView({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' })
    canvasEl?.querySelector<HTMLElement>(`[data-testid="tree-node-card"][data-node-id="${id}"]`)?.focus({ preventScroll: true })
  }

  function countDescendants(n: OverviewNode | null): number {
    return n ? n.children.reduce((sum, c) => sum + 1 + countDescendants(c), 0) : 0
  }
  $: ingredientTotal = countDescendants(tree)

  function findNode(n: OverviewNode | null, id: string): OverviewNode | null {
    if (!n) return null
    if (n.id === id) return n
    for (const c of n.children) {
      const hit = findNode(c, id)
      if (hit) return hit
    }
    return null
  }

  // ── Selection ─────────────────────────────────────────────────────────

  // Nothing is selected at first: the file card beside the tree already
  // describes this file, so details appear only once someone asks for them.
  let selectedId: string | null = null
  $: if (report) selectedId = null
  $: selected = selectedId ? findNode(tree, selectedId) : null
  $: selectedVerdict = selected ? getNodeVerdict(selected) : null
  $: selectedFailures = selected ? getNodeFailures(selected) : []
  $: selectedRevoked = !!selected && (selected.isRevoked === true || selected.leafOcspStatus === 'revoked' || selected.icaOcspStatus === 'revoked')
  $: selectedKicker = !selected
    ? ''
    : selected.id === '0'
      ? 'This file'
      : ({ parentOf: 'Parent', componentOf: 'Component', inputTo: 'Input' } as Record<string, string>)[selected.relationship ?? ''] ?? 'Ingredient'
  $: selectedThumb = !selected
    ? undefined
    : selected.id === '0' && fileSrc && file?.type.startsWith('image/')
      ? fileSrc
      : selected.thumbnailSrc

  let detailEl: HTMLElement | undefined

  // From xl up the details float over the right of the tree instead of
  // stacking below it. Matches Tailwind's xl breakpoint.
  let isWide = false
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
  let reduceMotion = false
  onMount(() => {
    if (typeof window.matchMedia !== 'function') return
    const wide = window.matchMedia('(min-width: 1280px)')
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => {
      isWide = wide.matches
      reduceMotion = motion.matches
    }
    update()
    wide.addEventListener('change', update)
    motion.addEventListener('change', update)
    return () => {
      wide.removeEventListener('change', update)
      motion.removeEventListener('change', update)
    }
  })
  $: panelMs = reduceMotion ? 0 : 180

  async function select(id: string) {
    if (didDrag) return
    // The file card beside the tree already describes this file, so the root
    // card points there instead of opening a panel that repeats it.
    if (id === '0') {
      selectedId = null
      dispatch('selectroot')
      return
    }
    // A second click on the selected card closes its details.
    if (selectedId === id) { closeDetails(); return }
    selectedId = id
    await tick()
    // From xl up the details float over the right of the tree, so pan just
    // enough to keep the chosen card beside them rather than under them.
    // Below that they stack under the tree, so bring them into view.
    if (isWide) revealCard(id)
    else detailEl?.scrollIntoView({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' })
  }

  // Gap kept between a revealed card and the edges of the visible area.
  const REVEAL_GAP = 16
  // Height of the hint/zoom-bar row along the bottom of the stage.
  const CONTROLS_H = 40
  let animatePan = false
  let _panAnimTimer: ReturnType<typeof setTimeout> | undefined

  /**
   * Pan just enough to bring a card fully into view. From xl up, with details
   * open, the panel covers the right of the stage, so that part doesn't count.
   */
  function revealCard(id: string, animate = true) {
    if (!canvasEl) return
    const card = canvasEl.querySelector<HTMLElement>(`[data-testid="tree-node-card"][data-node-id="${id}"]`)
    if (!card) return
    const stage = canvasEl.getBoundingClientRect()
    const c = card.getBoundingClientRect()
    // offsetWidth ignores the panel's slide-in transform, so this is its
    // resting width. The panel sits 1rem in from the right edge.
    const panelW = isWide && detailEl ? detailEl.offsetWidth + 16 : 0
    const visibleLeft = stage.left + REVEAL_GAP
    const visibleRight = stage.right - panelW - REVEAL_GAP
    const visibleTop = stage.top + REVEAL_GAP
    const visibleBottom = stage.bottom - CONTROLS_H
    let dx = 0
    if (c.right > visibleRight) dx = visibleRight - c.right
    // Never push the card off the left edge to clear the panel.
    if (c.left + dx < visibleLeft) dx = visibleLeft - c.left
    let dy = 0
    if (c.bottom > visibleBottom) dy = visibleBottom - c.bottom
    if (c.top + dy < visibleTop) dy = visibleTop - c.top
    if (dx === 0 && dy === 0) return
    animatePan = animate && !reduceMotion
    panX += dx
    panY += dy
    userMoved = true
    clearTimeout(_panAnimTimer)
    _panAnimTimer = setTimeout(() => { animatePan = false }, panelMs + 20)
  }

  // Keyboard focus on a card that's off-screen or under the details panel
  // brings it into view. Mouse focus doesn't, so a drag never jumps.
  function onFocusIn(e: FocusEvent) {
    const el = e.target as HTMLElement | null
    if (!el?.dataset?.nodeId) return
    let keyboard = true
    try { keyboard = el.matches(':focus-visible') } catch { /* older engines */ }
    if (keyboard) revealCard(el.dataset.nodeId)
  }

  // The stage clips its content, but browsers still scroll it to show a
  // focused card, leaving an offset that panning and Reset can't see. Fold any
  // such scroll into the pan so the view stays put and the offset is cleared.
  function onCanvasScroll() {
    if (!canvasEl) return
    const { scrollLeft, scrollTop } = canvasEl
    if (scrollLeft === 0 && scrollTop === 0) return
    canvasEl.scrollLeft = 0
    canvasEl.scrollTop = 0
    panX -= scrollLeft
    panY -= scrollTop
    userMoved = true
  }

  function closeDetails() {
    const id = selectedId
    selectedId = null
    // Return focus to the card whose details were open.
    tick().then(() => {
      const cards = canvasEl?.querySelectorAll<HTMLButtonElement>('[data-testid="tree-node-card"]')
      cards?.forEach(c => { if (c.dataset.nodeId === id) c.focus({ preventScroll: true }) })
    })
  }

  // ── Fit / pan / zoom ──────────────────────────────────────────────────
  // Small trees start at 1:1 and centred; big ones (needsPan) start zoomed
  // out to fit. Mouse drag, arrow keys and the zoom bar always work. Plain
  // scrolling and one-finger swipes always scroll the page, never the tree:
  // zoom needs ⌘/Ctrl+scroll or a pinch, and touch panning needs two fingers.

  const MIN_ZOOM = 0.25
  const MAX_ZOOM = 2
  const PAD = 32
  const MAX_H = 560

  let canvasEl: HTMLDivElement
  let contentEl: HTMLDivElement
  let containerWidth = 0
  let containerHeight = 0
  let naturalW = 0
  let naturalH = 0
  let panX = 0
  let panY = PAD
  let zoom = 1
  let userMoved = false

  $: needsPan = naturalW > 0 && (naturalW + PAD * 2 > containerWidth || naturalH + PAD * 2 > Math.max(MAX_H, containerHeight))
  $: canvasHeight = naturalH > 0 ? Math.min(naturalH + PAD * 2, MAX_H) : 160

  let isDragging = false
  let didDrag = false
  let _dragStartX = 0
  let _dragStartY = 0
  let _dragStartPanX = 0
  let _dragStartPanY = 0

  // New report: forget any manual pan so the fresh tree is centred.
  $: if (report) userMoved = false
  // Re-centre whenever the panel width changes and the user hasn't moved the view.
  $: if (containerWidth > 0 && containerHeight > 0 && naturalW > 0 && !userMoved) centre()

  function measure() {
    if (!contentEl) return
    naturalW = contentEl.offsetWidth
    naturalH = contentEl.offsetHeight
  }

  // Smallest zoom the initial fit will use: below this the cards get hard
  // to read, so a very large tree starts at this scale, centred on the root.
  const MIN_FIT_ZOOM = 0.5

  function centre() {
    if (!needsPan) {
      panX = containerWidth / 2 - naturalW / 2
      // Centre vertically when the stage is taller than the tree (e.g. beside
      // a long details panel); otherwise sit just below the top edge.
      panY = Math.max(PAD, (containerHeight - naturalH) / 2)
      zoom = 1
      return
    }
    // Too big for 1:1: zoom out so the whole tree fits, but not below a
    // readable scale. The root sits at the top centre, so centring
    // horizontally and starting at the top always keeps it in view.
    const fit = Math.min(
      (containerWidth - PAD * 2) / naturalW,
      (containerHeight - PAD * 2) / naturalH,
      1,
    )
    zoom = Math.max(MIN_FIT_ZOOM, fit)
    const w = naturalW * zoom
    const h = naturalH * zoom
    panX = containerWidth / 2 - w / 2
    panY = h + PAD * 2 <= containerHeight ? (containerHeight - h) / 2 : PAD
  }

  async function resetView() {
    userMoved = false
    await tick()
    measure()
    centre()
  }

  // Track content size (cards grow when signal data arrives).
  function observeSize(node: HTMLDivElement) {
    const ro = new ResizeObserver(() => measure())
    ro.observe(node)
    measure()
    return { destroy: () => ro.disconnect() }
  }

  function onMouseDown(e: MouseEvent) {
    if (e.button !== 0) return
    isDragging = true
    didDrag = false
    _dragStartX = e.clientX
    _dragStartY = e.clientY
    _dragStartPanX = panX
    _dragStartPanY = panY
    document.addEventListener('mousemove', onDocMouseMove)
    document.addEventListener('mouseup', onDocMouseUp)
  }

  function onDocMouseMove(e: MouseEvent) {
    if (!isDragging) return
    const dx = e.clientX - _dragStartX
    const dy = e.clientY - _dragStartY
    if (Math.abs(dx) + Math.abs(dy) > 4) {
      didDrag = true
      userMoved = true
    }
    panX = _dragStartPanX + dx
    panY = _dragStartPanY + dy
  }

  function onDocMouseUp() {
    isDragging = false
    document.removeEventListener('mousemove', onDocMouseMove)
    document.removeEventListener('mouseup', onDocMouseUp)
    // Let the click that ends a drag be ignored, then re-arm selection.
    setTimeout(() => { didDrag = false }, 0)
  }

  function onKeyDown(e: KeyboardEvent) {
    const PAN_STEP = 40
    // Focus stays on the card after opening its details, so Escape has to
    // work from the tree, not just from inside the panel.
    if (e.key === 'Escape') {
      if (selectedId) { closeDetails(); e.preventDefault() }
      return
    }
    if (e.key === 'ArrowLeft') panX += PAN_STEP
    else if (e.key === 'ArrowRight') panX -= PAN_STEP
    else if (e.key === 'ArrowUp') panY += PAN_STEP
    else if (e.key === 'ArrowDown') panY -= PAN_STEP
    else if (e.key === '+' || e.key === '=') stepZoom(1)
    else if (e.key === '-') stepZoom(-1)
    else if (e.key === '0') { void resetView(); e.preventDefault(); return }
    else return
    userMoved = true
    e.preventDefault()
  }

  function applyZoom(newZoom: number, cx: number, cy: number) {
    newZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, newZoom))
    panX = cx - (cx - panX) * (newZoom / zoom)
    panY = cy - (cy - panY) * (newZoom / zoom)
    zoom = newZoom
    userMoved = true
  }

  function stepZoom(direction: 1 | -1) {
    if (!canvasEl) return
    const rect = canvasEl.getBoundingClientRect()
    applyZoom(zoom * (1 + direction * 0.2), rect.width / 2, rect.height / 2)
  }

  // Wheel and touch listeners need { passive: false } so they can stop the page
  // scrolling, which they do only for ⌘/Ctrl+scroll and two-finger gestures.
  let _lastTouchDist = 0
  let _lastMidX = 0
  let _lastMidY = 0
  // Briefly highlights the hint when someone scrolls over the tree expecting
  // it to zoom, so they learn the modifier instead of feeling stuck.
  let nudge = false
  let _nudgeTimer: ReturnType<typeof setTimeout> | undefined
  function showNudge() {
    nudge = true
    clearTimeout(_nudgeTimer)
    _nudgeTimer = setTimeout(() => { nudge = false }, 1500)
  }
  let usedTouch = false

  function panGestures(node: HTMLDivElement) {
    function onWheel(e: WheelEvent) {
      // A trackpad pinch arrives as a wheel event with ctrlKey set.
      if (!e.ctrlKey && !e.metaKey) {
        if (needsPan) showNudge()
        return
      }
      e.preventDefault()
      const rect = node.getBoundingClientRect()
      const delta = e.deltaY !== 0 ? e.deltaY : -e.deltaX
      const factor = 1 - Math.sign(delta) * Math.min(Math.abs(delta) * 0.002, 0.15)
      applyZoom(zoom * factor, e.clientX - rect.left, e.clientY - rect.top)
    }
    function twoFinger(e: TouchEvent) {
      const [a, b] = [e.touches[0], e.touches[1]]
      return {
        dist: Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY),
        midX: (a.clientX + b.clientX) / 2,
        midY: (a.clientY + b.clientY) / 2,
      }
    }
    function onTouchStart(e: TouchEvent) {
      usedTouch = true
      if (e.touches.length === 2) {
        const t = twoFinger(e)
        _lastTouchDist = t.dist
        _lastMidX = t.midX
        _lastMidY = t.midY
      }
    }
    function onTouchMove(e: TouchEvent) {
      // One finger scrolls the page as usual.
      if (e.touches.length !== 2 || _lastTouchDist === 0) return
      e.preventDefault()
      const t = twoFinger(e)
      const rect = node.getBoundingClientRect()
      // Pan by the midpoint's movement, then zoom about the new midpoint.
      panX += t.midX - _lastMidX
      panY += t.midY - _lastMidY
      applyZoom(zoom * (t.dist / _lastTouchDist), t.midX - rect.left, t.midY - rect.top)
      _lastTouchDist = t.dist
      _lastMidX = t.midX
      _lastMidY = t.midY
    }
    function onTouchEnd(e: TouchEvent) {
      if (e.touches.length < 2) _lastTouchDist = 0
    }
    node.addEventListener('wheel', onWheel, { passive: false })
    node.addEventListener('touchstart', onTouchStart, { passive: true })
    node.addEventListener('touchmove', onTouchMove, { passive: false })
    node.addEventListener('touchend', onTouchEnd, { passive: true })
    node.addEventListener('touchcancel', onTouchEnd, { passive: true })
    return {
      destroy() {
        node.removeEventListener('wheel', onWheel)
        node.removeEventListener('touchstart', onTouchStart)
        node.removeEventListener('touchmove', onTouchMove)
        node.removeEventListener('touchend', onTouchEnd)
        node.removeEventListener('touchcancel', onTouchEnd)
        clearTimeout(_nudgeTimer)
      },
    }
  }

  $: zoomKey = isMac ? '⌘' : 'Ctrl'
  $: hint = !signals
    ? 'Loading signal data…'
    : usedTouch
      ? 'Tap a card for details · two fingers to pan and zoom'
      : `Select a card for details · drag to pan · ${zoomKey} + scroll to zoom`

  function formatGenerator(name?: string): string {
    return name ? cleanAgentName(name) : ''
  }

  // ── Tree building ─────────────────────────────────────────────────────

  // Extract the manifest label from a JUMBF URL.
  // Handles both new-style (urn:c2pa:UUID) and old-style (self#jumbf=/c2pa/<label>) formats.
  function parseManifestLabel(url: string): string {
    const prefix = '/c2pa/'
    const i = url.indexOf(prefix)
    if (i >= 0) {
      const after = url.slice(i + prefix.length)
      const slash = after.indexOf('/')
      return slash >= 0 ? after.slice(0, slash) : after
    }
    const urnIdx = url.indexOf('urn:c2pa:')
    if (urnIdx >= 0) {
      const tail = url.slice(urnIdx)
      const slash = tail.indexOf('/')
      return slash >= 0 ? tail.slice(0, slash) : tail
    }
    return url
  }

  function manifestFormat(m: CrJsonManifestEntry): string | undefined {
    const claim = ((m['claim.v2'] ?? m.claim) ?? {}) as Record<string, unknown>
    if (typeof claim['dc:format'] === 'string') return claim['dc:format'] as string
    for (const [key, value] of Object.entries((m.assertions ?? {}) as Record<string, unknown>)) {
      if (!key.startsWith('c2pa.thumbnail') || key.startsWith('c2pa.thumbnail.ingredient') || !value || typeof value !== 'object') continue
      const fmt = (value as Record<string, unknown>).format
      if (typeof fmt === 'string') return fmt
    }
    return undefined
  }

  function thumbnailSrc(m: CrJsonManifestEntry): string | undefined {
    for (const [key, value] of Object.entries((m.assertions ?? {}) as Record<string, unknown>)) {
      if (!key.startsWith('c2pa.thumbnail') || key.startsWith('c2pa.thumbnail.ingredient') || !value || typeof value !== 'object') continue
      const v = value as Record<string, unknown>
      if (typeof v.data !== 'string' || !v.data) continue
      const fmt = typeof v.format === 'string' ? v.format : 'image/jpeg'
      const raw = v.data
      const b64 = raw.startsWith("b64'") && raw.endsWith("'") ? raw.slice(4, -1) : raw
      return `data:${fmt};base64,${b64}`
    }
    return undefined
  }

  type Edge = {
    childIdx: number | null
    ingredientKey?: string
    pseudoIdx?: number
    relationship?: string
    stubTitle?: string
    stubFormat?: string
    thumbnailSrc?: string
    recordedStatus?: CrJsonValidationResults
  }

  /** The validation results an ingredient assertion recorded for its manifest. */
  function recordedIngredientStatus(v: Record<string, unknown>): CrJsonValidationResults | undefined {
    // v3: validationResults.activeManifest { success, informational, failure }
    const vr = v.validationResults as { activeManifest?: CrJsonValidationResults } | undefined
    if (vr?.activeManifest && typeof vr.activeManifest === 'object') return vr.activeManifest
    // v1/v2: a flat validationStatus list. Sort it by what each code means.
    const list = (v.validationStatus ?? v.validation_status) as CrJsonValidationStatus[] | undefined
    if (!Array.isArray(list) || list.length === 0) return undefined
    const success: CrJsonValidationStatus[] = []
    const failure: CrJsonValidationStatus[] = []
    for (const st of list) {
      if (!st || typeof st.code !== 'string') continue
      if (VALIDATION_FAILURE_DESCRIPTIONS[st.code]) failure.push(st)
      else success.push(st)
    }
    return { success, failure, informational: [] }
  }

  function ingredientThumbnailSrc(v: Record<string, unknown>, m: CrJsonManifestEntry): string | undefined {
    const thumb = v.thumbnail
    if (!thumb || typeof thumb !== 'object') return undefined
    const t = thumb as Record<string, unknown>

    // 1. v2 inline base64 data on the thumbnail reference itself
    if (typeof t.data === 'string' && t.data) {
      const fmt = typeof t.format === 'string' ? t.format : 'image/jpeg'
      const raw = t.data
      const b64 = raw.startsWith("b64'") && raw.endsWith("'") ? raw.slice(4, -1) : raw
      return `data:${fmt};base64,${b64}`
    }

    // 2. Robust Hash Match: If a hash is present, search local assertions for matching hash
    if (typeof t.hash === 'string' && t.hash) {
      const match = Object.values(m.assertions ?? {}).find(
        a => a && typeof a === 'object' && (a as Record<string, unknown>).hash === t.hash
      ) as Record<string, unknown> | undefined
      if (match && typeof match.data === 'string' && match.data) {
        const fmt = typeof match.format === 'string' ? match.format : 'image/jpeg'
        const raw = match.data
        const b64 = raw.startsWith("b64'") && raw.endsWith("'") ? raw.slice(4, -1) : raw
        return `data:${fmt};base64,${b64}`
      }
    }

    // 3. JUMBF URL Lookup fallback: handles relative/absolute/flat JUMBF URIs
    const url = typeof t.url === 'string' ? t.url : undefined
    if (!url) return undefined

    // Extract the last path segment (e.g. self#jumbf=c2pa.assertions/c2pa.thumbnail.ingredient.jpeg -> c2pa.thumbnail.ingredient.jpeg)
    let path = url
    if (path.startsWith('self#jumbf=')) {
      path = path.slice('self#jumbf='.length)
    }
    const segments = path.split('/')
    const lastSegment = segments[segments.length - 1]
    if (!lastSegment) return undefined

    const assertion = (m.assertions ?? {})[lastSegment] as Record<string, unknown> | undefined
    if (assertion && typeof assertion.data === 'string' && assertion.data) {
      const fmt = typeof assertion.format === 'string' ? assertion.format : 'image/jpeg'
      const raw = assertion.data
      const b64 = raw.startsWith("b64'") && raw.endsWith("'") ? raw.slice(4, -1) : raw
      return `data:${fmt};base64,${b64}`
    }

    return undefined
  }

  function crJsonEdges(
    m: CrJsonManifestEntry,
    idx: Map<string, number>
  ): Edge[] {
    const out: Edge[] = []
    for (const [key, raw] of Object.entries((m.assertions ?? {}) as Record<string, unknown>)) {
      if (!key.startsWith('c2pa.ingredient') || !raw || typeof raw !== 'object') continue
      const v = raw as Record<string, unknown>
      const relationship = v.relationship as string | undefined
      const stubTitle = (v.title ?? v['dc:title'] ?? v.dc_title) as string | undefined
      const stubFormat = (v.format ?? v['dc:format'] ?? v.dc_format) as string | undefined
      const resolvedThumbnailSrc = ingredientThumbnailSrc(v, m)
      const recordedStatus = recordedIngredientStatus(v)
      // v1: c2pa_manifest is an object { url, alg, hash }
      // v2: active_manifest is a direct string (manifest label)
      const manifestRef = (typeof v.activeManifest === 'object' ? v.activeManifest : v.c2pa_manifest) as Record<string, unknown> | undefined
      const activeManifestStr = typeof v['active_manifest'] === 'string' ? v['active_manifest'] : (typeof v['activeManifest'] === 'string' ? (v['activeManifest'] as string) : undefined)
      const url = (manifestRef?.url as string | undefined) ?? activeManifestStr
      if (!url) {
        // No manifest reference — ingredient has no Content Credentials
        out.push({ childIdx: null, ingredientKey: key, relationship, stubTitle, stubFormat, thumbnailSrc: resolvedThumbnailSrc })
      } else {
        const childIdx = idx.get(parseManifestLabel(url))
        if (childIdx != null) {
          out.push({ childIdx, ingredientKey: key, relationship, stubTitle, thumbnailSrc: resolvedThumbnailSrc, recordedStatus })
        } else {
          // Manifest referenced but not present in this report
          out.push({ childIdx: null, ingredientKey: key, relationship, stubTitle, stubFormat, thumbnailSrc: resolvedThumbnailSrc })
        }
      }
    }
    return out
  }

  function makeStubNode(edge: Edge, s: SignalsRubricResult | null): OverviewNode {
    const pseudoSig = edge.pseudoIdx != null ? s?.manifests[edge.pseudoIdx] : undefined
    return {
      manifestIdx: -1,
      title: edge.stubTitle,
      claimGenerator: undefined,
      signer: undefined,
      mimeType: pseudoSig?.mimeType ?? edge.stubFormat ?? null,
      thumbnailSrc: edge.thumbnailSrc,
      date: undefined,
      ingredientCount: 0,
      inceptions: pseudoSig?.localInceptions.map(h => h.reportText) ?? [],
      transformations: pseudoSig?.localTransformations.map(h => h.reportText) ?? [],
      signalTraits: pseudoSig ? [...pseudoSig.localInceptions, ...pseudoSig.localTransformations].map(h => h.trait) : [],
      relationship: edge.relationship,
      isStub: true,
      children: [],
    }
  }

  function buildTree(
    rootIdx: number,
    r: ConformanceReport,
    s: SignalsRubricResult | null,
    idx: Map<string, number>,
    visited: Set<number> = new Set(),
    parentResolvedThumbnailSrc?: string
  ): OverviewNode | null {
    if (visited.has(rootIdx)) return null
    visited.add(rootIdx)

    const manifest = r.manifests?.[rootIdx]
    if (!manifest) return null

    const sigData = s?.manifests[rootIdx]
    const claimInfo = getClaimInfo(manifest)

    const allCrJsonEdges = crJsonEdges(manifest, idx)
    let edges: Edge[]
    if (sigData) {
      const realSigEdges = sigData.ingredients.filter(e => !s?.manifests[e.index]?.pseudo)
      const pseudoByKey = new Map<string, IngredientEdge>()
      for (const pe of sigData.ingredients) {
        const pm = s?.manifests[pe.index]
        if (pm?.pseudo && pm.ingredientKey) {
          pseudoByKey.set(pm.ingredientKey, pe)
        }
      }
      edges = [
        // sigData has better relationship/index data for credentialed ingredients
        ...realSigEdges.map(e => {
          const crEdge = allCrJsonEdges.find(ce => ce.childIdx === e.index)
          return { childIdx: e.index, relationship: e.relationship, stubTitle: crEdge?.stubTitle, thumbnailSrc: crEdge?.thumbnailSrc, recordedStatus: crEdge?.recordedStatus }
        }),
        // Uncredentialed ingredients from crJsonEdges, with any corresponding pseudo-manifest overlaid by assertion key
        ...allCrJsonEdges
          .filter(e => e.childIdx === null)
          .map(e => {
            const pseudoEdge = e.ingredientKey ? pseudoByKey.get(e.ingredientKey) : undefined
            return {
              ...e,
              pseudoIdx: pseudoEdge?.index,
              relationship: pseudoEdge?.relationship ?? e.relationship,
            }
          }),
      ]
    } else {
      edges = allCrJsonEdges
    }

    const children: OverviewNode[] = []
    for (const edge of edges) {
      if (edge.childIdx == null) {
        children.push(makeStubNode(edge, s))
      } else {
        const child = buildTree(edge.childIdx, r, s, idx, new Set(visited), edge.thumbnailSrc)
        if (child) {
          child.relationship = edge.relationship
          child.recordedStatus = edge.recordedStatus
          if (edge.stubTitle) child.title = edge.stubTitle
          children.push(child)
        } else if (!r.manifests?.[edge.childIdx]) {
          // Referenced index has no manifest entry
          children.push(makeStubNode(edge, s))
        }
      }
    }

    const sigInfo = getSignatureInfo(manifest)
    const rawDate = sigInfo?.time
    const date = rawDate ? new Date(rawDate).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : undefined

    const vStatus = getManifestValidationStatus(r, manifest, rootIdx === 0)
    const mvr = manifest.validationResults as CrJsonValidationResults | undefined
    const icaInfo = r._icaOcsp?.[manifest.label]
    const isIcaRevoked = icaInfo?.status === 'revoked'
    const isIcaGood = icaInfo?.status === 'good'

    const isRevoked = (mvr?.failure?.some((f: CrJsonValidationStatus) => isOcspRevokedCode(f.code)) ?? false) ||
      (vStatus?.failure?.some((f: CrJsonValidationStatus) => isOcspRevokedCode(f.code)) ?? false) ||
      isIcaRevoked
    const isOcspGood = (mvr?.success?.some((s: CrJsonValidationStatus) => isOcspNotRevokedCode(s.code)) ?? false) ||
      (mvr?.informational?.some((s: CrJsonValidationStatus) => isOcspNotRevokedCode(s.code)) ?? false) ||
      (vStatus?.success?.some((s: CrJsonValidationStatus) => isOcspNotRevokedCode(s.code)) ?? false) ||
      (vStatus?.informational?.some((s: CrJsonValidationStatus) => isOcspNotRevokedCode(s.code)) ?? false)

    return {
      manifestIdx: rootIdx,
      claimGenerator: claimInfo.claim_generator_info?.[0]?.name ?? claimInfo.claim_generator,
      signer: getSignerName(manifest, r.usedITL === true),
      issuer: sigInfo?.issuer || undefined,
      mimeType: sigData?.mimeType ?? manifestFormat(manifest) ?? null,
      thumbnailSrc: thumbnailSrc(manifest) ?? parentResolvedThumbnailSrc,
      date,
      ingredientCount: children.length,
      inceptions: sigData?.localInceptions.map(h => h.reportText) ?? [],
      transformations: sigData?.localTransformations.map(h => h.reportText) ?? [],
      signalTraits: sigData ? [...sigData.localInceptions, ...sigData.localTransformations].map(h => h.trait) : [],
      relationship: undefined,
      isStub: false,
      children,
      isRevoked,
      isOcspGood,
      isIcaOcspGood: isIcaGood,
      isFullChainOcsp: isOcspGood && (icaInfo ? isIcaGood : true),
      icaName: icaInfo?.icaSubjectCn,
      leafOcspStatus: isRevoked ? 'revoked' : isOcspGood ? 'good' : undefined,
      icaOcspStatus: icaInfo?.status,
      isIngredient: rootIdx !== 0,
      validationStatus: (manifest.validationResults as CrJsonValidationResults | undefined) ?? (vStatus ? { success: vStatus.success, failure: vStatus.failure, informational: vStatus.informational } : undefined),
    }
  }
</script>

<section class="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl shadow-sm overflow-hidden flex flex-col" aria-labelledby="history-heading">
  <div class="px-6 pt-5 pb-3 flex items-baseline justify-between gap-4">
    <h3 id="history-heading" class="text-base font-semibold text-gray-900 dark:text-white">History of this file</h3>
    {#if tree}
      <p class="text-sm text-gray-500 dark:text-gray-400">
        {#if ingredientTotal === 0}
          No ingredients
        {:else}
          {ingredientTotal} ingredient{ingredientTotal === 1 ? '' : 's'} in the provenance chain
        {/if}
      </p>
    {/if}
  </div>

  {#if tree}
    <!-- Tree canvas. Centred at 1:1 when it fits, zoomed out to fit when it
         doesn't. Drag, arrow keys and the zoom bar always work, since the
         details overlay can cover part of the tree. Plain scroll-wheel zoom
         only kicks in when the tree overflows, so it doesn't hijack page
         scrolling. -->
    <!-- Stage: the tree uses the full width. Details for a selected card
         stack below it on smaller screens and float over its right side from
         xl up. The tree never moves on selection. -->
    <div class="relative flex-1 flex flex-col bg-gray-50 dark:bg-gray-900/60 border-y border-gray-100 dark:border-gray-700">
    <!-- svelte-ignore a11y_no_noninteractive_tabindex a11y_no_noninteractive_element_interactions a11y_no_static_element_interactions -->
    <div
      bind:this={canvasEl}
      bind:clientWidth={containerWidth}
      bind:clientHeight={containerHeight}
      use:panGestures
      class="relative flex-1 min-w-0 overflow-hidden select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-inset"
      style="min-height: {canvasHeight}px; cursor: {isDragging ? 'grabbing' : 'grab'}; touch-action: pan-x pan-y;"
      role="application"
      tabindex="0"
      aria-label="File history. Use the arrow keys to pan, plus or minus to zoom, and zero to reset the view."
      on:mousedown={onMouseDown}
      on:keydown={onKeyDown}
      on:focusin={onFocusIn}
      on:scroll={onCanvasScroll}
      on:dragstart|preventDefault={() => {}}
    >
      <div
        bind:this={contentEl}
        use:observeSize
        style="position: absolute; top: 0; left: 0; transform: translate({panX}px, {panY}px) scale({zoom}); transform-origin: 0 0;{animatePan ? ` transition: transform ${panelMs}ms ease-out;` : ''}"
      >
        <TreeNode
          node={tree}
          isRoot={true}
          {fileSrc}
          fileMimeType={file?.type}
          selectedId={selectedId ?? undefined}
          onSelect={select}
        />
      </div>

        <!-- Hint and zoom controls share one bottom row so they never overlap. -->
        <div class="absolute inset-x-2 bottom-2 z-10 flex items-end justify-between gap-2 pointer-events-none">
          <p class="min-w-0 truncate rounded-md px-1.5 py-0.5 text-xs transition-colors duration-150 motion-reduce:transition-none {nudge ? 'bg-gray-900/80 text-white dark:bg-white/90 dark:text-gray-900' : 'text-gray-500 dark:text-gray-400'}">{nudge ? `Use ${zoomKey} + scroll to zoom the tree` : hint}</p>
          <div class="pointer-events-auto flex-shrink-0 flex items-center select-none rounded-lg border border-gray-200 dark:border-gray-600 bg-white/90 dark:bg-gray-800/90 shadow-sm divide-x divide-gray-200 dark:divide-gray-600 overflow-hidden">
            <button on:click|stopPropagation={() => stepZoom(-1)} class="zoom-btn" title="Zoom out ({isMac ? '⌘' : 'Ctrl'} + scroll down)" aria-label="Zoom out">−</button>
            <button on:click|stopPropagation={resetView} class="zoom-btn" title="Reset view" aria-label="Reset view">
              <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8v-2a2 2 0 0 1 2 -2h2" /><path d="M4 16v2a2 2 0 0 0 2 2h2" /><path d="M16 4h2a2 2 0 0 1 2 2v2" /><path d="M16 20h2a2 2 0 0 0 2 -2v-2" /></svg>
            </button>
            <button on:click|stopPropagation={() => stepZoom(1)} class="zoom-btn" title="Zoom in ({isMac ? '⌘' : 'Ctrl'} + scroll up)" aria-label="Zoom in">+</button>
          </div>
        </div>
    </div>

    <!-- Details for the selected card. Not a modal: nothing is dimmed and other
         cards stay clickable. Tied to the card by the shared blue accent and a
         header that repeats its thumbnail and name. It sits outside the canvas,
         so scrolling over it never zooms the tree. -->
    {#if selected && selectedVerdict}
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <section
        bind:this={detailEl}
        transition:fly={{ x: isWide ? 24 : 0, y: isWide ? 0 : 8, duration: panelMs }}
        on:keydown={(e) => { if (e.key === 'Escape') { closeDetails(); e.stopPropagation() } }}
        class="m-4 xl:m-0 xl:absolute xl:top-4 xl:right-4 xl:w-[340px] xl:max-h-[calc(100%-4.5rem)] xl:overflow-y-auto z-20 bg-white dark:bg-gray-800 rounded-xl border border-blue-200 dark:border-blue-800 border-t-4 border-t-blue-500 dark:border-t-blue-400 scroll-mt-24 shadow-sm xl:shadow-lg"
        aria-label="Details for {selected.title || selected.signer || 'selected item'}"
      >
        <header class="flex items-center gap-3 px-4 py-3 border-b border-blue-100 dark:border-blue-900/60">
          <div class="flex-shrink-0 w-10 h-10 rounded-md overflow-hidden bg-white dark:bg-gray-900 flex items-center justify-center">
            {#if selectedThumb}
              <img src={selectedThumb} alt="" class="w-full h-full object-cover" />
            {:else}
              <svg class="w-5 h-5 text-gray-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                {#if selected.mimeType?.startsWith('image/')}
                  <path d="M15 8h.01" /><path d="M3 6a3 3 0 0 1 3 -3h12a3 3 0 0 1 3 3v12a3 3 0 0 1 -3 3h-12a3 3 0 0 1 -3 -3v-12" /><path d="M3 16l5 -5c.928 -.893 2.072 -.893 3 0l5 5" />
                {:else}
                  <path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M17 21h-10a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2h7l5 5v11a2 2 0 0 1 -2 2z"/>
                {/if}
              </svg>
            {/if}
          </div>
          <div class="min-w-0 flex-1">
            <p class="text-[11px] font-semibold uppercase tracking-wider text-blue-700 dark:text-blue-300 whitespace-nowrap truncate">Details · {selectedKicker}</p>
            <p class="text-sm font-semibold text-gray-900 dark:text-white truncate" title={selected.title || selected.signer || ''}>
              {selected.title || selected.signer || 'Untitled'}
            </p>
          </div>
          <button
            type="button"
            class="flex-shrink-0 p-1.5 rounded-md text-gray-500 hover:text-gray-900 hover:bg-blue-100 dark:text-gray-400 dark:hover:text-white dark:hover:bg-blue-900/40"
            aria-label="Close details"
            title="Close details"
            on:click={closeDetails}
          >
            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6l-12 12"/><path d="M6 6l12 12"/></svg>
          </button>
        </header>

        <div class="px-4 py-4 text-sm">
          <StatusPill level={selectedVerdict.level} label={selectedVerdict.label} />
          <p class="mt-2 text-gray-700 dark:text-gray-300">{selectedVerdict.sentence}</p>
          {#if selectedFailures.length > 0 && (selectedVerdict.level === 'invalid' || selectedVerdict.level === 'revoked')}
            <ul class="mt-2 space-y-1 text-red-800 dark:text-red-300 list-disc pl-5">
              {#each selectedFailures as f}
                <li>{describeFailure(f.code, f.explanation)}</li>
              {/each}
            </ul>
          {/if}

          {#if !selected.isStub && (selected.signer || selected.date || selected.claimGenerator || selectedRevoked)}
            <dl class="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
              {#if selected.signer}<dt class="text-gray-500 dark:text-gray-400">Signed by</dt><dd class="text-gray-900 dark:text-gray-100">{selected.signer}</dd>{/if}
              {#if selected.date}<dt class="text-gray-500 dark:text-gray-400">Signed on</dt><dd class="text-gray-900 dark:text-gray-100">{selected.date}</dd>{/if}
              {#if selected.claimGenerator}<dt class="text-gray-500 dark:text-gray-400">Made with</dt><dd class="text-gray-900 dark:text-gray-100">{formatGenerator(selected.claimGenerator)}</dd>{/if}
              {#if selectedRevoked}<dt class="text-gray-500 dark:text-gray-400">Revocation</dt><dd class="text-red-700 dark:text-red-300 font-medium">Revoked</dd>{/if}
            </dl>
          {/if}

          {#if selected.inceptions.length > 0 || selected.transformations.length > 0}
            <div class="mt-3 flex flex-wrap gap-1">
              {#each selected.inceptions as s}
                <span class="badge bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300">{s}</span>
              {/each}
              {#each selected.transformations as s}
                <span class="badge bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300">{s}</span>
              {/each}
            </div>
          {/if}

          {#if !selected.isStub}
            <button class="mt-4 text-sm font-semibold text-blue-700 dark:text-blue-300 hover:underline" on:click={() => selected && dispatch('opentechnical', selected.manifestIdx)}>
              View in technical report →
            </button>
          {/if}
        </div>
      </section>
    {/if}
    </div>
  {:else}
    <p class="text-center py-12 text-gray-600 dark:text-gray-300 text-sm">No manifest data</p>
  {/if}
</section>

<style>
  .zoom-btn {
    width: 1.75rem;
    height: 1.75rem;
    display: flex;
    align-items: center;
    justify-content: center;
    color: rgb(75 85 99);
    font-size: 1rem;
    line-height: 1;
  }
  .zoom-btn:hover { background: rgb(243 244 246); }
  :global(.dark) .zoom-btn { color: rgb(209 213 219); }
  :global(.dark) .zoom-btn:hover { background: rgb(55 65 81); }
</style>
