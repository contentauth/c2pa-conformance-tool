<script lang="ts">
  import type { OverviewNode } from './types'
  import StatusPill from './StatusPill.svelte'
  import { getNodeVerdict, dotClasses } from './verdict'

  export let node: OverviewNode
  export let isRoot = false
  export let fileSrc: string | undefined = undefined
  export let fileMimeType: string | undefined = undefined
  export let selectedId: string | undefined = undefined
  export let onSelect: (id: string) => void = () => {}

  const BROWSER_PREVIEWABLE_IMAGES = new Set([
    'image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp',
    'image/avif', 'image/svg+xml', 'image/bmp', 'image/ico', 'image/x-icon',
  ])

  // Prefer the C2PA manifest's declared format (authoritative, read from file content)
  // over the browser-reported MIME type, which can be empty or generic.
  $: effectiveMimeType = node.mimeType || (isRoot ? fileMimeType : undefined) || null

  // The root card shows the opened file itself when the browser can render it;
  // every other card shows the thumbnail embedded in the manifest, if any.
  $: imageSrc = (isRoot && fileSrc && BROWSER_PREVIEWABLE_IMAGES.has(effectiveMimeType ?? ''))
    ? fileSrc
    : node.thumbnailSrc

  $: verdict = getNodeVerdict(node)
  $: isSelected = node.id !== undefined && node.id === selectedId
  $: signalText = [...node.inceptions, ...node.transformations].join(' · ')

  const RELATIONSHIP_LABELS: Record<string, string> = {
    parentOf: 'Parent',
    componentOf: 'Component',
    inputTo: 'Input',
  }
  $: kicker = isRoot
    ? 'This file'
    : (node.relationship ? (RELATIONSHIP_LABELS[node.relationship] ?? node.relationship.replace(/([A-Z])/g, ' $1')) : 'Ingredient')

  $: title = node.title || node.signer || (node.isStub ? 'Untitled ingredient' : 'Untitled')
  $: subtitle = node.isStub ? 'No Content Credentials' : (node.signer || 'Unknown signer')

  // One width per child column — populated via bind:clientWidth.
  let colWidths: number[] = []
  $: if (node.children.length !== colWidths.length) {
    colWidths = new Array(node.children.length).fill(0)
  }

  const CONN_H = 40 // height of the connector SVG

  // One cubic-bezier path per child. Vertical tangents at both ends produce
  // smooth S-curves (or a straight line when child is directly below parent).
  $: connPaths = (() => {
    if (!colWidths.length || colWidths.some(w => w === 0)) return []
    const totalW = colWidths.reduce((a, b) => a + b, 0)
    const px = totalW / 2
    const mid = CONN_H / 2
    let x = 0
    return colWidths.map(w => {
      const cx = x + w / 2
      x += w
      return `M ${px} 0 C ${px} ${mid}, ${cx} ${mid}, ${cx} ${CONN_H}`
    })
  })()
  $: connW = colWidths.reduce((a, b) => a + b, 0)

  $: cardAccessibleLabel = [
    isRoot ? 'This file' : kicker,
    title,
    verdict.label,
    node.isStub ? 'No Content Credentials' : (node.signer ? `signed by ${node.signer}` : ''),
    node.date ?? '',
    signalText,
  ].filter(Boolean).join(', ')
</script>

