/** Ordered playback receipts for a retained Session, independent of microphone ownership. */
import type { ClientRemote, SessionId } from '@deepseek-ai/dsh-api-remotes/client'
import type { VoicePlaybackObservation } from '@deepseek-ai/dsh-client-ui-voice/client'
import type {} from '@deepseek-ai/dsh-experimental-voice-turns/remote'

/** Owns one voice activity's playback sequence and receipt lifetime. */
export class VoicePlaybackReporter {
  private parallel = false
  private capturing = false
  private batch: VoicePlaybackObservation['batchId'] = null
  private phase = ''
  private sequence = 0
  private writes = Promise.resolve(true)

  constructor(private readonly remote: Pick<ClientRemote['voiceTurns'], 'observePlayback'>, private readonly sessionId: SessionId) {}

  /** @param parallel - the active ASR stream's resolved parallel setting. */
  opened(parallel: boolean): void { this.parallel = parallel; this.capturing = true }

  /** A terminal receipt for the last batch can still be sent after capture closes. */
  closed(): void { this.capturing = false }

  /** @param snapshot - the playback owner's current observation. */
  observe(snapshot: VoicePlaybackObservation | null): void {
    if (!snapshot || snapshot.batchId === null) return
    const phase = `${snapshot.phase}/${snapshot.outcome}/${snapshot.step}/${snapshot.attempt}`
    if (snapshot.batchId === this.batch && phase === this.phase) return
    if (snapshot.batchId !== this.batch) { this.batch = snapshot.batchId; this.sequence = 0 }
    this.phase = phase
    const { userPaused: _user, candidatePaused: _candidate, systemPaused: _system, userSeq: _seq, tasks: _tasks,
      stopReason, ...observation } = snapshot
    const identity = { sessionId: this.sessionId, requestId: snapshot.requestId, batchId: snapshot.batchId }
    if (snapshot.outcome === 'stopped') console.info('Voice playback stopped', { ...identity, reason: stopReason ?? 'unknown' })
    if (!this.parallel || (!this.capturing && snapshot.outcome === null)) return
    const input = { ...observation, batchId: snapshot.batchId, sequence: this.sequence++ }
    this.writes = this.writes.then(async () => {
      try {
        const result = await this.remote.observePlayback(this.sessionId, input)
        if (result.ok) return true
        console.warn('Voice playback receipt rejected', { ...identity, code: result.error.code })
      } catch (_transportFailure) { console.warn('Voice playback receipt unavailable', identity) }
      return false
    })
  }

  /** @returns whether the latest queued observation reached the Host. */
  settled(): Promise<boolean> { return this.writes }
}
