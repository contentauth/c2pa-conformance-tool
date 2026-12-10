/**
 * Generative-AI signals gathered across a file's whole provenance tree, so
 * the file itself can say AI was involved even when the signal sits on an
 * ingredient rather than on the file's own manifest.
 */
import type { OverviewNode } from './types'
import { getNodeVerdict } from './verdict'

/** Signal traits (from the signals rubric) that indicate generative AI was or may have been used. */
export const GENAI_TRAITS: ReadonlySet<string> = new Set([
  'inception:signal_fullyGenAIMedia',
  'inception:signal_partlyGenAICreation',
  'inception:signal_compositionMayContainGenAI',
  'inception:signal_screenCaptureMayContainGenAI',
  'transformation:signal_perceptibleGenAI',
  'transformation:signal_perceptiblePossiblyGenAI',
])

export interface GenAiSource {
  /** Tree node id ("0" is this file). */
  id: string
  title: string
  isThisFile: boolean
  /**
   * The manifest carrying the signal failed validation or was revoked, so
   * the signal can't be attributed to its signer. Still shown, so AI use
   * isn't hidden, but labelled.
   */
  unverified: boolean
}

export interface GenAiFinding {
  trait: string
  /** The rubric's plain-language text, e.g. "Contains Perceptible GenAI Transformations". */
  reportText: string
  /** Where in the tree it was found, this file first. */
  sources: GenAiSource[]
  /** Every manifest carrying it failed validation, so none can vouch for it. */
  unverified: boolean
}

/**
 * Walk the tree and group every GenAI signal by trait, recording which
 * nodes carry it. Findings on this file come first, then by tree order.
 */
export function collectGenAi(root: OverviewNode | null): GenAiFinding[] {
  if (!root) return []
  const byTrait = new Map<string, GenAiFinding>()
  const walk = (n: OverviewNode) => {
    const traits = n.signalTraits ?? []
    const texts = [...n.inceptions, ...n.transformations]
    traits.forEach((trait, i) => {
      if (!GENAI_TRAITS.has(trait)) return
      const id = n.id ?? ''
      let f = byTrait.get(trait)
      if (!f) {
        f = { trait, reportText: texts[i] ?? trait, sources: [], unverified: false }
        byTrait.set(trait, f)
      }
      if (!f.sources.some(s => s.id === id)) {
        const level = getNodeVerdict(n).level
        f.sources.push({
          id,
          title: n.title || n.signer || 'Untitled ingredient',
          isThisFile: id === '0',
          unverified: level === 'invalid' || level === 'revoked',
        })
      }
    })
    n.children.forEach(walk)
  }
  walk(root)
  const findings = [...byTrait.values()]
  for (const f of findings) f.unverified = f.sources.every(s => s.unverified)
  const onThisFile = (f: GenAiFinding) => (f.sources[0]?.isThisFile ? 0 : 1)
  return findings.sort((a, b) => onThisFile(a) - onThisFile(b))
}
