/** Final recognition receipts. Audio, transcripts and provider responses stay with their owners. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-api-remotes/client'
import type { SpeechUsage } from '@deepseek-ai/dsh-experimental-speech-to-text/types'

/** One client request, including the last received partial counters on failure. */
export interface RecognitionReceipt {
  provider: string | null
  status: 'completed' | 'failed' | 'cancelled'
  reason: string | null
  durationMs: number
  usage: SpeechUsage
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Final, content-free counters for one recognition task.
     * @mode emit
     * @param session - Chat that requested recognition.
     * @param receipt - Observed task outcome and counters.
     */
    'voice-input/recognition'(session: SessionId, receipt: RecognitionReceipt): void
  }
}

/**
 * @param ctx - Voice input lifetime.
 * @param session - Initiating chat.
 * @param receipt - Terminal observation.
 */
export function reportRecognition(ctx: Context, session: SessionId, receipt: RecognitionReceipt): void {
  try { ctx.emit('voice-input/recognition', session, receipt) }
  catch (error) { console.warn('Voice usage observation failed', error instanceof Error ? error.name : 'unknown') }
}
