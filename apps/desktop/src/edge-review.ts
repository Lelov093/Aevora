/** One playback-controlled announcement for the selected foreground Edge tab. */
import { openEdgeTabAudio } from './edge-tab-audio.ts'
import type { EdgeReviewPlayback, EdgeReviewState } from './external-observation-protocol.ts'

const reviewDurationMs = 25_000
const lastSampleLimitMs = 900
const minPlayedMs = 900

/** Lifetime and local receipt for a playback-only review. */
export interface EdgeReview {
  read(): EdgeReviewState
  stop(): void
}

/**
 * Allow one queued note after a checked playing interval followed by a pause.
 * @param videoId - The approved public Douyin video identifier.
 * @param signal - Lifetime of the selection, primary window and observation owner.
 * @param foreground - Whether the selected native window still owns foreground.
 * @param offer - Starts the existing pet output and returns its cancellation callback.
 * @returns Local review controls, including the temporary extension pairing.
 */
export async function openEdgeReview(videoId: string, signal: AbortSignal, foreground: () => boolean,
  offer: () => () => void): Promise<EdgeReview> {
  let phase: Exclude<EdgeReviewState['phase'], 'idle'> = 'pairing'
  let pairedAt: number | undefined
  let lastSample: number | undefined
  let player: string | undefined
  let position: number | undefined
  let playedFrom: number | undefined
  let playedAt: number | undefined
  let cancelSpeech: (() => void) | undefined
  let stopped = false
  let revoked = false
  const pairingDeadline = Date.now() + 60_000

  function current(): boolean {
    const now = Date.now()
    return !stopped && !revoked && !signal.aborted && foreground()
      && (pairedAt === undefined ? now < pairingDeadline : now - pairedAt < reviewDurationMs)
      && (lastSample === undefined || now - lastSample < lastSampleLimitMs)
  }

  function update(reading: EdgeReviewPlayback): boolean {
    if (player !== undefined && (reading.player !== player || reading.positionMs + 100 < (position ?? 0))) {
      revoke()
      return false
    }
    lastSample = Date.now()
    player = reading.player
    position = reading.positionMs
    if (reading.playing) {
      if (phase === 'offered') { revoke(); return false }
      playedFrom ??= reading.positionMs
      playedAt ??= Date.now()
      phase = 'playing'
    } else if (phase !== 'offered') {
      phase = 'paused'
      if (playedFrom !== undefined && playedAt !== undefined && Date.now() - playedAt >= minPlayedMs
        && reading.positionMs - playedFrom >= minPlayedMs) {
        phase = 'offered'
        cancelSpeech = offer()
      }
    }
    return true
  }

  function revoke(): void {
    revoked = true
    cancelSpeech?.()
    cancelSpeech = undefined
  }

  const transport = await openEdgeTabAudio(current, {
    publicVideoId: videoId,
    pair() { pairedAt = Date.now() },
    update,
  })
  const timer = setInterval(() => {
    if (transport.closed || signal.aborted || (pairedAt === undefined ? Date.now() >= pairingDeadline : !current())) stop()
  }, 200)
  signal.addEventListener('abort', stop, { once: true })
  if (signal.aborted) stop()

  function stop(): void {
    if (stopped) return
    stopped = true
    if (phase !== 'offered') phase = 'ended'
    signal.removeEventListener('abort', stop)
    clearInterval(timer)
    revoke()
    transport.stop()
  }

  return { read: () => ({ phase, ...phase === 'pairing' && pairedAt === undefined ? { pairing: transport.pairing } : {} }), stop }
}
