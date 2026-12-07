<script lang="ts">
  import { pillClasses, dotClasses, type NodeVerdictLevel } from './verdict'

  export let level: NodeVerdictLevel
  export let label: string
  export let size: 'sm' | 'md' = 'sm'
</script>

<span
  class="inline-flex items-center gap-1.5 rounded-full ring-1 ring-inset font-semibold whitespace-nowrap {pillClasses(level)} {size === 'md' ? 'px-3 py-1 text-sm' : 'px-2 py-0.5 text-xs'}"
>
  <span class="rounded-full {dotClasses(level)} {size === 'md' ? 'w-2 h-2' : 'w-1.5 h-1.5'}" aria-hidden="true"></span>
  {label}
</span>
