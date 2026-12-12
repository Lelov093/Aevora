/** Reconcile automatic recall with current Memory records and the owner's diary choices. */
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { conversationPreferences, type MemoryItem, type MemoryProvider, type MemoryScope } from '@deepseek-ai/dsh-experimental-memory'
import { appendPluginRecord, type Session, type SessionEvent, type SessionSeq } from '@deepseek-ai/dsh-session'
import { memorySourceId, memoryUnavailable } from './activation.ts'
import { renderRecallText } from './context-attachment.ts'
import { recallKey } from './episode-context.ts'
import { hasRecallLayout, recallEvidence, type SavedRecallLocation } from './recall-layout.ts'
import { CognitiveSourceId, type ContextFragment, type ContextManifest } from './types.ts'

/** Live eligibility for the step or attempt about to use the Session surface. */
export interface RecallPolicy {
  readonly scope: MemoryScope
  readonly time: number
  readonly minimum?: number
  readonly excluded?: ReadonlySet<string>
}

function activeMemory(items: readonly MemoryItem[], policy: RecallPolicy) {
  const active = new Map<string, MemoryItem>()
  const { blocked } = conversationPreferences(items, policy.time)
  for (const item of items) {
    if (blocked.has(item.memoryId) || memoryUnavailable(item, policy.scope, policy.time, policy.minimum)) continue
    active.set(memorySourceId(item.memoryId), item)
  }
  return active
}

function withdrawnEvidence(
  events: readonly SessionEvent[], memory: ReadonlyMap<string, MemoryItem>,
  evidence: ReturnType<typeof recallEvidence>, current?: ContextManifest,
) {
  const replies = new Set<SessionSeq>()
  const dependent = new Set<string>()
  function visit(fragments: readonly ContextFragment[], reply?: SessionSeq) {
    for (const fragment of fragments) {
      const cited = fragment.sourceEventSeqs?.some(seq => replies.has(seq))
      if (cited && fragment.sourceRefs.some(ref => !ref.startsWith('memory:'))) dependent.add(fragment.fragmentId)
      if (reply === undefined || fragment.submitted !== 'yes') continue
      if (dependent.has(fragment.fragmentId) || fragment.sourceRefs.some(ref => ref.startsWith('memory:')
        ? memory.get(ref)?.revision !== fragment.sourceRevision
        : ref.startsWith('diary:') && evidence.enabledPage(ref)?.revision !== fragment.sourceRevision)) {
        replies.add(reply)
      }
    }
  }
  for (const event of events) {
    if (event.type === 'cognition/trace-end' && event.data.manifest) {
      visit(event.data.manifest.fragments, event.data.assistantEventSeq)
    }
  }
  if (current) visit(current.fragments)
  return { replies, dependent }
}

/**
 * @param sessionId - Session that owns the offered excerpts.
 * @param events - Complete history, including traces no longer on the current surface.
 * @param items - Memory records allowed by their source owners before ranking.
 * @param policy - Current scope and accessibility requirements.
 * @returns Replies that may no longer supply automatic excerpts.
 */
export function repliesUsingWithdrawnRecall(
  sessionId: Session['id'], events: readonly SessionEvent[], items: readonly MemoryItem[], policy: RecallPolicy,
) {
  return withdrawnEvidence(events, activeMemory(items, policy), recallEvidence(sessionId, events, true)).replies
}

function memoryHeading(text: string) {
  const lineEnd = text.indexOf('\n')
  if (lineEnd < 0) return
  const match = /^(?:主题摘要 · (.+) · )?Memory (\d+):$/u.exec(text.slice(0, lineEnd))
  if (match) return { topic: match[1], number: match[2]!, body: text.slice(lineEnd + 1) }
}

function retainedFragments(
  body: string,
  ranges: readonly SavedRecallLocation[],
  excluded: ReadonlySet<number>,
  memory: ReadonlyMap<string, MemoryItem>,
) {
  const rows = ranges.map(({ start, end, ...source }) => {
    const text = body.slice(start, end)
    const heading = source.sourceId.startsWith('memory:') ? memoryHeading(text) : undefined
    const alias = heading && /^同 Memory (\d+)\nSource revision: \d+$/u.exec(heading.body)?.[1]
    return { source, text, heading, alias }
  })
  const removed = rows.filter((_, index) => excluded.has(index))
  const kept = rows.filter((_, index) => !excluded.has(index))
  const retiredTopics = new Set(removed.flatMap(row => row.heading?.topic ?? []))
  const intactBodies = new Set(kept.flatMap(row => row.heading && !row.alias ? [row.heading.number] : []))
  return kept.flatMap(({ source, text, heading, alias }) => {
    if (!heading) return [{ ...source, text }]
    const { topic, number } = heading
    let fragmentBody = heading.body
    if (alias && !intactBodies.has(alias)) {
      const item = memory.get(source.sourceId)
      if (item?.revision !== source.revision) return []
      const applicability = item.applicability === undefined ? '' : `\nApplicability: ${item.applicability}`
      fragmentBody = `${item.content}${applicability}\nSource revision: ${item.revision}`
    }
    const label = topic !== undefined && !retiredTopics.has(topic) ? `主题摘要 · ${topic} · ` : ''
    return [{ ...source, text: `${label}Memory ${number}:\n${fragmentBody}` }]
  })
}

