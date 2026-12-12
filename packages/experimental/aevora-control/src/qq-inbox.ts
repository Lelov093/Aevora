/** Durable QQ intake. Checking a receipt never opens an agent or dispatches a reply. */
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { pluginRecordOf, SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { QQ_AUDIENCE_MESSAGE, qqAudienceAddress, qqAudienceMessageOf, type QqAudience } from './qq-audience.ts'
import type { QqIncoming } from './qq-connection.ts'
import { qqOwnerFaceText } from './qq-inbound-media.ts'
import { QQ_OWNER_MESSAGE, qqOwnerMessage, type QqOwnerMessage } from './qq-owner-record.ts'
import type { QqRule } from './qq-social-types.ts'

const identity = z.object({ audience: qqAudienceAddress, messageId: z.string().min(1) })
const reserved = identity.extend({
  stage: z.literal('reserved'), fromSeq: z.int().nonnegative(), content: z.string().min(1), media: z.string(),
  problem: z.enum(['unconfirmed', 'missing', 'unavailable', 'partial', 'mismatch']),
})
const received = identity.extend({
  stage: z.literal('received'), receivedSeq: z.int().nonnegative(), ownerSeq: z.int().nonnegative().optional(),
})

/** The other string entries in this table are outgoing reservations and must remain untouched. */
export const qqSeen = z.union([z.string(), reserved, received])
/** One Profile deduplication entry, including earlier string-only markers. */
export type QqSeen = z.infer<typeof qqSeen>
type Pending = z.infer<typeof reserved>
type Table = KvTable<string, QqSeen>
type AudienceMessage = NonNullable<ReturnType<typeof qqAudienceMessageOf>>
const legacyPrefix = 'reserved:'

/**
 * @param parts - Ordered components of an existing QQ storage identity.
 * @returns The stable Profile-local key used by QQ rules and message receipts.
 */
export function qqDigest(...parts: string[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

/**
 * @param account - AppID and companion at grant time.
 * @param kind - Private or group conversation.
 * @param peer - Recipient OpenID.
 * @returns The same recipient key for a live grant and a stored message.
 */
export function qqRuleKey(account: Pick<QqAudience, 'appId' | 'partner'>, kind: QqAudience['kind'], peer: string): string {
  return qqDigest(account.appId, account.partner, kind, peer)
}

function contentOf(msg: Pick<AudienceMessage, 'sender' | 'at' | 'text' | 'quote' | 'quoteText' | 'index' | 'addressedElsewhere'>) {
  return qqDigest(msg.sender, String(msg.at), msg.text, msg.index ?? '', msg.quote ?? '',
    JSON.stringify(msg.quoteText ?? null), String(!!msg.addressedElsewhere))
}

/**
 * @param audience - Original grant and Session for this occurrence.
 * @param msg - The authenticated incoming event, without storing its body or attachment readers twice.
 * @param fromSeq - First possible sequence of the new receipt.
 * @returns A reservation that can distinguish a complete redelivery from different content under the same ID.
 */
export function reserveQqInput(audience: QqAudience, msg: QqIncoming, fromSeq: number): Pending {
  return { stage: 'reserved', audience, messageId: msg.id, fromSeq, problem: 'unconfirmed', content: contentOf(msg),
    media: qqDigest(String(msg.addressed), ...(msg.attachments ?? []).map(item =>
      JSON.stringify([item.kind, item.name, item.transcript, item.stickerLabel]))) }
}

/**
 * @param left - Original delivery address.
 * @param right - Address being checked.
 * @returns Whether the same Profile, recipient, grant lifetime, revision and Session are still in use.
 */
export function sameQqAddress(left: QqAudience, right: QqAudience): boolean {
  return left.profile === right.profile && left.partner === right.partner && left.appId === right.appId
    && left.kind === right.kind && left.peer === right.peer && left.sessionId === right.sessionId && left.access === right.access
    && left.accountRevision === right.accountRevision && left.generation === right.generation && left.revision === right.revision
}

interface Evidence {
  input?: { data: AudienceMessage; seq: number }
  owner?: { data: QqOwnerMessage; seq: number }
  reply?: boolean
  conflict?: boolean
}

function indexReceipts(events: readonly SessionEvent[]) {
  const index = new Map<string, Evidence>()
  const entry = (key: string) => {
    let item = index.get(key)
    if (!item) { item = {}; index.set(key, item) }
    return item
  }
  for (const event of events) {
    const record = pluginRecordOf(event)
    if (record?.type === QQ_AUDIENCE_MESSAGE) {
      const data = qqAudienceMessageOf(event)
      if (!data) return
      const key = qqRuleKey(data, data.kind, data.peer)
      if (data.delivery.kind === 'sent') entry(qqDigest(key, data.delivery.replyTo)).reply = true
      if (data.delivery.kind !== 'received') continue
      const item = entry(qqDigest(key, data.delivery.messageId))
      if (item.input) item.conflict = true
      item.input = { data, seq: event.seq }
    } else if (record?.type === QQ_OWNER_MESSAGE) {
      const data = qqOwnerMessage.safeParse(record.data).data
      if (!data) return
      const item = entry(qqDigest(qqRuleKey(data, 'private', data.peer), data.messageId))
      if (data.delivery.kind === 'sent') { item.reply = true; continue }
      if (item.owner) item.conflict = true
      item.owner = { data, seq: event.seq }
    } else if (record?.type === 'plugin:aevora-control/qq-request' || record?.type === 'plugin:aevora-control/qq-outcome') {
      const data = record.data
      if (!data || typeof data !== 'object' || !('key' in data) || typeof data.key !== 'string') return
      entry(data.key).reply = true
    }
  }
  return index
}

async function inspectSession(ctx: Context, target: string) {
  const id = SessionId(target)
  try {
    if (ctx.workspaceRegistry.archivedSessionIds.includes(id)) return
    const live = ctx.sessions.get(id)
    if (live && !await ctx.sessions.flush(live)) return
    if (!await ctx.sessionPersistence.stat(id)) return
    await using reader = await ctx.sessionPersistence.open(id, 'read')
    if (reader.header.id !== id || reader.header.origin === 'subagent') return
    const { events } = await reader.read(reader.inheritedEventCount)
    const length = reader.inheritedEventCount + events.length
    if (live && live.seq > length) return
    const index = indexReceipts(events)
    if (index) return { index, length }
  } catch (error) {
    // A failed read cannot prove that no message was appended. Leave it for the next check.
    return
  }
}

function checkEvidence(profile: string, target: string, pending: Pending | string, item: Evidence, length: number):
  z.infer<typeof received> | Pending['problem'] {
  if (item.conflict) return 'mismatch'
  const { input, owner } = item
  if (typeof pending !== 'string' && pending.fromSeq > length) return 'unavailable'
  if (!input) return owner || item.reply ? 'partial' : 'missing'
  const { data } = input
  if (data.delivery.kind !== 'received' || data.sessionId !== target || data.profile !== profile) return 'mismatch'
  if (typeof pending !== 'string' && (!sameQqAddress(pending.audience, data) || data.delivery.messageId !== pending.messageId
    || input.seq < pending.fromSeq || contentOf(data) !== pending.content)) return 'mismatch'
  if (data.access === 'owner') {
    if (!owner) return 'partial'
    const row = owner.data
    if (data.kind !== 'private' || owner.seq <= input.seq || row.sessionId !== target || row.revision !== data.revision
      || row.index !== data.index || (data.text && qqOwnerFaceText(data.text) !== row.text)) return 'mismatch'
  } else if (owner) return 'mismatch'
  return { stage: 'received', audience: qqAudienceAddress.parse(data), messageId: data.delivery.messageId,
    receivedSeq: input.seq, ...(owner && { ownerSeq: owner.seq }) }
}

/**
 * Check the original Sessions once per target, serially with intake. Old markers can be confirmed but never replayed.
 * @param ctx - Current Profile's session services.
 * @param table - QQ receipt table in the serialized writer.
 * @param only - Single key to recheck when a redelivery arrives. Omit on startup.
 */
export async function reconcileQqInbox(ctx: Context, table: Table, only?: string): Promise<void> {
  const targets = new Map<string, [string, Pending | string][]>()
  const entries = only === undefined ? table.entries() : [[only, table.get(only)] as const]
  for (const [key, row] of entries) {
    if (row === undefined || (typeof row === 'string' && !row.startsWith(legacyPrefix))
      || (typeof row !== 'string' && row.stage === 'received')) continue
    const target = typeof row === 'string' ? row.slice(legacyPrefix.length) : row.audience.sessionId
    const group = targets.get(target) ?? []
    group.push([key, row])
    targets.set(target, group)
  }
  const profile = qqDigest(ctx.profileContext.dir)
  for (const [target, group] of targets) {
    const saved = await inspectSession(ctx, target)
    for (const [key, row] of group) {
      const checked = saved ? checkEvidence(profile, target, row, saved.index.get(key) ?? {}, saved.length) : 'unavailable'
      if (typeof checked !== 'string') await table.put(key, checked)
      else if (typeof row !== 'string' && checked !== row.problem) await table.put(key, { ...row, problem: checked })
    }
  }
}

/**
 * @param table - Profile's combined inbound and outbound deduplication table.
 * @param current - Current selected account's rule addresses by recipient key.
 * @returns Separate receipt counts and outstanding checks for the selected companion.
 */
export function qqInboxSummary(table: Table, current: Map<string, { address: QqAudience; active: boolean }>) {
  const byRule = new Map<string, Pick<QqRule, 'receivedCount' | 'inboxIssues'>>()
  let legacy = 0
  for (const [, row] of table.entries()) {
    if (typeof row === 'string') {
      if (row.startsWith(legacyPrefix)) legacy++
      continue
    }
    const key = qqRuleKey(row.audience, row.audience.kind, row.audience.peer)
    const rule = current.get(key)
    if (!rule) continue
    const info: Pick<QqRule, 'receivedCount' | 'inboxIssues'> = byRule.get(key) ?? {}
    if (row.stage === 'received') info.receivedCount = (info.receivedCount ?? 0) + 1
    else {
      const reason = !rule.active ? 'revoked' : !sameQqAddress(row.audience, rule.address) ? 'changed' : row.problem
      info.inboxIssues ??= []
      info.inboxIssues.push({ messageId: row.messageId, reason })
    }
    byRule.set(key, info)
  }
  return { byRule, legacy }
}
