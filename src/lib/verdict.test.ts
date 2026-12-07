import { describe, it, expect } from 'vitest'
import { getReportVerdict, getNodeVerdict } from './verdict'
import type { ConformanceReport, OverviewNode } from './types'

function report(validationResults: unknown, extra: Record<string, unknown> = {}): ConformanceReport {
  return {
    manifests: [{ label: 'active', assertions: {}, validationResults }],
    ...extra,
  } as unknown as ConformanceReport
}

const TRUSTED = { success: [{ code: 'signingCredential.trusted' }], failure: [] }

describe('getReportVerdict', () => {
  it('is Trusted against the C2PA Trust List by default', () => {
    const v = getReportVerdict(report(TRUSTED))
    expect(v.level).toBe('trusted')
    expect(v.label).toBe('Trusted')
    expect(v.trustSource).toBe('c2pa')
    expect(v.revocation).toBe('unchecked')
  })

  it('names the ITL when the Interim Trust List was used', () => {
    const v = getReportVerdict(report(TRUSTED, { usedITL: true }))
    expect(v.label).toBe('Trusted via ITL')
    expect(v.trustSource).toBe('itl')
    expect(v.sentence).toContain('Interim Trust List')
  })

  it('names test certificates when they were needed for trust', () => {
    const v = getReportVerdict(report(TRUSTED, { usedTestCerts: true }))
    expect(v.label).toBe('Trusted via test certificate')
    expect(v.trustSource).toBe('test')
  })

  it('reports full-chain revocation checks when leaf and ICA are both good', () => {
    const v = getReportVerdict(report(
      { success: [{ code: 'signingCredential.trusted' }, { code: 'signingCredential.ocsp.notRevoked' }], failure: [] },
      { _icaOcsp: { active: { status: 'good' } } },
    ))
    expect(v.level).toBe('trusted')
    expect(v.revocation).toBe('full-chain')
  })

  it('is revoked when an issuing CA is revoked, even with a trusted code', () => {
    const v = getReportVerdict(report(TRUSTED, { _icaOcsp: { active: { status: 'revoked' } } }))
    expect(v.level).toBe('revoked')
    expect(v.label).toBe('Certificate revoked')
  })

  it('treats an untrusted signer alone as Not trusted rather than a validation failure', () => {
    const v = getReportVerdict(report({ success: [], failure: [{ code: 'signingCredential.untrusted' }] }))
    expect(v.level).toBe('untrusted')
    expect(v.label).toBe('Not trusted')
  })

  it('is invalid on integrity failures and explains the first one in plain language', () => {
    const v = getReportVerdict(report({
      success: [],
      failure: [{ code: 'signingCredential.untrusted' }, { code: 'assertion.dataHash.mismatch', explanation: 'hash mismatch' }],
    }))
    expect(v.level).toBe('invalid')
    expect(v.label).toBe('Validation failed')
    expect(v.sentence).toContain('(+1 more issue)')
    expect(v.sentence).not.toContain('signing certificate is not trusted')
  })
})

function node(partial: Partial<OverviewNode>): OverviewNode {
  return { manifestIdx: 0, ingredientCount: 0, inceptions: [], transformations: [], children: [], ...partial }
}

describe('getNodeVerdict', () => {
  it('marks ingredients without credentials as No credentials', () => {
    expect(getNodeVerdict(node({ isStub: true })).level).toBe('none')
  })

  it('prefers Revoked over other states', () => {
    expect(getNodeVerdict(node({ isRevoked: true, validationStatus: TRUSTED })).label).toBe('Revoked')
  })

  it('is Trusted with a trusted code and no failures', () => {
    expect(getNodeVerdict(node({ validationStatus: TRUSTED })).label).toBe('Trusted')
  })

  it('is Invalid on integrity failures', () => {
    expect(getNodeVerdict(node({ validationStatus: { failure: [{ code: 'claimSignature.mismatch' }] } })).level).toBe('invalid')
  })

  it('is Unknown when no results were reported', () => {
    expect(getNodeVerdict(node({})).level).toBe('unknown')
  })
})
