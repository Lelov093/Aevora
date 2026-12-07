/** The spoken copy of a retained observation, addressed to its original Session. */
import type { SessionId, SessionSeq } from '@deepseek-ai/dsh-session/types'

/** Normal shares worthwhile findings. Low shares only important findings. */
export type ObservationSharingLevel = 'normal' | 'low'

/** A trusted interpretation of how useful an observation would be to share. */
export type ObservationImportance = 'worth-sharing' | 'important'

/** A retained summary that has been selected for the companion's speaker. */
export interface ObservationAnnouncement {
  readonly sessionId: SessionId
  readonly seq: SessionSeq
  readonly summary: string
}

/** An explicit speech permission for an authorized observation activity. */
export interface ObservationSpeechGrant {
  readonly signal: AbortSignal
  /**
   * Offer a brief announcement to the companion for its original Session.
   * @param announcement - Exact summary already recorded in the Session.
   * @param signal - Cancellation of this speech, including pending synthesis and playback.
   * @returns Settlement of the speech or its cancellation.
   */
  readonly announce: (announcement: ObservationAnnouncement, signal: AbortSignal) => Promise<void>
}
