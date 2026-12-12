/** Explicit, owner-only reports over live and stored Session projections. */
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { appendPluginRecord, SessionId, SessionLogOffset, type SessionHeader } from '@deepseek-ai/dsh-session'
import { z } from 'zod'
import { usageProjection, voiceReceipt } from './usage-projection.ts'
import type { UsageAttempt, UsageGroup, UsageReport, VoiceReceipt } from './usage-types.ts'

/** Only uniform prices explicitly supplied by the Profile owner are eligible. */
export const usagePrices = Schema.array(Schema.object({
  provider: Schema.string().required(), model: Schema.string().default(''),
  kind: Schema.union(['model', 'vision', 'search', 'asr', 'tts'] as const).required(),
  unit: Schema.union(['tokens', 'credits', 'audioSeconds', 'characters'] as const).required(),
  rate: Schema.number().min(0).required(), currency: Schema.string().required(),
  source: Schema.string().required(), since: Schema.string().required(),
})).default([])

type Rate = Pick<ReturnType<typeof usagePrices>[number], 'provider' | 'model' | 'kind' | 'unit' | 'source' | 'rate' | 'currency'> & { since: number }
function price(row: UsageAttempt, catalog: Rate[]): UsageAttempt {
  if (row.purpose === 'main' && row.seq === row.resultSeq) return row
  const rate = catalog.find(p => p.kind === row.kind && p.provider === row.provider && p.model === (row.model ?? '') && p.since <= row.at)
  if (!rate) return row
  const units = row[rate.unit]
  if (units === null || !Number.isFinite(units * rate.rate)) return row
  return { ...row, fee: { amount: units * rate.rate, currency: rate.currency, source: rate.source,
    since: rate.since, unit: rate.unit, rate: rate.rate } }
}

const totals = z.object({ uncachedInputTokens: z.int().nonnegative(), outputTokens: z.int().nonnegative(),
  cacheReadTokens: z.int().nonnegative(), cacheWriteTokens: z.int().nonnegative() })
function meter(values: object, inherited: number) {
  if (inherited) return null
  const data = totals.safeParse(Reflect.get(values, 'tokenUsage')).data
  if (!data) return null
  const sum = Object.values(data).reduce((a, b) => a + b, 0)
  return Number.isSafeInteger(sum) ? sum : null
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Available only after receipt projection registration. */
    aevoraUsage: {
      read(id: SessionId | null, signal: AbortSignal): Promise<UsageReport | null>
      voice(id: SessionId, receipt: VoiceReceipt): boolean
    }
  }
}

function validatePrices(prices: ReturnType<typeof usagePrices>) {
  const seen = new Set<string>()
  return prices.map(p => {
    const since = Date.parse(p.since)
    const key = JSON.stringify([p.kind, p.provider, p.model, since])
    const unit = p.kind === 'search' ? 'credits' : p.kind === 'asr' ? 'audioSeconds' : p.kind === 'tts' ? 'characters' : 'tokens'
    if (!p.source.trim() || !p.provider.trim() || !/^[A-Z]{3}$/u.test(p.currency)
      || !(z.iso.date().safeParse(p.since).success || z.iso.datetime({ offset: true }).safeParse(p.since).success)
      || !Number.isFinite(p.rate) || unit !== p.unit || seen.has(key) || (unit === 'tokens' && !p.model.trim())) {
      throw Error('Aevora usage prices require a distinct effective date, provider, source, currency and matching unit.')
    }
    seen.add(key)
    return { ...p, since }
  }).sort((a, b) => b.since - a.since)
}

/**
 * @param ctx - Profile services owning Session storage and projection lifetime.
 * @param prices - Documented unit rates. An empty list keeps every fee unknown.
 */
