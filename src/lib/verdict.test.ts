import { describe, it, expect } from 'vitest'
import { getReportVerdict, getNodeVerdict, getNodeFailures, reportPillLevel } from './verdict'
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

  it('stays Trusted when only an ingredient signer is off-list, and says so', () => {
    const r = {
      manifests: [
        { label: 'active', assertions: {}, validationResults: TRUSTED },
        { label: 'ing', assertions: {}, validationResults: { success: [], failure: [{ code: 'signingCredential.untrusted' }] } },
      ],
    } as unknown as ConformanceReport
    const v = getReportVerdict(r)
    expect(v.level).toBe('trusted')
    expect(v.untrustedIngredients).toBe(1)
    expect(v.sentence).toContain('1 ingredient in its history is signed by someone not on a trust list')
    expect(v.signerTrustSource).toBe('c2pa')
  })

  it('is Not trusted when this file\'s own signer is off-list', () => {
    const v = getReportVerdict(report({ success: [{ code: 'signingCredential.trusted' }], failure: [{ code: 'signingCredential.untrusted' }] }))
    expect(v.level).toBe('untrusted')
    expect(v.untrustedIngredients).toBe(0)
    expect(v.signerTrustSource).toBeNull()
  })

  it('still names the signer\'s trust list when the file is revoked', () => {
    const v = getReportVerdict(report(TRUSTED, { usedITL: true, _icaOcsp: { active: { status: 'revoked' } } }))
    expect(v.level).toBe('revoked')
    expect(v.trustSource).toBeNull()
    expect(v.signerTrustSource).toBe('itl')
  })

  it('still fails validation when an ingredient has an integrity failure', () => {
    const r = {
      manifests: [
        { label: 'active', assertions: {}, validationResults: TRUSTED },
        { label: 'ing', assertions: {}, validationResults: { success: [], failure: [{ code: 'assertion.dataHash.mismatch' }] } },
      ],
    } as unknown as ConformanceReport
    expect(getReportVerdict(r).level).toBe('invalid')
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

  it('trusts an ingredient whose recorded results say trusted and whose deltas add no failure', () => {
    // c2pa-rs reports ingredient manifests only as deltas, so no trust code here.
    const v = getNodeVerdict(node({
      isIngredient: true,
      validationStatus: { success: [{ code: 'ingredient.manifest.validated' }, { code: 'signingCredential.ocsp.notRevoked' }], failure: [] },
      recordedStatus: { success: [{ code: 'claimSignature.validated' }, { code: 'signingCredential.trusted' }], failure: [] },
    }))
    expect(v.level).toBe('trusted')
  })

  it('marks an ingredient untrusted when this check finds its signer untrusted, whatever was recorded', () => {
    const v = getNodeVerdict(node({
      isIngredient: true,
      validationStatus: { failure: [{ code: 'signingCredential.untrusted' }] },
      recordedStatus: { success: [{ code: 'signingCredential.trusted' }], failure: [] },
    }))
    expect(v.level).toBe('untrusted')
  })

  it('does not call an ingredient Not trusted just because no trust code was reported', () => {
    const v = getNodeVerdict(node({
      isIngredient: true,
      validationStatus: { success: [{ code: 'ingredient.manifest.validated' }], failure: [] },
    }))
    expect(v.level).toBe('valid')
    expect(v.label).toBe('Signature valid')
  })

  it('lets a delta success clear a recorded failure', () => {
    const v = getNodeVerdict(node({
      isIngredient: true,
      validationStatus: { success: [{ code: 'signingCredential.trusted' }], failure: [] },
      recordedStatus: { success: [], failure: [{ code: 'signingCredential.untrusted' }] },
    }))
    expect(v.level).toBe('trusted')
  })

  it('uses a full re-validation on its own, ignoring older recorded failures', () => {
    // Older ingredients record no results, so c2pa-rs re-checks them in full.
    const v = getNodeVerdict(node({
      isIngredient: true,
      validationStatus: {
        success: [{ code: 'claimSignature.validated' }, { code: 'assertion.hashedURI.match' }],
        failure: [{ code: 'signingCredential.untrusted' }],
      },
      recordedStatus: { success: [], failure: [{ code: 'assertion.hashedURI.mismatch' }] },
    }))
    expect(v.level).toBe('untrusted')
  })

  it('lists the recorded failure behind an Invalid ingredient, not just the deltas', () => {
    const n = node({
      isIngredient: true,
      validationStatus: { success: [{ code: 'ingredient.manifest.validated' }], failure: [] },
      recordedStatus: { success: [], failure: [{ code: 'assertion.dataHash.mismatch' }] },
    })
    expect(getNodeVerdict(n).level).toBe('invalid')
    expect(getNodeFailures(n).map(f => f.code)).toEqual(['assertion.dataHash.mismatch'])
  })

  it('is Unknown when no results were reported', () => {
    expect(getNodeVerdict(node({})).level).toBe('unknown')
  })
})

describe('test-certificate trust', () => {
  it('gives the header its own pill style, never the green trusted one', () => {
    expect(reportPillLevel(getReportVerdict(report(TRUSTED, { usedTestCerts: true })))).toBe('test')
    expect(reportPillLevel(getReportVerdict(report(TRUSTED)))).toBe('trusted')
  })

  it('marks the root card as trusted via a test certificate', () => {
    const v = getNodeVerdict(node({ validationStatus: TRUSTED, testTrust: true }))
    expect(v.level).toBe('test')
    expect(v.sentence).toContain('not an official trust list')
  })

  it('still lets failures win over test trust', () => {
    const v = getNodeVerdict(node({ testTrust: true, validationStatus: { success: [{ code: 'signingCredential.trusted' }], failure: [{ code: 'claimSignature.mismatch' }] } }))
    expect(v.level).toBe('invalid')
  })
})