<div class="flex flex-col items-center min-w-0">
  <button
    type="button"
    data-testid="tree-node-card"
    data-node-id={node.id}
    aria-pressed={isSelected}
    aria-label={cardAccessibleLabel}
    on:click={() => node.id && onSelect(node.id)}
    class="group relative w-[312px] flex items-center gap-3 py-3 pl-3 pr-2 text-left rounded-xl border bg-white dark:bg-gray-800 transition-[box-shadow,border-color,transform] duration-150 motion-reduce:transition-none cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600
      {node.isStub ? 'border-dashed border-gray-300 dark:border-gray-600' : verdict.level === 'invalid' || verdict.level === 'revoked' ? 'border-red-300 dark:border-red-700' : 'border-gray-200 dark:border-gray-700'}
      {isSelected ? 'ring-2 ring-blue-500 dark:ring-blue-400 shadow-md' : 'shadow-sm hover:shadow-md hover:border-blue-300 dark:hover:border-blue-500 hover:-translate-y-px motion-reduce:hover:translate-y-0'}"
  >
    <!-- Thumbnail with status dot -->
    <div class="relative flex-shrink-0 w-14 h-14">
      <div class="w-14 h-14 rounded-lg overflow-hidden bg-gray-100 dark:bg-gray-900 flex items-center justify-center text-gray-400 dark:text-gray-500">
        {#if imageSrc}
          <img src={imageSrc} alt="" draggable="false" class="w-full h-full object-cover" />
        {:else}
          <svg class="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            {#if effectiveMimeType?.startsWith('video/')}
              <path d="M15 10l4.553 -2.276a1 1 0 0 1 1.447 .894v6.764a1 1 0 0 1 -1.447 .894l-4.553 -2.276v-4z" /><path d="M3 6m0 2a2 2 0 0 1 2 -2h8a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-8a2 2 0 0 1 -2 -2z" />
            {:else if effectiveMimeType?.startsWith('audio/')}
              <path d="M3 17a3 3 0 1 0 6 0a3 3 0 0 0-6 0"/><path d="M6 17v-13l12-2v13"/><path d="M15 15a3 3 0 1 0 6 0a3 3 0 0 0-6 0"/>
            {:else if effectiveMimeType?.startsWith('image/')}
              <path d="M15 8h.01" /><path d="M3 6a3 3 0 0 1 3 -3h12a3 3 0 0 1 3 3v12a3 3 0 0 1 -3 3h-12a3 3 0 0 1 -3 -3v-12" /><path d="M3 16l5 -5c.928 -.893 2.072 -.893 3 0l5 5" />
            {:else}
              <path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M17 21h-10a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2h7l5 5v11a2 2 0 0 1 -2 2z"/>
            {/if}
          </svg>
        {/if}
      </div>
      <span
        class="absolute -bottom-1 -right-1 w-5 h-5 rounded-full ring-2 ring-white dark:ring-gray-800 flex items-center justify-center text-white text-[11px] font-bold leading-none {dotClasses(verdict.level)}"
        aria-hidden="true"
      >
        {#if verdict.level === 'trusted' || verdict.level === 'test' || verdict.level === 'valid'}✓{:else if verdict.level === 'invalid' || verdict.level === 'revoked'}!{:else if verdict.level === 'untrusted'}!{:else}?{/if}
      </span>
    </div>

    <!-- Text -->
    <div class="min-w-0 flex-1">
      <div class="flex items-center gap-2 flex-wrap">
        <span class="text-[11px] font-semibold uppercase tracking-wider {isRoot ? 'text-blue-700 dark:text-blue-300' : 'text-gray-500 dark:text-gray-400'}">{kicker}</span>
        <StatusPill level={verdict.level} label={verdict.label} />
      </div>
      <p class="mt-1 text-sm font-semibold text-gray-900 dark:text-white truncate" title={title}>{title}</p>
      <p class="text-xs text-gray-500 dark:text-gray-400 truncate {node.isStub ? 'italic' : ''}">{subtitle}</p>
      {#if signalText}
        <p class="mt-0.5 text-xs text-blue-700 dark:text-blue-300 truncate" title={signalText}>{signalText}</p>
      {/if}
    </div>

    <!-- Chevron: says "this opens something", including on touch screens
         where there is no hover state. -->
    <svg
      class="flex-shrink-0 w-4 h-4 transition-[color,transform] duration-150 motion-reduce:transition-none {isSelected ? 'text-blue-600 dark:text-blue-400' : 'text-gray-300 dark:text-gray-600 group-hover:text-blue-600 dark:group-hover:text-blue-400 group-hover:translate-x-0.5 motion-reduce:group-hover:translate-x-0'}"
      viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"
    ><path d="M9 6l6 6l-6 6" /></svg>
  </button>

  <!-- Subtree -->
  {#if node.children.length > 0}
    <svg
      width={connW || 1}
      height={CONN_H}
      class="flex-shrink-0 overflow-visible text-gray-300 dark:text-gray-600"
      aria-hidden="true"
    >
      {#each connPaths as d, i}
        <path
          {d}
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
          stroke-dasharray={node.children[i]?.isStub ? '5 4' : undefined}
        />
      {/each}
    </svg>
    <div class="flex flex-row">
      {#each node.children as child, i}
        <div class="flex flex-col items-center px-3" bind:clientWidth={colWidths[i]}>
          <svelte:self node={child} isRoot={false} {selectedId} {onSelect} />
        </div>
      {/each}
    </div>
  {/if}
</div>
