/**
 * Types for the C2PA Conformance Tool.
 * Report format is crJSON (native) + conformance-tool metadata.
 */

import type { CrJson, CrJsonSignatureInfo, CrJsonValidationResults } from './crjson'

export type {
  CrJson,
  CrJsonManifestEntry,
  CrJsonValidationResults,
  CrJsonAssertionItem,
  CrJsonIngredientItem,
  CrJsonSignatureInfo,
  CrJsonClaimInfo
} from './crjson'

export interface IcaOcspInfo {
  status: 'good' | 'revoked' | 'unknown' | 'inaccessible' | 'no_responder' | 'untrusted_root' | 'root_ca'
  responderUrl?: string
  responder_url?: string
  icaSubjectCn?: string
  icaIssuerCn?: string
  serialNumber?: string
  thisUpdate?: string
  nextUpdate?: string
  revokedAt?: string
  revocationReason?: string
}

/** Report returned by processFile: crJSON (native format) plus conformance-tool metadata */
export interface ConformanceReport extends CrJson {
  usedITL?: boolean
  usedTestCerts?: boolean
  fetchedRemoteManifest?: boolean
  remoteManifestUrl?: string
  _icaOcsp?: Record<string, IcaOcspInfo>
  _conformanceToolVersion?: {
    commit: string
    shortCommit: string
    date: string
    branch: string
    generatedAt: string
  }
}

/** One validation status row in the report UI */
export interface ValidationStatusItem {
  code: string
  success: boolean
  isInterim?: boolean
  isInformational?: boolean
  explanation?: string
}

/** Node in the overview provenance tree */
export interface OverviewNode {
  /** Stable path id within the tree ("0", "0.1", …); used for selection. */
  id?: string
  manifestIdx: number
  /** Display title: the file name for the root, the ingredient title otherwise. */
  title?: string
  issuer?: string
  claimGenerator?: string
  signer?: string
  mimeType?: string | null
  thumbnailSrc?: string
  date?: string
  ingredientCount: number
  inceptions: string[]
  transformations: string[]
  /** Rubric trait ids for inceptions then transformations, index-aligned with their texts. */
  signalTraits?: string[]
  relationship?: string
  isStub?: boolean
  children: OverviewNode[]
  isRevoked?: boolean
  isOcspGood?: boolean
  isIcaOcspGood?: boolean
  isFullChainOcsp?: boolean
  icaName?: string
  leafOcspStatus?: string
  icaOcspStatus?: string
  /**
   * For a credentialed ingredient: the codes found when this check re-validated
   * it, which c2pa-rs reports only as *deltas* from the recorded results. An
   * empty or trust-free delta means "agrees with what was recorded", not
   * "untrusted".
   */
  validationStatus?: CrJsonValidationResults
  /** The root's signer was trusted only via a test certificate the user loaded. */
  testTrust?: boolean
  /** True for any manifest other than the file's own active manifest. */
  isIngredient?: boolean
  /**
   * The validation results the parent's ingredient assertion recorded when
   * this ingredient was added (validationResults.activeManifest in v3, or the
   * older validationStatus list).
   */
  recordedStatus?: CrJsonValidationResults
}

/** Node in the ingredient provenance tree */
export interface IngredientTreeNode {
  title: string
  format?: string
  relationship?: string
  thumbnailSrc?: string
  claimGenerator?: string
  isRoot: boolean
  children: IngredientTreeNode[]
}

/** Grouped validation status by manifest */
export interface ManifestValidationGroup {
  label: string
  isActive: boolean
  index: number
  sigInfo?: CrJsonSignatureInfo
  success: ValidationStatusItem[]
  failure: ValidationStatusItem[]
  informational: ValidationStatusItem[]
}

/** Assertion summary row for display */
export interface AssertionSummaryItem {
  key: string
  value: unknown
  digitalSourceType?: string
  isAction?: boolean
  actionName?: string
  description?: string
}
