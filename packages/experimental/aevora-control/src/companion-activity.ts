/** Read-only companion history from the current Profile, its verified chat and live preference permissions. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { CompanionActivitySnapshot } from './companion-activity-types.ts'
import { listDiaryEntries } from './diary-context.ts'
import { savedReadings } from './diary-day.ts'
import { personalSources } from './personal-sources.ts'

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * An original diary entry is now durable.
     * @param sessionId - Owner chat of the saved entry.
     * @mode emit
     */
    'aevora/diary-saved'(sessionId: SessionId): void
  }
}

type Access = { diary: boolean; reading: boolean }

async function readActivity(ctx: Context, access: () => Access) {
  const companions = ctx.get('aevoraCompanions')
  if (!companions) throw Error('Companion identity is unavailable')
  const { sessionId, events } = await companions.readSelectedChat()
  const binding = companions.selectedChatBinding()
  if (sessionId !== binding.sessionId) return
  const archived = ctx.get('workspaceRegistry')?.archivedSessionIds.includes(sessionId)
  const snapshot: CompanionActivitySnapshot = { ...binding, sessionId: !archived && events.length ? sessionId : null, items: [] }
  const permitted = personalSources(sessionId, archived ? [] : events)
  const allowed = access()
  const visible = events.filter(event => permitted(event.seq))
  const readings = savedReadings(allowed.reading ? visible : [])
  const review = allowed.reading ? ctx.get('aevoraReadingActivities')?.pendingReview() : undefined
  for (const [seq, reading] of readings) {
    snapshot.items.push({ kind: 'reading', seq, at: reading.readAt, url: reading.url,
      excerpt: reading.body.slice(0, 512), review: review === seq })
  }
  if (allowed.diary) {
    for (const entry of listDiaryEntries(visible)) {
      const { id, author, writtenAt, paragraphs, readSeq, readAt, url } = entry
      const sources = entry.sources ?? [{ kind: 'reading' as const, seq: readSeq, at: readAt, ...(url && { url }) }]
      if (sources.some(source => source.kind === 'reading' && (!source.url || readings.get(source.seq)?.url !== source.url))) continue
      snapshot.items.push({ kind: 'diary', id, at: writtenAt, author, paragraphs, sources })
    }
  }

  let expires: number | undefined
  const memory = ctx.get('memory')
  if (memory) {
    const shared = new Map(companions.preferencesForSelectedOwner().map(item => [item.memoryId, item.revision]))
    for (const item of memory.list({ kind: 'preference', scopeKind: 'user', at: Date.now() })) {
      if (shared.get(item.memoryId) !== item.revision || item.deletionState !== 'active') continue
      if (item.sourceEvidence.some(source => source.sessionId === sessionId
        && (!snapshot.sessionId || (source.eventSeq !== undefined && !permitted(source.eventSeq))))) continue
      snapshot.items.push({ kind: 'preference', at: new Date(item.updatedAt).toISOString(), id: item.memoryId,
        revision: item.revision, content: item.content, ...(item.applicability && { applicability: item.applicability }) })
      if (item.validUntil !== undefined) expires = Math.min(expires ?? Infinity, item.validUntil)
    }
  }
  snapshot.items.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
  return { snapshot, expires }
}

/** Invalidates mounted views after durable changes without keeping a copy of the history. */
export class CompanionActivity {
  private readonly lifetime = new AbortController()
  private readonly listeners = new Set<(clear: boolean) => void>()

  /**
   * @param ctx - Profile owning the current chat.
   * @param access - Live diary and reading switches.
   */
  constructor(private readonly ctx: Context, private readonly access: () => Access) {
    const notify = (clear: boolean) => { for (const listener of this.listeners) listener(clear) }
    const saved = (id: SessionId) => {
      if (this.listeners.size && ctx.get('aevoraCompanions')?.selectedChatBinding().sessionId === id) notify(false)
    }
    ctx.effect(() => () => this.lifetime.abort(), 'aevora-control: companion activity')
    ctx.on('domain/changed', change => {
      if (change.domain.startsWith('aevora_companions_') || change.domain === 'workspace'
        || change.domain === 'session_deletion') notify(true)
      else if (change.domain.startsWith('aevora_reading_activities_')) notify(false)
    }, { global: true })
    ctx.on('loader/volatile-update', () => notify(true))
    ctx.on('aevora/diary-saved', saved, { global: true })
    ctx.on('aevora/activity-reading-saved', session => saved(session.id), { global: true })
    ctx.on('agent/status', ({ agent, status }) => { if (status === 'idle') saved(agent.session.id) }, { global: true })
    ctx.inject(['aevoraCompanions'], scope => {
      notify(true)
      scope.effect(() => () => notify(true))
    })
    ctx.inject(['memory'], scope => {
      notify(true)
      scope.effect(() => scope.memory.subscribe(() => notify(true)))
      scope.effect(() => () => notify(true))
    })
  }

  /**
   * @param signal - Lifetime of one mounted activity tab.
   * @returns Null withdraws the previous view before a new permission check or partner read.
   */
  async *follow(signal: AbortSignal): AsyncIterable<CompanionActivitySnapshot | null> {
    const lifetime = AbortSignal.any([signal, this.lifetime.signal])
    let wake = Promise.withResolvers<void>()
    let dirty = true
    let clear = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const changed = (withdraw: boolean) => {
      clear ||= withdraw
      dirty = true
      wake.resolve()
    }
    const stop = () => wake.resolve()
    this.listeners.add(changed)
    lifetime.addEventListener('abort', stop, { once: true })
    try {
      while (!lifetime.aborted) {
        if (!dirty) await wake.promise
        if (lifetime.aborted) break
        if (clear) { clear = false; yield null }
        if (lifetime.aborted) break
        wake = Promise.withResolvers<void>()
        dirty = false
        const result = await readActivity(this.ctx, this.access)
        if (dirty || lifetime.aborted) continue
        if (!result) { changed(true); continue }
        clearTimeout(timer)
        if (result.expires !== undefined) {
          const delay = Math.min(2_147_483_647, result.expires - Date.now() + 1)
          timer = setTimeout(() => changed(true), delay)
        }
        yield result.snapshot
      }
    } finally {
      clearTimeout(timer)
      lifetime.removeEventListener('abort', stop)
      this.listeners.delete(changed)
    }
  }
}
