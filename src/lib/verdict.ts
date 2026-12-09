/**
 * Plain-language trust verdicts for the report header and for each card in
 * the provenance tree. One place decides what "trusted" means so the header,
 * the file card and the tree can never disagree.
 */
import type { ConformanceReport, OverviewNode } from './types'
import type { CrJsonValidationStatus } from './crjson'
import {
  getActiveManifestValidationStatus,
  getAllValidationFailures,
  isAssertionScopedStatus,
  isReportOcspRevoked,
  isReportOcspVerified,
} from './crjson'
import {
  VALIDATION_STATUS,
  VALIDATION_FAILURE_DESCRIPTIONS,
  isOcspRevokedCode,
} from './constants'

export type VerdictLevel = 'trusted' | 'untrusted' | 'invalid' | 'revoked'
export type TrustSource = 'c2pa' | 'itl' | 'test' | null
export type RevocationState = 'full-chain' | 'good' | 'revoked' | 'unchecked'

export interface ReportVerdict {
  level: VerdictLevel
  /** Short pill text, e.g. "Trusted via ITL". */
  label: string
  /** One plain-language sentence explaining the verdict. */
  sentence: string
  /** The list the overall verdict rests on; null unless the verdict is trusted. */
  trustSource: TrustSource
  /**
   * The list this file's own signer was found on, whatever the overall verdict
   * (a revoked or tampered file can still have a listed signer).
   */
  signerTrustSource: TrustSource
  /** Ingredients whose signer isn't on a trust list (doesn't affect this file's own trust). */
  untrustedIngredients: number
  revocation: RevocationState
  /** Trust-relevant failures across the whole manifest store. */
  failures: CrJsonValidationStatus[]
}

export function describeFailure(code: string, explanation?: string): string {
  return VALIDATION_FAILURE_DESCRIPTIONS[code] ?? explanation ?? `Validation failed (code: ${code})`
}

/** A failure list made only of "signer not on a trust list" is untrusted, not broken. */
function onlyUntrustedSigner(failures: CrJsonValidationStatus[]): boolean {
  return failures.length > 0 && failures.every(f => f.code === VALIDATION_STATUS.SIGNING_CREDENTIAL_UNTRUSTED)
}

/** Ingredient manifests whose own signer was reported as not on a trust list. */
function countUntrustedIngredients(report: ConformanceReport): number {
  const activeLabel = (report.active_manifest ?? report.activeManifest) as string | undefined
  const manifests = report.manifests ?? []
  const activeIdx = Math.max(0, activeLabel ? manifests.findIndex(m => m.label === activeLabel) : 0)
  return manifests.filter((m, i) => {
    if (i === activeIdx) return false
    const failure = (m.validationResults as { failure?: CrJsonValidationStatus[] } | undefined)?.failure ?? []
    return failure.some(f => f.code === VALIDATION_STATUS.SIGNING_CREDENTIAL_UNTRUSTED && !isAssertionScopedStatus(f))
  }).length
}

