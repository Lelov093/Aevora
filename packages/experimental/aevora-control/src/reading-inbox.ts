/** Read-only join of original reading receipts and their persisted destination messages. */
import type { Context } from '@deepseek-ai/cordis'
import { pluginRecordOf, type SessionEvent, type SessionId } from '@deepseek-ai/dsh-session'
import { domainTable, type KvTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { COMPANION_MESSAGE_RECORD, companionMessageSchema } from './companion-message.ts'
import { ACTIVITY_READING, activityReading } from './reading-activity-diary.ts'
import type { DiscoveryAddress, InboxDiscovery, ReadingInboxSnapshot } from './reading-activity-types.ts'
import { READING_SHARE, readingShare } from './reading-share.ts'

const flags = z.strictObject({ openedAt: z.iso.datetime().nullable(), later: z.boolean() })
type Flags = z.infer<typeof flags>
type Receipt = z.infer<typeof readingShare>

/** Only the address and display choices persist outside the original conversations. */
export const inboxFlags = domainTable<string, Flags>(flags)

/** @param address - Verified identity and original delivery. @returns Unambiguous Profile-local key. */
export function discoveryKey({ partnerId, sessionId, messageId }: DiscoveryAddress): string {
  return JSON.stringify([partnerId, sessionId, messageId])
}

type Status = Pick<ReadingInboxSnapshot, 'waiting' | 'stopped' | 'review' | 'researchReview' | 'researchWaiting'> & { excluded: Set<string> }

async function destination(ctx: Context, id: SessionId): Promise<readonly SessionEvent[]> {
  try {
    if (!await ctx.sessionPersistence.stat(id)) return []
    await using file = await ctx.sessionPersistence.open(id, 'read')
    if (file.header.id !== id || file.header.origin === 'subagent') return []
    return (await file.read(file.inheritedEventCount)).events
  } catch (error) {
    ctx.logger.warn('Could not load a saved reading destination', error)
    return []
  }
}

/**
 * Open each required chat at most once. A missing or inconsistent destination contributes only to the unavailable count.
 * @param ctx - Owner's Profile.
 * @param table - Interface preferences for verified deliveries.
 * @param status - Pending and ended attempts kept out of the delivered list.
 * @param accessible - Current membership and archive check.
 * @param only - Narrow a navigation or preference check to one original address.
 * @returns Matched deliveries for the still selected companion, or null after a switch.
 */
export async function readInbox(ctx: Context, table: KvTable<string, Flags>, status: Status,
  accessible: (id: SessionId) => boolean, only?: DiscoveryAddress): Promise<ReadingInboxSnapshot | null> {
  const { partnerId, partnerName, sessionId } = ctx.aevoraCompanions.selectedChatBinding()
  if (only && only.partnerId !== partnerId) return null
  const source = await ctx.aevoraCompanions.readSelectedChat()
  if (source.sessionId !== sessionId) return null
  const { waiting, stopped, review, excluded } = status
  const result: ReadingInboxSnapshot = { partnerId, partnerName, items: [], waiting, stopped, review, unavailable: 0,
    ...(status.researchReview && { researchReview: true }), ...(status.researchWaiting && { researchWaiting: status.researchWaiting }) }
  const readings = new Map<number, z.infer<typeof activityReading>>()
  const targets = new Map<SessionId, Map<string, Receipt | null>>()
  for (const event of source.events) {
    const record = pluginRecordOf(event)
    if (record?.type === ACTIVITY_READING) {
      const saved = activityReading.safeParse(record.data).data
      if (saved) readings.set(event.seq, saved)
    }
    if (record?.type !== READING_SHARE) continue
    const share = readingShare.safeParse(record.data).data
    if (!share || excluded.has(share.messageId)) continue
    const id = share.targetSessionId ?? sessionId
    if (only && (only.sessionId !== id || only.messageId !== share.messageId)) continue
    const receipts = targets.get(id) ?? new Map<string, Receipt | null>()
    const previous = receipts.get(share.messageId)
    const conflicts = previous !== undefined && (previous?.readSeq !== share.readSeq || previous.topic !== share.topic)
    receipts.set(share.messageId, conflicts || share.readSeq >= event.seq ? null : share)
    targets.set(id, receipts)
  }
  for (const [id, receipts] of targets) {
    if (ctx.aevoraCompanions.selected() !== partnerId) return null
    const messages = new Map<string, InboxDiscovery | null>()
    if (accessible(id)) {
      const events = id === sessionId ? source.events : await destination(ctx, id)
      for (const event of events) {
        const record = pluginRecordOf(event)
        if (record?.type !== COMPANION_MESSAGE_RECORD) continue
        const message = companionMessageSchema.safeParse(record.data).data
        if (!message) continue
        const share = receipts.get(message.id)
        if (!share) continue
        const reading = readings.get(share.readSeq)
        const evidence = message.reading
        const valid = reading && message.sessionId === id && (evidence
          ? evidence.partnerId === partnerId && evidence.topic === share.topic && evidence.source === reading.source
            && evidence.excerpt === reading.excerpt && evidence.readAt === reading.readAt
          : share.targetSessionId === undefined && event.seq > share.readSeq)
        if (!valid || !reading) { messages.set(message.id, null); continue }
        if (messages.has(message.id)) continue
        const address = { partnerId, sessionId: id, messageId: message.id }
        const saved = table.get(discoveryKey(address))
        messages.set(message.id, { ...address, seq: event.seq, topic: share.topic, source: reading.source,
          excerpt: reading.excerpt, readAt: reading.readAt, openedAt: saved?.openedAt ?? null, later: saved?.later ?? false })
      }
    }
    result.unavailable += receipts.size
    if (messages.size && accessible(id)) {
      for (const item of messages.values()) if (item) { result.items.push(item); result.unavailable-- }
    }
  }
  if (ctx.aevoraCompanions.selected() !== partnerId) return null
  result.items.sort((a, b) => Number(b.later) - Number(a.later) || Date.parse(b.readAt) - Date.parse(a.readAt))
  return result
}
