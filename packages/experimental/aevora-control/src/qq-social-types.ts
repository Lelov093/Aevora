export type { QqOwnerImageChoice, QqOwnerImageRequest, QqOwnerImageResult } from './qq-owner-image-record.ts'

/** Connection refusals contain no account identifiers, provider diagnostics or secret material. */
export type QqConnectionProblem = 'occupied' | 'changed' | 'app-id' | 'missing' | 'credential' | 'storage' | 'unconfirmed' | 'cleanup'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The connection form uses the reason to choose an actionable localized message. */
    'aevora/qq-connection': { readonly reason: QqConnectionProblem }
  }
}

/** Optional controls owned by one QQ audience. Omitted fields inherit from its Session. */
export interface QqTurnControls { maxTokens?: number; maxCalls?: number; reasoningEffort?: string }

/** An unresolved incoming message is independent of the latest reply or send receipt. */
export type QqInboxProblem = 'unconfirmed' | 'missing' | 'unavailable' | 'partial' | 'mismatch' | 'changed' | 'revoked'

/** Settings and outcomes for explicitly authorized QQ Bot conversations. */
export interface QqRule {
  kind: 'private' | 'group'
  peer: string
  label: string
  topic: string
  /** Explicit permission to consider ordinary group messages on any subject. */
  allTopics?: boolean
  /** Zero disables the time interval between decisions. */
  minutes: number
  active: boolean
  revision: number
  provider: string
  model: string
  last: string
  receipt: string
  receivedCount?: number
  inboxIssues?: { messageId: string; reason: QqInboxProblem }[]
  /** Absent for ordinary contacts, groups and grants created before explicit owner confirmation. */
  ownerSession?: string
  ownerTitle?: string
  /** Bound external destination, independent of confirmed owner identity. */
  sessionTarget?: string
  sessionTitle?: string
  controls?: QqTurnControls
}

/** The exact grant and revision selected in Desktop. */
export interface QqReviewTarget {
  partner: string; appId: string; accountRevision: number; revision: number; kind: 'private' | 'group'; peer: string
}
/** Optional page selection travels with the grant in a single RPC argument. */
export interface QqReviewQuery extends QqReviewTarget { sessionId?: string; before?: QqReviewSource; focus?: QqReviewSource }
export interface QqReviewSource { sessionId: string; seq: number; revision: number }
export interface QqReviewRow extends QqReviewSource {
  member?: number; at: number; sender: string; text: string; direction: 'received' | 'sent' | 'shared' | 'legacy'; own: boolean
}
export interface QqReviewAnswer { question: string; text: string; sources: QqReviewSource[]; at: number }
export interface QqReviewPage {
  sessionId: string; sessions: QqSessionChoice[]; rows: QqReviewRow[]; answers: QqReviewAnswer[]
  before?: QqReviewSource; replySeq?: number
  delivery?: { replyTo: string; status: 'pending' | 'unknown' | 'sent'; receipt?: string }
}
/** One desktop conversation offered to the owner binding editor. */
export interface QqSessionChoice { id: string; title: string }

/** One companion's current QQ connection and grants, without credential material. */
export interface QqSocialState {
  partner: string
  name: string
  appId: string
  active: boolean
  /** Another companion owns the active gateway. Its identity and account details stay private. */
  occupied?: boolean
  /** Old reservations without enough evidence to identify their conversation. */
  unverifiedLegacy?: number
  revision: number
  status: 'off' | 'connecting' | 'ready' | 'failed'
  selectedModel: string
  selectedProvider: string
  pairing: { code: string; kind: 'private' | 'group'; peer: string; expires: number } | null
  rules: QqRule[]
}

/** Per-conversation changes displayed in the Desktop grant editor. */
export interface QqRuleChange {
  /** Omitted preserves the destination. Empty restores the dedicated Session. */
  sessionTarget?: string
  /** Text the desktop owner explicitly releases to just this recipient. */
  shareText?: string
  partner: string
  appId: string
  accountRevision: number
  expectedProvider: string
  expectedModel: string
  controls?: QqTurnControls
  kind: 'private' | 'group'
  peer: string
  label: string
  topic: string
  /** Absent on older grants, which use their existing topic keywords. */
  allTopics?: boolean
  minutes: number
  active: boolean
  revision: number
}