export async function installUsage(ctx: Context, prices: ReturnType<typeof usagePrices>) {
  const catalog = validatePrices(prices)
  const handle = await ctx.sessionProjections.register(usageProjection)
  const registry = ctx.workspaceRegistry
  const selected = () => ctx.get('aevoraCompanions')?.selectedChatBinding().sessionId ?? null
  function chats() {
    const blocked = new Set(registry.archivedSessionIds)
    const ids = new Set(registry.list().flatMap(w => w.sessionIds.filter(id =>
      !id.startsWith('session-aevora-companion-') && !blocked.has(id) && ctx.sessions.get(id)?.header.origin !== 'subagent')))
    const companion = selected()
    if (companion && !blocked.has(companion)) ids.add(companion)
    return { ids, companion: companion && ids.has(companion) ? companion : null }
  }
  ctx.on('web/search-attempt', ({ sessionId, ...receipt }) => {
    const session = ctx.sessions.get(sessionId)
    if (!session) return
    try { appendPluginRecord(session, 'plugin:aevora-control/search-usage', receipt) }
    catch (error) { ctx.logger.warn('Search usage could not be retained (%s)', error instanceof Error ? error.name : 'unknown') }
  }, { global: true })

  async function projected(id: SessionId, signal: AbortSignal, accepts: (header: SessionHeader) => boolean) {
    const live = ctx.sessions.get(id)
    if (live) {
      if (!accepts(live.header)) return
      const state = handle.stateOf(live)
      const keys = [...ctx.sessionProjections.summaryKeys()].filter(key => String(key) === 'tokenUsage')
      const nativeTokens = meter(ctx.sessionProjections.snapshot(live, keys).values, state.inherited)
      return { state, nativeTokens }
    }
    await using stored = await ctx.sessionPersistence.open(id, 'read', { signal })
    if (stored.header.id !== id || !accepts(stored.header)) return
    const start = SessionLogOffset(0)
    const { events } = await stored.read(start, undefined, { signal })
    signal.throwIfAborted()
    const { checkpoint, snapshot } = ctx.sessionProjections.restore({}, events, start, stored.header, stored.inheritedEventCount)
    const state = usageProjection.stateSchema.parse(checkpoint[usageProjection.key]?.val)
    return { state, nativeTokens: meter(snapshot.values, state.inherited) }
  }

  async function read(requested: SessionId | null, signal: AbortSignal): Promise<UsageReport | null> {
    const { ids, companion } = chats()
    const id = requested ?? companion ?? ids.values().next().value
    const groups: UsageGroup[] = []
    const seen = new Set<SessionId>()
    if (id && !ids.has(id)) return null
    async function visit(key: SessionId, parent: SessionId | null, label: string | null, created?: number, external = false) {
      signal.throwIfAborted()
      if (seen.has(key)) return
      seen.add(key)
      const group: UsageGroup = { id: key, parent, label, attempts: [], localSteps: 0, unverifiedSearches: 0,
        nativeTokens: null, incomplete: true, status: external ? 'external' : 'unavailable' }
      groups.push(group)
      if (external || registry.archivedSessionIds.includes(key)) return
      const value = await projected(key, signal, h => parent === null ? h.origin !== 'subagent'
        : h.origin === 'subagent' && h.parentSession === parent && h.createdAt === created).catch(error => {
        signal.throwIfAborted()
        ctx.logger.warn('Could not read a usage projection (%s)', error instanceof Error ? error.name : 'unknown')
      })
      if (!value || (value.state.companion && key !== companion)) return
      const { state, nativeTokens } = value
      group.attempts = state.rows.map(row => price(row, catalog))
      group.status = 'available'
      group.incomplete = state.incomplete
      group.nativeTokens = nativeTokens
      group.localSteps = state.localSteps
      group.unverifiedSearches = state.unverifiedSearches
      for (const child of state.children) {
        await visit(child.childId, key, child.label, child.childCreatedAt, child.mode === 'external')
      }
    }
    if (id) await visit(id, null, null)
    signal.throwIfAborted()
    const latest = chats()
    if (latest.companion !== companion || id && !latest.ids.has(id) || groups.some(g =>
      g.status === 'available' && registry.archivedSessionIds.includes(g.id))) return null
    return { chats: [...latest.ids], companion, groups }
  }
  ctx.provide('aevoraUsage', {
    read,
    voice(id, receipt) {
      const data = voiceReceipt.safeParse(receipt).data
      const session = ctx.sessions.get(id)
      if (!data || !session || !chats().ids.has(id) || session.header.origin === 'subagent') return false
      if (handle.stateOf(session).rows.some(r => r.kind === data.kind && r.purpose === 'voice' && r.operation === data.operation)) return true
      appendPluginRecord(session, 'plugin:aevora-control/voice-usage', data)
      return true
    },
  })
}
