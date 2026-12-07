/** Recover scene preferences from the adapter input that produced a rated reply. */

import { MemoryId } from '@deepseek-ai/dsh-experimental-memory'
import { isAppendSurfaceEvent, type SessionEvent, type SessionId } from '@deepseek-ai/dsh-session'
import { z } from 'zod'
import { readOceanRequestInput } from './request-input.ts'
import { requestSourceReader } from './request-sources.ts'
import { CognitiveSourceId } from './types.ts'

const sceneHit = z.object({
  matchKind: z.literal('conversation-scene'), sourceRevision: z.int().positive(),
  hits: z.array(z.object({ messageId: z.string() })),
})

/** A preference revision present in an observed main request for the cited reply. */
export interface ReplyPreference {
  readonly id: MemoryId
  readonly revision: number
  readonly content: string
  readonly scene: string
}

/** Index a complete Session window for feedback on its own finalized responses.
 * @param sessionId - Owner of the Session history.
 * @param inheritedCount - Number of events inherited from a fork parent.
 * @param events - Complete, ordered canonical Session events.
 * @returns A lookup for the original owner message and verified scene preference inputs.
 */
export function replyPreferenceReader(sessionId: SessionId, inheritedCount: number, events: readonly SessionEvent[]) {
  const replies = new Map<string, Extract<SessionEvent, { type: 'assistant/message' }>>()
  for (const event of events) {
    if (event.type === 'assistant/message' && event.seq >= inheritedCount
      && isAppendSurfaceEvent(event) && !event.data.interrupted) replies.set(event.data.message.id, event)
  }
  const traces = events.filter(event => event.type === 'cognition/trace-end')
  const activation = new Map(events.flatMap(event => event.type === 'cognition/activation-batch'
    ? [[event.data.traceId, event.data.events] as const] : []))
  const inspect = requestSourceReader(sessionId, events, true)

  return (messageId: string) => {
    const reply = replies.get(messageId)
    if (!reply) return
    const settled = traces.find(trace => trace.data.assistantEventSeq === reply.seq && trace.data.status === 'completed')
    const attempt = settled?.data.requestAttempts?.find(candidate => candidate.settlementType === 'assistant/message'
      && candidate.settlementEventSeq === reply.seq)
    if (!attempt) return
    const replay = readOceanRequestInput(sessionId, events, attempt.submissionEventSeq)
    if (replay.status !== 'frozen' || replay.adapter.status !== 'observed' || replay.submission.requestKind !== 'main') return

    const start = events.slice(inheritedCount, reply.seq).findLast(event => event.type === 'turn/start' && event.data.turn === reply.data.turn)
    if (!start) return
    const inputs = replay.adapter.input.messages.filter(input => input.eventSeq > start.seq)
    const owner = inputs.findLast(input => input.message.source.kind === 'user')
    const event = owner && events[owner.eventSeq]
    if (event?.type !== 'user/message' || event.data.source.kind !== 'user' || !('rpcId' in event.data.source)
      || 'principal' in event.data.source || 'aevoraOwnerQq' in event.data.source || event.sourceEventSeqs?.length
      || !isAppendSurfaceEvent(event)) return

    const preferences: ReplyPreference[] = []
    for (const input of inputs) {
      if (input.message.source.kind !== 'conscious-ocean-context') continue
      const context = input.message.content[0]
      if (context?.type !== 'text') continue
      const decisions = activation.get(input.message.source.traceId) ?? []
      for (const range of inspect(input).sources) {
        if (range.kind !== 'memory' || range.status !== 'located' || range.revision === undefined
          || range.start === undefined || range.end === undefined) continue
        const matched = decisions.find(decision => decision.reasonCode === 'request-direct-hit'
          && decision.sourceRefs.includes(CognitiveSourceId(range.id)))
        const hit = sceneHit.safeParse(matched?.data).data
        if (hit?.sourceRevision !== range.revision || !hit.hits.some(value => value.messageId === event.data.id)) continue
        const fragment = context.text.slice(range.start, range.end)
        const sceneStart = fragment.lastIndexOf('\nApplicability: ')
        const revisionStart = fragment.lastIndexOf('\nSource revision: ')
        if (sceneStart < 0 || revisionStart < sceneStart) continue
        const content = fragment.slice(fragment.indexOf('\n') + 1, sceneStart)
        const scene = fragment.slice(sceneStart + '\nApplicability: '.length, revisionStart)
        preferences.push({ id: MemoryId(range.id.slice('memory:'.length)), revision: range.revision, content, scene })
      }
    }
    return { ownerMessageId: event.data.id, preferences }
  }
}
