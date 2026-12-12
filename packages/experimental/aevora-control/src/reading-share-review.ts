/** Reconcile a single reading delivery using durable records from the two original chats. */
import type { Context } from '@deepseek-ai/cordis'
import { appendPluginRecord, pluginRecordOf, SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import { z } from 'zod'
import { COMPANION_MESSAGE_RECORD, companionMessageSchema } from './companion-message.ts'
import { petBindingSchema } from './pet-binding.ts'
import { ACTIVITY_READING, activityReading } from './reading-activity-diary.ts'
import type { ReadingActivityView } from './reading-activity-types.ts'
import { READING_SHARE, readingShare, READING_SHARE_TIMING, readingShareTiming } from './reading-share.ts'

/** Reference to one saved reading, retained independently of other delivery attempts. */
export const discoveryRef = z.object({ id: z.uuid(), readSeq: z.int().positive() })

/** The attempt is optional for old grants. Its original timing and destination cannot be inferred later. */
export const shareRecord = discoveryRef.extend({
  state: z.enum(['waiting', 'shared', 'skipped', 'stopped', 'unknown']),
  destination: petBindingSchema.optional(),
  attempt: z.object({
    sourceSessionId: z.string().min(1), partnerId: z.string().min(1), activityId: z.uuid(),
    topic: z.string().min(1).max(512), timingRevision: z.int().nonnegative(), requested: z.boolean(),
  }).optional(),
  problem: z.enum(['unconfirmed', 'missing', 'unavailable', 'incomplete', 'mismatch']).optional(),
})

type Share = z.infer<typeof shareRecord>
type Receipt = z.infer<typeof readingShare>
type Problem = NonNullable<ReadingActivityView['shareReview']>['problem']

function receiptState(events: readonly SessionEvent[], expected: Receipt) {
  let found = false
  for (const event of events) {
    const record = pluginRecordOf(event)
    if (record?.type !== READING_SHARE) continue
    const data = record.data
    if (!data || typeof data !== 'object' || !(('messageId' in data && data.messageId === expected.messageId)
      || ('readSeq' in data && data.readSeq === expected.readSeq))) continue
    const receipt = readingShare.safeParse(data).data
    if (found || !receipt || event.seq <= expected.readSeq || receipt.messageId !== expected.messageId
      || receipt.readSeq !== expected.readSeq || receipt.topic !== expected.topic || receipt.requested !== expected.requested
      || receipt.timingRevision !== expected.timingRevision || receipt.targetSessionId !== expected.targetSessionId) return 'mismatch'
    found = true
  }
  return found ? 'verified' : 'absent'
}

function deliveryProblem(events: readonly SessionEvent[], expected: Receipt, partnerId: string,
  reading: z.infer<typeof activityReading>): Problem | undefined {
  let found = false
  for (const event of events) {
    const record = pluginRecordOf(event)
    if (record?.type !== COMPANION_MESSAGE_RECORD) continue
    const data = record.data
    if (!data || typeof data !== 'object' || !('id' in data) || data.id !== expected.messageId) continue
    const message = companionMessageSchema.safeParse(data).data
    const evidence = message?.reading
    if (found || !message || message.sessionId !== expected.targetSessionId || !evidence || evidence.partnerId !== partnerId
      || evidence.topic !== expected.topic || evidence.source !== reading.source || evidence.excerpt !== reading.excerpt
      || evidence.readAt !== reading.readAt) return 'mismatch'
    found = true
  }
  if (!found) return 'missing'
}

/**
 * Verify both stored records, adding only a missing local receipt. The recipient is never activated or sent a message.
 * @param ctx - Desktop services for the original Profile.
 * @param sourceId - Companion chat that owns the reading.
 * @param share - Unconfirmed delivery with the coordinates captured before dispatch.
 * @param current - Whether this companion and the original destination remain accessible.
 * @returns A verified receipt or the reason to keep the attempt for review.
 */
export async function verifyReadingShare(ctx: Context, sourceId: SessionId, share: Share, current: () => boolean):
Promise<'verified' | Problem> {
  const { attempt, destination } = share
  if (!attempt || !destination?.sessionId) return 'incomplete'
  if (attempt.sourceSessionId !== sourceId || attempt.partnerId !== ctx.aevoraCompanions.selected()) return 'mismatch'
  const targetId = SessionId(destination.sessionId)
  const receipt: Receipt = {
    messageId: share.id, readSeq: share.readSeq, topic: attempt.topic, timingRevision: attempt.timingRevision,
    requested: attempt.requested, targetSessionId: targetId,
  }
  for (const id of new Set([sourceId, targetId])) {
    const live = ctx.sessions.get(id)
    if (live && !await ctx.sessions.flush(live)) return 'unconfirmed'
  }
  if (!current()) return 'unavailable'
  const source = await ctx.aevoraCompanions.readSelectedChat()
  if (source.sessionId !== sourceId) return 'unavailable'
  const origin = source.events.find(event => event.seq === share.readSeq)
  const record = origin && pluginRecordOf(origin)
  const reading = record?.type === ACTIVITY_READING && activityReading.safeParse(record.data).data
  if (!reading) return 'incomplete'
  if (reading.activityId !== attempt.activityId) return 'mismatch'
  if (attempt.timingRevision && !source.events.some(event => {
    const entry = pluginRecordOf(event)
    if (entry?.type !== READING_SHARE_TIMING) return false
    const timing = readingShareTiming.safeParse(entry.data).data
    return timing?.topic === attempt.topic && timing.revision === attempt.timingRevision
  })) return 'incomplete'

  const state = receiptState(source.events, receipt)
  if (state === 'mismatch') return state
  if (!await ctx.sessionPersistence.stat(targetId)) return 'unavailable'
  {
    await using reader = await ctx.sessionPersistence.open(targetId, 'read')
    if (reader.header.id !== targetId || reader.header.origin === 'subagent') return 'mismatch'
    const { events } = await reader.read(reader.inheritedEventCount)
    const issue = deliveryProblem(events, receipt, attempt.partnerId, reading)
    if (issue) return issue === 'missing' && state === 'verified' ? 'mismatch' : issue
  }
  if (!current()) return 'unavailable'
  if (state === 'verified') return state
  const resolved = await ctx.sessionController.resolveAgent(sourceId)
  if ('error' in resolved) return 'unavailable'
  const session = resolved.agent.session
  if (!current() || ctx.sessions.get(sourceId) !== session
    || ctx.aevoraCompanions.cardForChat(session)?.partnerId !== attempt.partnerId) return 'unavailable'
  const live = receiptState(session.snapshotEvents().filter(e => session.isOwnSeq(e.seq)), receipt)
  if (live === 'mismatch') return live
  if (live === 'absent') appendPluginRecord(session, READING_SHARE, receipt)
  if (!await ctx.sessions.flush(session)) return 'unconfirmed'
  const saved = await ctx.aevoraCompanions.readSelectedChat()
  if (saved.sessionId !== sourceId || !current()) return 'unavailable'
  const checked = receiptState(saved.events, receipt)
  return checked === 'absent' ? 'unconfirmed' : checked
}
