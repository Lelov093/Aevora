/** Read-side facts for the latest approved frame in an ordinary Session. */
import type { SessionProjectionSummaryExcluded } from '@deepseek-ai/dsh-session-projection/types'

/** A local operation and its capture time as displayed in its owning Session. */
export interface KeyFrameReceipt {
  readonly operationId: string
  readonly capturedAt: number
  readonly submission: 'available' | 'started'
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** Latest retained frame in its original Session. */
    'aevora-control/key-frame': SessionProjectionSummaryExcluded<KeyFrameReceipt> | null
  }
}
