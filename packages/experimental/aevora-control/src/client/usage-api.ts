/** Local voice observations and owner-only Session reports for the companion workspace. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-experimental-client-ui-voice-input/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { UsageReport, VoiceReceipt } from '../usage-types.ts'

/** The UI never asks for raw Session events or voice content. */
export interface UsageApi {
  read(id: SessionId | null, signal: AbortSignal): Promise<UsageReport | null>
  title(id: SessionId): string | undefined
}

/**
 * @param ctx - Client scope owning the control Remote and chat list.
 * @returns An explicit report reader with no background polling.
 */
export function createUsageApi(ctx: Context): UsageApi {
  const remote = ctx.remote.aevoraControl
  function save(id: SessionId, receipt: VoiceReceipt) {
    void remote.observeVoiceUsage(id, receipt).then(result => {
      if (!result.ok || !result.value) console.warn('Voice usage receipt unavailable')
    }, () => console.warn('Voice usage transport unavailable'))
  }
  ctx.on('voice-input/recognition', (id, receipt) => {
    save(id, { kind: 'asr', operation: crypto.randomUUID(), tasks: 1, userSeq: null,
      status: receipt.status, provider: receipt.provider, reason: receipt.reason, durationMs: receipt.durationMs,
      input: receipt.usage.inputTokens, output: receipt.usage.outputTokens, audioSeconds: receipt.usage.audioSeconds, characters: null })
  }, { global: true })
  ctx.inject(['voiceOutput'], scope => {
    const { playback, mode } = scope.voiceOutput
    let active: { batch: string; session: SessionId; at: number } | undefined
    let completed: string | undefined
    scope.effect(() => playback.subscribe(() => {
      const snapshot = playback.getSnapshot()
      if (!snapshot?.batchId || completed === snapshot.batchId) return
      if (active?.batch !== snapshot.batchId) {
        const session = mode.getSnapshot().session
        if (!session) return
        active = { batch: snapshot.batchId, session, at: performance.now() }
      }
      if (!snapshot.outcome || !snapshot.tasks) return
      completed = snapshot.batchId
      save(active.session, { kind: 'tts', operation: active.batch, tasks: snapshot.tasks, provider: null,
        status: snapshot.outcome === 'done' ? 'completed' : snapshot.stopReason === 'playback-failed' ? 'failed' : 'cancelled',
        reason: snapshot.stopReason ?? null, userSeq: snapshot.userSeq, durationMs: Math.round(performance.now() - active.at),
        input: snapshot.usage.inputTokens, output: snapshot.usage.outputTokens,
        audioSeconds: null, characters: snapshot.usage.characters })
    }), 'aevora-control: settled playback observations')
  })
  return {
    read: async (id, signal) => {
      const response = await remote.readUsage(id, signal)
      if (!response.ok) throw response.error
      return response.value
    },
    title: id => ctx.sessions.list.getSnapshot().byId[id]?.displayTitle,
  }
}
