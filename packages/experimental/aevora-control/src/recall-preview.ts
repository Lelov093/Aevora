/** Owner-only, content-free lookup for the impact of withdrawing a visible Memory revision. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import { MemoryId, memoryValidityAt, personalMaterialFilter } from '@deepseek-ai/dsh-experimental-memory'
import type { CognitiveSourceId, RecallImpact } from '@deepseek-ai/dsh-experimental-conscious-ocean/types'
import { personalSources } from './personal-sources.ts'

/**
 * @param ctx - Profile that owns the real Memory and workspace registry.
 * @param current - Selected chat, reviewed locally at the current replay step.
 * @param source - Memory selected in the inspector.
 * @param revision - Expected current revision.
 * @param signal - Dismissal or loss of the preview.
 * @returns Topic names and counts for other non-archived owner chats. No agent is activated.
 */
export async function previewRecall(ctx: Context, current: SessionId, source: CognitiveSourceId,
  revision: number, signal: AbortSignal): Promise<RecallImpact | null> {
  const registry = ctx.get('workspaceRegistry'), persistence = ctx.get('sessionPersistence')
  const sessions = ctx.get('sessions'), companions = ctx.get('aevoraCompanions')
  const memory = ctx.get('memory'), inspect = ctx.get('consciousOceanFootprint')
  if (!registry || !persistence || !sessions || !memory || !inspect || !/^memory:[A-Za-z0-9_-]+$/u.test(source)) return null
  const id = MemoryId(source.slice('memory:'.length))
  const item = memory.get(id)
  if (!item || item.revision !== revision || item.deletionState !== 'active' || item.admissionState !== 'accepted'
    || item.recallState !== 'enabled' || memoryValidityAt(item, Date.now()) !== 'current') return null
  const selected = companions?.selectedChatBinding().sessionId
  const eligible = () => {
    const archived = new Set(registry.archivedSessionIds)
    const available = new Set(registry.list().flatMap(workspace => item.scope.kind === 'workspace' && item.scope.id !== workspace.id
      ? [] : workspace.sessionIds.filter(key => !archived.has(key))))
    if (item.scope.kind === 'user' && selected && !archived.has(selected)) available.add(selected)
    return available
  }
  const chats = eligible()
  if (!chats.has(current) || !(await personalMaterialFilter(ctx, [item]))(item)) return null
  const result: RecallImpact = { topics: [], chats: [], incomplete: false }
  const topics = new Set<string>()
  await ctx.parallel('conscious-ocean/memory-topics', [item], (record, title) => {
    if (record.memoryId === id && record.revision === revision) topics.add(title)
  }, signal)
  result.topics = [...topics]
  for (const sessionId of chats) {
    if (sessionId === current) continue
    signal.throwIfAborted()
    try {
      let events: readonly SessionEvent[]
      if (companions && sessionId === selected) {
        const chat = await companions.readSelectedChat()
        if (chat.sessionId !== sessionId) return null
        events = chat.events
      } else {
        const live = sessions.get(sessionId)
        if (live) {
          if (live.header.origin === 'subagent') continue
          events = live.snapshotEvents().filter(event => live.isOwnSeq(event.seq))
        } else {
          await using handle = await persistence.open(sessionId, 'read', { signal })
          if (handle.header.id !== sessionId || handle.header.origin === 'subagent') continue
          events = (await handle.read(handle.inheritedEventCount, undefined, { signal })).events
        }
        if (events.some(event => String(event.type) === 'plugin:aevora-identity/companion-chat')) continue
      }
      if (!events.some(e => e.type === 'cognition/trace-end' && e.data.manifest?.fragments.some(f => f.sourceRefs.includes(source))
        || e.type === 'user/message' && e.data.source.kind === 'conscious-ocean-context' && e.data.source.sourceRefs.includes(source))) continue
      const permitted = personalSources(sessionId, events)
      const stats = inspect(sessionId, events, source, revision, seq => sessionId === selected && !!ctx.get('aevoraDiaryRecall') && permitted(seq))
      if (stats.current || stats.earlier) result.chats.push({ sessionId, ...stats })
    } catch (error) {
      signal.throwIfAborted()
      ctx.logger.warn('Could not verify a conversation for the recall preview', error)
      result.incomplete = true
    }
  }
  signal.throwIfAborted()
  const latest = eligible()
  if (!latest.has(current) || selected !== ctx.get('aevoraCompanions')?.selectedChatBinding().sessionId
    || memory.get(id)?.revision !== revision || memoryValidityAt(item, Date.now()) !== 'current'
    || !(await personalMaterialFilter(ctx, [item]))(item)) return null
  result.chats = result.chats.filter(chat => latest.has(chat.sessionId))
  return result
}