export function getReportVerdict(report: ConformanceReport): ReportVerdict {
  const active = getActiveManifestValidationStatus(report)
  const failures = getAllValidationFailures(report)
  const icas = Object.values(report._icaOcsp ?? {})
  const revoked = isReportOcspRevoked(report) || icas.some(ica => ica.status === 'revoked')
  const ocspGood = isReportOcspVerified(report)

  let revocation: RevocationState = 'unchecked'
  if (revoked) revocation = 'revoked'
  else if (ocspGood && icas.length > 0 && icas.every(ica => ica.status === 'good')) revocation = 'full-chain'
  else if (ocspGood) revocation = 'good'

  const UNTRUSTED = VALIDATION_STATUS.SIGNING_CREDENTIAL_UNTRUSTED
  const hasTrustedCode = active?.success?.some(s => s.code === VALIDATION_STATUS.SIGNING_CREDENTIAL_TRUSTED) ?? false
  // An untrusted signer only counts against this file when it is this file's
  // own signer. An ingredient signed by someone off-list is reported
  // alongside, not as the file's verdict.
  const activeUntrusted = active?.failure?.some(f => f.code === UNTRUSTED) ?? false
  const nonTrustFailures = failures.filter(f => f.code !== UNTRUSTED)
  const listSource: TrustSource = report.usedITL === true ? 'itl' : report.usedTestCerts === true ? 'test' : 'c2pa'
  const signerTrustSource: TrustSource = hasTrustedCode && !activeUntrusted ? listSource : null
  const untrustedIngredients = activeUntrusted || !failures.some(f => f.code === UNTRUSTED)
    ? 0
    : Math.max(1, countUntrustedIngredients(report))
  const trusted = hasTrustedCode && !activeUntrusted && nonTrustFailures.length === 0 && !revoked
  const base = { signerTrustSource, untrustedIngredients, revocation, failures }

  if (trusted) {
    const trustSource = listSource
    const label = trustSource === 'itl'
      ? 'Trusted via ITL'
      : trustSource === 'test'
        ? 'Trusted via test certificate'
        : 'Trusted'
    const listName = trustSource === 'itl'
      ? 'the Interim Trust List, which holds certificates from signers still going through C2PA certification'
      : trustSource === 'test'
        ? 'a test certificate you loaded (not an official trust list)'
        : 'the C2PA Trust List'
    const ingredientNote = untrustedIngredients > 0
      ? ` ${untrustedIngredients === 1 ? '1 ingredient in its history is' : `${untrustedIngredients} ingredients in its history are`} signed by someone not on a trust list.`
      : ''
    return {
      ...base,
      level: 'trusted',
      label,
      sentence: `The signature is intact and the signer was verified against ${listName}.${ingredientNote}`,
      trustSource,
    }
  }

  if (revoked) {
    return {
      level: 'revoked',
      label: 'Certificate revoked',
      sentence: 'A signing certificate in this file has been revoked by its issuer, so the signature can’t be trusted.',
      trustSource: null,
      ...base,
    }
  }

  if (failures.length > 0 && !onlyUntrustedSigner(failures)) {
    const first = failures.find(f => f.code !== VALIDATION_STATUS.SIGNING_CREDENTIAL_UNTRUSTED) ?? failures[0]
    const more = failures.length - 1
    return {
      level: 'invalid',
      label: 'Validation failed',
      sentence: `${describeFailure(first.code, first.explanation)}${more > 0 ? ` (+${more} more issue${more > 1 ? 's' : ''})` : ''}`,
      trustSource: null,
      ...base,
    }
  }

  return {
    level: 'untrusted',
    label: 'Not trusted',
    sentence: 'The signer isn’t on any trust list this tool checks, so who made this file can’t be confirmed.',
    trustSource: null,
    ...base,
  }
}

// ── Per-node verdicts for the provenance tree ─────────────────────────

/** 'test': trusted only because of a test certificate the user loaded. */
export type NodeVerdictLevel = VerdictLevel | 'test' | 'valid' | 'none' | 'unknown'

export interface NodeVerdict {
  level: NodeVerdictLevel
  label: string
  sentence: string
}

/**
 * Combine an ingredient's recorded validation results with the deltas this
 * check found. When the parent recorded results for an ingredient, c2pa-rs
 * reports that ingredient only as deltas from them, so the recorded results
 * are the baseline: a delta
 * success clears a recorded failure with the same code, a delta failure adds
 * one, and a trust result found now overrides the recorded one either way.
 */
function effectiveIngredientStatus(node: OverviewNode): { success: CrJsonValidationStatus[]; failure: CrJsonValidationStatus[] } {
  const recorded = node.recordedStatus
  const delta = node.validationStatus
  const deltaSuccess = delta?.success ?? []
  const deltaFailure = delta?.failure ?? []
  // When nothing was recorded (older ingredients), c2pa-rs re-validates the
  // ingredient in full, signature check included. Those results stand alone.
  const fullRevalidation = [...deltaSuccess, ...deltaFailure].some(st => st.code.startsWith('claimSignature.'))
  if (fullRevalidation || !recorded) return { success: deltaSuccess, failure: deltaFailure }
  const deltaSuccessCodes = new Set(deltaSuccess.map(s => s.code))
  const deltaFailureCodes = new Set(deltaFailure.map(f => f.code))
  const untrustedNow = deltaFailureCodes.has(VALIDATION_STATUS.SIGNING_CREDENTIAL_UNTRUSTED)
  const success = [...(recorded?.success ?? []), ...deltaSuccess].filter(s =>
    !deltaFailureCodes.has(s.code) &&
    !(untrustedNow && s.code === VALIDATION_STATUS.SIGNING_CREDENTIAL_TRUSTED),
  )
  const trustedNow = deltaSuccessCodes.has(VALIDATION_STATUS.SIGNING_CREDENTIAL_TRUSTED)
  const failure = [
    ...(recorded?.failure ?? []).filter(f =>
      !deltaSuccessCodes.has(f.code) &&
      !(trustedNow && f.code === VALIDATION_STATUS.SIGNING_CREDENTIAL_UNTRUSTED),
    ),
    ...deltaFailure,
  ]
  return { success, failure }
}

/**
 * The success/failure codes a card's verdict is based on: for an ingredient,
 * its recorded results with this check's deltas applied; otherwise the
 * manifest's own results.
 */
