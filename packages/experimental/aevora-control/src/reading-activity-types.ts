/** Settings and receipts shown for one partner's scheduled reading in the current Profile. */

/** The disclosed public query used when a reading plan supplies neither a topic nor a starting page. */
export const DEFAULT_READING_TOPIC = '今日科学与文化新闻'

/** An absent discovery policy retains the original fixed-page, daily permission. */
export interface ReadingActivitySpec {
  url: string
  firstRunAt: string
  timeZone: string
  limit: number | null
  discovery?: { topic: string; intervalMinutes: number; endsAt: string | null }
  /** An explicit grant to share relevant discoveries for the named topic in the pet's bound chat. */
  proactiveShare?: boolean
  /** A separate, finite grant. Exact pages rotate one at a time, with no search fallback. */
  research?: {
    sources: string[]
    keyword: string
    condition: string
    timing: 'private' | 'on-request' | 'after-work'
  }
}

/** A saved literal passage, addressed within the reader's rendered text and its original Session. */
export interface ResearchEvidence {
  seq: number
  source: string
  readAt: string
  excerpt: string
  offset: number
  version: number
  matched: boolean
}

/** Versions are local to one exact URL and authorization. */
export interface ResearchStudy {
  id: string
  question: string
  keyword: string
  condition: string
  status: 'unresolved' | 'observed' | 'compare' | 'conflict'
  evidence: ResearchEvidence[]
}

/** The latest attempt and the allowance already spent, including interrupted dispatches. */
export interface ReadingActivityView {
  id: string
  revision: number
  spec: ReadingActivitySpec
  state: 'active' | 'paused' | 'completed' | 'revoked'
  used: number
  nextAt: string | null
  endsAt: string | null
  last: { at: string; outcome: 'read' | 'failed' | 'cancelled' | 'unknown'; detail: string; source?: string } | null
  shareState?: 'waiting' | 'shared' | 'skipped' | 'stopped' | 'unknown'
  /** Original delivery coordinates, including older attempts without enough evidence to repair. */
  shareReview?: {
    id: string
    readSeq: number
    topic?: string
    targetSessionId?: string
    problem: 'unconfirmed' | 'missing' | 'unavailable' | 'incomplete' | 'mismatch'
  }
  queuedShares?: number
  pendingShareId?: string
  endedShares?: number
}

/** The selected partner and their effective reading permission at the time of inspection. */
export interface ReadingActivitySnapshot {
  partnerId: string
  sessionId: string
  partnerName: string
  readerAvailable: boolean
  searchAvailable?: boolean
  sharingAvailable?: boolean
  /** Whether the pet's saved binding names a current workspace and Session. */
  shareBindingReady?: boolean
  activity: ReadingActivityView | null
  studies?: ResearchStudy[]
}

/** Only a new authorization can start a fresh allowance. Edits refer to the grant when the form opened. */
export type ReadingActivityChange = {
  sessionId: string
  /** Select the independent topic schedule. Absent for regular reading. */
  research?: boolean
  /** Zero denotes a chat with no previous grant. */
  expectedRevision: number
} & (
  | { action: 'create'; spec: ReadingActivitySpec }
  | { action: 'edit'; activityId: string; expectedState: 'active' | 'paused'; expectedUsed: number; spec: ReadingActivitySpec }
  | { action: 'pause' | 'resume' | 'revoke' }
  | { action: 'check-share' | 'end-share'; shareId: string }
  | { action: 'share-now'; shareId: string }
)

/** Stable address of a discovery, independent of the current pet binding. */
export interface DiscoveryAddress {
  partnerId: string
  sessionId: string
  messageId: string
}

/** One matched delivery, with its original excerpt and Profile-only reading state. */
export interface InboxDiscovery extends DiscoveryAddress {
  seq: number
  topic: string
  source: string
  excerpt: string
  readAt: string
  openedAt: string | null
  later: boolean
}

/** Saved messages and separate counts for deliveries without a usable message. */
export interface ReadingInboxSnapshot {
  partnerId: string
  partnerName: string
  items: InboxDiscovery[]
  waiting: number
  review: boolean
  /** A separate research receipt opens its own controls, never the daily permission. */
  researchReview?: boolean
  researchWaiting?: number
  stopped: number
  unavailable: number
}

/** The current selection and revision after applying or declining a settings edit. */
export interface ReadingActivityResult {
  kind: 'ok' | 'conflict' | 'invalid' | 'unavailable'
  snapshot: ReadingActivitySnapshot
}
