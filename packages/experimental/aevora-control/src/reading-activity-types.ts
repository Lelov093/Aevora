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
}

/** User edit of the displayed grant revision. Zero denotes a chat with no prior grant. */
export interface ReadingActivityChange {
  sessionId: string
  expectedRevision: number
  action: 'save' | 'pause' | 'resume' | 'revoke'
  spec?: ReadingActivitySpec
}

/** The current selection and revision after applying or declining a settings edit. */
export interface ReadingActivityResult {
  kind: 'ok' | 'conflict' | 'invalid' | 'unavailable'
  snapshot: ReadingActivitySnapshot
}