function nodeStatus(node: OverviewNode): { success: CrJsonValidationStatus[]; failure: CrJsonValidationStatus[] } {
  if (node.isStub) return { success: [], failure: [] }
  return node.isIngredient
    ? effectiveIngredientStatus(node)
    : { success: node.validationStatus?.success ?? [], failure: node.validationStatus?.failure ?? [] }
}

/** The failures behind a card's verdict, for listing in its details. */
export function getNodeFailures(node: OverviewNode): CrJsonValidationStatus[] {
  return nodeStatus(node).failure
}

export function getNodeVerdict(node: OverviewNode): NodeVerdict {
  if (node.isStub) {
    return {
      level: 'none',
      label: 'No credentials',
      sentence: 'This ingredient has no Content Credentials of its own, so nothing about it can be verified.',
    }
  }
  const vs = node.validationStatus
  const { success, failure: failures } = nodeStatus(node)
  if (node.isRevoked || failures.some(f => isOcspRevokedCode(f.code))) {
    return {
      level: 'revoked',
      label: 'Revoked',
      sentence: 'The signing certificate has been revoked by its issuer, so this signature can’t be trusted.',
    }
  }
  if (failures.length > 0 && !onlyUntrustedSigner(failures)) {
    return {
      level: 'invalid',
      label: 'Invalid',
      sentence: 'The signature or content integrity could not be verified. This data must not be attributed to the signer.',
    }
  }
  if (failures.length > 0) {
    return {
      level: 'untrusted',
      label: 'Not trusted',
      sentence: 'The signer isn’t on any trust list this tool checks.',
    }
  }
  if (success.some(s => s.code === VALIDATION_STATUS.SIGNING_CREDENTIAL_TRUSTED)) {
    if (node.testTrust) {
      return {
        level: 'test',
        label: 'Trusted via test cert',
        sentence: 'The signature is intact and the signer was verified against a test certificate you loaded, not an official trust list.',
      }
    }
    return {
      level: 'trusted',
      label: 'Trusted',
      sentence: 'The signature is intact and the signer is on a trust list.',
    }
  }
  if (node.isIngredient) {
    // No failures now or when recorded, but no trust result either (older
    // ingredients often recorded only failures).
    return {
      level: 'valid',
      label: 'Signature valid',
      sentence: 'The signature is intact and no problems were found. Whether the signer was on a trust list wasn’t recorded for this ingredient.',
    }
  }
  if (!vs || ((vs.success?.length ?? 0) + (vs.failure?.length ?? 0) + (vs.informational?.length ?? 0) === 0)) {
    return {
      level: 'unknown',
      label: 'Unknown',
      sentence: 'No validation results were reported for this manifest.',
    }
  }
  return {
    level: 'untrusted',
    label: 'Not trusted',
    sentence: 'The signer isn’t on any trust list this tool checks.',
  }
}

/**
 * The pill style for the report header. Trust that rests on a test
 * certificate gets its own colour so it never looks like real trust.
 */
export function reportPillLevel(v: ReportVerdict): NodeVerdictLevel {
  return v.level === 'trusted' && v.trustSource === 'test' ? 'test' : v.level
}

/** Tailwind classes for a status pill, shared by the header, file card and tree. */
export function pillClasses(level: NodeVerdictLevel): string {
  switch (level) {
    case 'trusted':
      return 'bg-green-50 text-green-800 ring-green-600/20 dark:bg-green-900/30 dark:text-green-300 dark:ring-green-400/30'
    case 'invalid':
    case 'revoked':
      return 'bg-red-50 text-red-800 ring-red-600/20 dark:bg-red-900/30 dark:text-red-300 dark:ring-red-400/30'
    case 'test':
      return 'bg-violet-50 text-violet-800 ring-violet-600/20 dark:bg-violet-900/30 dark:text-violet-300 dark:ring-violet-400/30'
    case 'untrusted':
      return 'bg-amber-50 text-amber-800 ring-amber-600/20 dark:bg-amber-900/30 dark:text-amber-300 dark:ring-amber-400/30'
    default:
      return 'bg-gray-100 text-gray-700 ring-gray-500/20 dark:bg-gray-800 dark:text-gray-300 dark:ring-gray-400/30'
  }
}

export function dotClasses(level: NodeVerdictLevel): string {
  switch (level) {
    case 'trusted': return 'bg-green-600'
    case 'invalid':
    case 'revoked': return 'bg-red-600'
    case 'test': return 'bg-violet-600'
    case 'untrusted': return 'bg-amber-500'
    case 'valid': return 'bg-gray-500'
    default: return 'bg-gray-400'
  }
}