/**
 * Keep the latest eligible automatic fragment per source on the active surface.
 * @param session - The Session whose model history is about to be used.
 * @param provider - Owner of the complete Memory snapshot. Read failures must stop dispatch.
 * @param policy - Eligibility at the instant of this check.
 * @param current - A just-prepared Manifest whose trace has not settled yet.
 */
export function reconcileRecallHistory(
  session: Session, provider: MemoryProvider, policy: RecallPolicy, current?: ContextManifest,
): void {
  const recalls = session.surface.nodes.flatMap(seq => {
    const event = session.eventAt(seq)
    if (event?.type !== 'user/message' || event.data.source.kind !== 'conscious-ocean-context' || !event.data.source.sourceRefs.length) return []
    return [{ seq, source: event.data.source, content: event.data.content }]
  })
  if (!recalls.length) return
  const memory = activeMemory(provider.getSnapshot(), policy)
  const hasEpisodes = recalls.some(({ source }) => source.sourceRefs.some(ref => !ref.startsWith('memory:')))
  const events = session.snapshotEvents()
  // Memory spans always follow their own messages. Diary permissions and reply dependencies can predate them.
  const first = hasEpisodes ? 0 : recalls.reduce((start, recall) => Math.min(start, recall.seq + 1), events.length)
  const evidence = recallEvidence(session.id, first ? events.slice(first) : events, true)
  const dependencies = hasEpisodes ? withdrawnEvidence(events, memory, evidence, current) : undefined
  // A newly admitted message follows its history. Never reserve a source for a stale or unverifiable copy.
  const seen = new Set<string>()
  const replacements = recalls.reverse().flatMap(({ seq, source, content }) => {
    const ranges = evidence.layouts.get(seq)
    const body = content.length === 1 && content[0]?.type === 'text' ? content[0].text : ''
    const located = hasRecallLayout(source, body, ranges)
    const excluded = new Set<number>()
    if (located) {
      ranges.forEach((range, index) => {
        const ref = range.sourceId
        const key = recallKey(ref, range.diary)
        const stale = ref.startsWith('memory:')
          ? memory.get(ref)?.revision !== range.revision
          : dependencies?.dependent.has(range.fragmentId)
            || (ref.startsWith('diary:') && evidence.paragraph(range, seq)?.revision !== range.revision)
        if (stale || policy.excluded?.has(key) || seen.has(key)) excluded.add(index)
        else seen.add(key)
      })
      if (!excluded.size) return []
    }
    const removed = source.sourceRefs.filter((ref, index) => located ? excluded.has(index)
      : ref.startsWith('memory:') ? !memory.has(ref) : !evidence.enabledPage(ref))
    const forgottenSources = removed.length ? removed : [...source.sourceRefs]
    const retained = located ? retainedFragments(body, ranges, excluded, memory) : []
    return [{ seq, source, forgottenSources, retained }]
  })
  for (const { seq, source, forgottenSources, retained } of replacements.reverse()) {
    const placement = { surfaceOp: { op: 'replace' as const, startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] }
    let replacementSeq: SessionSeq
    if (retained.length) {
      const { text, locations } = renderRecallText(retained, retained.some(fragment => !fragment.sourceId.startsWith('memory:')))
      const message = createUserMessage({
        content: [{ type: 'text', text }],
        source: { ...source, fragmentIds: retained.map(fragment => fragment.fragmentId),
          sourceRefs: retained.map(fragment => CognitiveSourceId(fragment.sourceId)) },
      })
      replacementSeq = session.append('user/message', message, placement).seq
      appendPluginRecord(session, 'plugin:conscious-ocean/recall-sources', { eventSeq: replacementSeq, locations })
    } else {
      replacementSeq = session.append('user/message', createUserMessage({
        source: { ...source, fragmentIds: [], sourceRefs: [] }, content: [],
      }), placement).seq
    }
    if (session.surface.nodes.includes(seq) || !session.surface.nodes.includes(replacementSeq)) {
      throw new Error('Automatic recall replacement did not reach the request surface')
    }
    appendPluginRecord(session, 'plugin:conscious-ocean/history-exclusion', {
      originalSeq: seq, replacementSeq, forgottenSources, wholeMessage: !retained.length,
    })
  }
}
