/** Exclude forgotten Memory and dependent recollections from automatic request context. */
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { MemoryItem, MemoryProvider } from '@deepseek-ai/dsh-experimental-memory'
import { appendPluginRecord, type Session, type SessionEvent, type SessionSeq } from '@deepseek-ai/dsh-session'
import { memorySourceId } from './activation.ts'
import { renderRecallText } from './context-attachment.ts'
import { hasRecallLayout, recallLayouts, type SavedRecallLocation } from './recall-layout.ts'
import { CognitiveSourceId, type ContextFragment, type ContextManifest } from './types.ts'

/**
 * @param items - Current Memory records, including forgotten items.
 * @returns The source IDs of forgotten memories.
 */
export function forgottenMemorySources(items: readonly MemoryItem[]): Set<CognitiveSourceId> {
  return new Set(items.filter(item => item.recallState === 'forgotten').map(item => memorySourceId(item.memoryId)))
}

/**
 * @param events - Session history with completed traces.
 * @param forgotten - Currently forgotten Memory sources.
 * @returns Replies whose submitted recall included one of those memories.
 */
export function repliesUsingForgottenMemory(events: readonly SessionEvent[], forgotten: ReadonlySet<CognitiveSourceId>): Set<SessionSeq> {
  const replies = new Set<SessionSeq>()
  for (const event of events) {
    if (event.type === 'cognition/trace-end' && event.data.assistantEventSeq !== undefined
      && event.data.manifest?.fragments.some(fragment => fragment.submitted === 'yes'
        && fragment.sourceRefs.some(source => forgotten.has(source)))) {
      replies.add(event.data.assistantEventSeq)
    }
  }
  return replies
}

function addDependentEpisodeSources(
  fragments: readonly ContextFragment[], replies: ReadonlySet<SessionSeq>, excluded: Set<CognitiveSourceId>,
): void {
  for (const fragment of fragments) {
    if (!fragment.sourceEventSeqs?.some(seq => replies.has(seq))) continue
    for (const source of fragment.sourceRefs) {
      if (!source.startsWith('memory:')) excluded.add(source)
    }
  }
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
  forgotten: ReadonlySet<string>,
  memory: ReadonlyMap<string, MemoryItem>,
) {
  const rows = ranges.map(({ start, end, ...source }) => {
    const text = body.slice(start, end)
    const heading = source.sourceId.startsWith('memory:') ? memoryHeading(text) : undefined
    const alias = heading && /^同 Memory (\d+)\nSource revision: \d+$/u.exec(heading.body)?.[1]
    return { source, text, heading, alias }
  })
  const removed = rows.filter(row => forgotten.has(row.source.sourceId))
  const kept = rows.filter(row => !forgotten.has(row.source.sourceId))
  const retiredTopics = new Set(removed.flatMap(row => row.heading?.topic ?? []))
  const intactBodies = new Set(kept.flatMap(row => row.heading && !row.alias ? [row.heading.number] : []))
  return kept.flatMap(({ source, text, heading, alias }) => {
    if (!heading) return [{ ...source, text }]
    const { topic, number } = heading
    let fragmentBody = heading.body
    if (alias && !intactBodies.has(alias)) {
      const item = memory.get(source.sourceId)
      if (item?.revision !== source.revision || item.admissionState !== 'accepted'
        || item.recallState !== 'enabled' || item.deletionState !== 'active') return []
      const applicability = item.applicability === undefined ? '' : `\nApplicability: ${item.applicability}`
      fragmentBody = `${item.content}${applicability}\nSource revision: ${item.revision}`
    }
    const label = topic !== undefined && !retiredTopics.has(topic) ? `主题摘要 · ${topic} · ` : ''
    return [{ ...source, text: `${label}Memory ${number}:\n${fragmentBody}` }]
  })
}

/**
 * Shadow only existing automatic recall nodes with their eligible fragments.
 * @param session - The Session whose model history is about to be used.
 * @param provider - Current Memory records, including explicitly forgotten ones.
 * @param current - A just-prepared Manifest whose trace has not settled yet.
 */
export function excludeForgottenHistory(session: Session, provider: MemoryProvider, current?: ContextManifest): void {
  const items = provider.list({ includeForgotten: true })
  const forgotten = forgottenMemorySources(items)
  if (!forgotten.size) return
  const recalls = session.surface.nodes.flatMap(seq => {
    const event = session.eventAt(seq)
    if (event?.type !== 'user/message' || event.data.source.kind !== 'conscious-ocean-context') return []
    return [{ seq, source: event.data.source, content: event.data.content }]
  })
  if (!recalls.length) return

  const events = session.snapshotEvents()
  if (recalls.some(({ source }) => source.sourceRefs.some(ref => !ref.startsWith('memory:')))) {
    const replies = repliesUsingForgottenMemory(events, forgotten)
    if (replies.size) {
      for (const event of events) {
        if (event.type === 'cognition/trace-end' && event.data.manifest) {
          addDependentEpisodeSources(event.data.manifest.fragments, replies, forgotten)
        }
      }
      if (current) addDependentEpisodeSources(current.fragments, replies, forgotten)
    }
  }

  const affected = recalls.flatMap(recall => {
    const forgottenSources = recall.source.sourceRefs.filter(ref => forgotten.has(ref))
    return forgottenSources.length ? [{ ...recall, forgottenSources }] : []
  })
  if (!affected.length) return
  const layouts = recallLayouts(events)
  const memory = new Map<string, MemoryItem>(items.map(item => [memorySourceId(item.memoryId), item]))
  for (const { seq, source, content, forgottenSources } of affected) {
    const ranges = layouts.get(seq)
    const body = content.length === 1 && content[0]?.type === 'text' ? content[0].text : ''
    const retained = hasRecallLayout(source, body, ranges) ? retainedFragments(body, ranges, forgotten, memory) : []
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
    appendPluginRecord(session, 'plugin:conscious-ocean/history-exclusion', {
      originalSeq: seq, replacementSeq, forgottenSources, wholeMessage: !retained.length,
    })
  }
}
