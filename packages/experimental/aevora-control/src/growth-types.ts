/** Owner-visible methods, single-turn reservations and recorded decisions in the current Profile. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** Built-in research instructions and work methods extracted from this Profile. */
export type GrowthMethod = 'research' | 'work'
/** Owner feedback for one version, independent of its adoption decision. */
export type GrowthRating = 'better' | 'same' | 'worse' | 'insufficient' | 'missed' | 'misapplied' | 'corrected'
/** Evidence from one reserved turn, without a judgment of its quality. */
export type GrowthOutcome = 'included' | 'unmatched' | 'exception' | 'unconfirmed'

/** One observation or explicit decision. A dispatch only establishes whether instructions were present. */
export interface GrowthRecord {
  at: number
  kind: 'adopt' | 'pause' | 'rate' | GrowthOutcome
  rating?: GrowthRating | undefined
  note?: string | undefined
  sessionId?: SessionId | undefined
  turn?: number | undefined
}

/** Version and review revision identify the exact decision shown to the owner. */
export interface GrowthVersion {
  method: GrowthMethod
  version: number
  revision: number
  title: string
  scope: string
  exceptions: string
  steps: string[]
  origin: { sessionId: SessionId; request: number; evidence: number[] } | null
  status: 'adopted' | 'paused' | 'candidate' | 'previous'
  history: GrowthRecord[]
}

/** Current versions, retained drafts and pending reservations for the Profile owner. */
export interface GrowthSnapshot {
  unsavedTrial: boolean
  methods: GrowthVersion[]
  sessions: SessionId[]
  trials: { sessionId: SessionId; method: GrowthMethod; version: number; token: string }[]
}

/** A reservation is separate from starting a turn or adopting a version. */
export type GrowthAction =
  | { kind: 'trial'; sessionId: SessionId }
  | { kind: 'cancel'; sessionId: SessionId; token: string }
  | { kind: 'pause'; note: string }
  | { kind: 'adopt'; note: string }
  | { kind: 'rate'; rating: GrowthRating; note: string }

/** The version and review revision must still match at the time of writing. */
export interface GrowthChange {
  method: GrowthMethod
  version: number
  revision: number
  action: GrowthAction
}

/** Rejected or unconfirmed actions require a fresh read before retrying. */
export type GrowthResult = 'saved' | 'stale' | 'busy' | 'unavailable' | 'failed'
