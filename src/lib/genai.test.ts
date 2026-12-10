import fs from 'fs'
import path from 'path'
import { describe, it, expect } from 'vitest'
import { collectGenAi, GENAI_TRAITS } from './genai'
import type { OverviewNode } from './types'

function node(id: string, partial: Partial<OverviewNode> = {}): OverviewNode {
  return { id, manifestIdx: 0, ingredientCount: 0, inceptions: [], transformations: [], children: [], ...partial }
}

const PERCEPTIBLE_GENAI = 'transformation:signal_perceptibleGenAI'
const CAPTURED = 'inception:signal_capturedMedia'

describe('collectGenAi', () => {
  it('bubbles a GenAI signal on an ingredient up to the file', () => {
    const tree = node('0', {
      title: 'final.jpg',
      inceptions: ['Contains Captured Media'],
      signalTraits: [CAPTURED],
      children: [node('0.0', {
        title: 'edited.jpg',
        transformations: ['Contains Perceptible GenAI Transformations'],
        signalTraits: [PERCEPTIBLE_GENAI],
      })],
    })
    expect(collectGenAi(tree)).toEqual([{
      trait: PERCEPTIBLE_GENAI,
      reportText: 'Contains Perceptible GenAI Transformations',
      sources: [{ id: '0.0', title: 'edited.jpg', isThisFile: false, unverified: false }],
      unverified: false,
    }])
  })

  it('groups the same signal across nodes and lists this file first', () => {
    const genai = { transformations: ['Contains Perceptible GenAI Transformations'], signalTraits: [PERCEPTIBLE_GENAI] }
    const tree = node('0', {
      title: 'final.jpg',
      ...genai,
      children: [node('0.0', { title: 'a.jpg', ...genai }), node('0.1', { title: 'b.jpg', inceptions: ['Contains Fully GenAI Media'], signalTraits: ['inception:signal_fullyGenAIMedia'] })],
    })
    const found = collectGenAi(tree)
    expect(found[0].sources.map(s => s.id)).toEqual(['0', '0.0'])
    expect(found[0].sources[0].isThisFile).toBe(true)
    expect(found[1].sources.map(s => s.title)).toEqual(['b.jpg'])
  })

  it('finds signals on flat ingredients that only declare a digital source type', () => {
    const tree = node('0', {
      children: [node('0.0', { isStub: true, title: 'gen.png', inceptions: ['Contains Fully GenAI Media'], signalTraits: ['inception:signal_fullyGenAIMedia'] })],
    })
    expect(collectGenAi(tree)[0].sources[0].title).toBe('gen.png')
  })

  it('marks signals from a manifest that failed validation as unverified', () => {
    const tree = node('0', {
      children: [node('0.0', {
        title: 'tampered.jpg',
        transformations: ['Contains Perceptible GenAI Transformations'],
        signalTraits: [PERCEPTIBLE_GENAI],
        validationStatus: { success: [], failure: [{ code: 'assertion.dataHash.mismatch' }], informational: [] },
      })],
    })
    expect(collectGenAi(tree)[0].unverified).toBe(true)
  })

  it('treats a signal as verified when any valid manifest carries it', () => {
    const genai = { transformations: ['Contains Perceptible GenAI Transformations'], signalTraits: [PERCEPTIBLE_GENAI] }
    const tree = node('0', {
      children: [
        node('0.0', { ...genai, validationStatus: { success: [], failure: [{ code: 'assertion.dataHash.mismatch' }], informational: [] } }),
        node('0.1', { ...genai, isIngredient: true, validationStatus: { success: [{ code: 'signingCredential.trusted' }], failure: [], informational: [] } }),
      ],
    })
    expect(collectGenAi(tree)[0].unverified).toBe(false)
  })

  it('ignores non-GenAI signals and empty trees', () => {
    expect(collectGenAi(null)).toEqual([])
    expect(collectGenAi(node('0', { inceptions: ['Contains Captured Media'], signalTraits: [CAPTURED] }))).toEqual([])
  })
})

describe('signal trait ids stay in step with the signals rubric', () => {
  const yaml = fs.readFileSync(path.resolve(__dirname, '../../public/rubrics/asset-rubric-signals-local.yml'), 'utf8')
  const rubricIds = new Set([...yaml.matchAll(/^- id: (\S+)/gm)].map(m => m[1]))
  const summarySrc = fs.readFileSync(path.resolve(__dirname, 'generateSummary.ts'), 'utf8')
  const summaryIds = [...summarySrc.matchAll(/'((?:inception|transformation):signal_\w+)'/g)].map(m => m[1])

  it('every GenAI trait exists in the rubric', () => {
    expect([...GENAI_TRAITS].filter(t => !rubricIds.has(t))).toEqual([])
  })

  it('every trait the summary sentence uses exists in the rubric', () => {
    expect(summaryIds.length).toBeGreaterThan(0)
    expect(summaryIds.filter(t => !rubricIds.has(t))).toEqual([])
  })
})
