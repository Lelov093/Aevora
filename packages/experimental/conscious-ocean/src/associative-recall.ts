/** Direct request cues and bounded, directed traversal over one permission-filtered Memory snapshot. */
import { CONVERSATION_PREFERENCE_POLICY, TASK_CONTINUATION_POLICY, conversationPreferences, matchesConversationScene, type MemoryItem, type MemoryRelation } from '@deepseek-ai/dsh-experimental-memory'
import { z } from 'zod'

/** Traversal limits count outgoing relation inspections, including denied and repeated targets. */
export const recallLimitsSchema = z.object({
  maxDepth: z.int().nonnegative().default(2),
  maxNeighbors: z.int().nonnegative().default(4),
  maxVisits: z.int().nonnegative().default(16),
}).strict()
export type RecallLimits = z.input<typeof recallLimitsSchema>
/** User message identity and text used only while preparing the current request. */
export interface RecallQueryMessage {
  readonly id: string
  readonly text: string
  /** The prompt arrived directly from the owner through the local Host. */
  readonly localOwner?: boolean
}

/** Shows what the confirmed task fact can answer and how to use its citation. */
export const TASK_CONTINUATION_GUIDANCE = '主人已确认此任务状态。回答进度和下一步时，直接使用以下记录。条目列出的出处用于引用。'

const words = new Intl.Segmenter('zh', { granularity: 'word' })
const filler = new Set('上次 这次 后来 怎么 怎样 怎么样 什么 之前 之后 现在 当时 昨天 今天 还有 那个 这个 我们 你们 一个 记得 回忆 一下 然后 请问 怎么办 了 吗 呢 的 我 你 他 它 样 the a an in at of for do did i we you is was it what how when happened last time then remember about'.split(' '))

// Adjacent Han characters also match across word boundaries, e.g. differing compound endings.
function cues(text: string) {
  const result = new Set<string>()
  let previous = ''
  for (const {segment, isWordLike} of words.segment(text.normalize('NFKC').toLowerCase())) {
    if (!isWordLike || filler.has(segment)) {
      previous = ''
      continue
    }
    if (segment.length > 1) result.add(segment)
    if (!/^\p{Script=Han}+$/u.test(segment)) {
      previous = ''
      continue
    }
    for (const character of segment) {
      if (previous) result.add(previous + character)
      previous = character
    }
  }
  return result
}

type RecallHit = {
  readonly messageId: string
  readonly contentMatches: number
  readonly applicabilityMatches: number
}

/**
 * @param messages - Newly claimed user-authored text for this request.
 * @param items - The same source-filtered records used for candidate selection.
 * @param at - Request preparation time.
 * @returns Matches with message references and evidence counts.
 */
export function requestMatcher(messages: readonly RecallQueryMessage[], items: readonly MemoryItem[], at: number) {
  const queries = messages.map(message => ({ id: message.id, terms: cues(message.text) })).filter(q => q.terms.size)
  const preferences = conversationPreferences(items, at)
  const selected = messages.map(message => preferences.select(message.text))
  const sceneHits = new Map<MemoryItem, RecallHit[]>()
  return (item: MemoryItem) => {
    const taskFact = item.policyVersion === TASK_CONTINUATION_POLICY
    if (taskFact && item.kind !== 'fact') return []
    if (taskFact || item.policyVersion === CONVERSATION_PREFERENCE_POLICY) {
      const cached = sceneHits.get(item)
      if (cached) return cached
      const hits = messages.flatMap((message, index) => (taskFact
        ? message.localOwner && matchesConversationScene(item.applicability, message.text)
        : selected[index]!.has(item.memoryId))
        ? [{ messageId: message.id, contentMatches: 0, applicabilityMatches: 1 }]
        : [])
      sceneHits.set(item, hits)
      return hits
    }
    if (!queries.length) return []
    const content = cues(item.content)
    const applicability = cues(item.applicability ?? '')
    return queries.flatMap(({id, terms}) => {
      let contentMatches = 0, applicabilityMatches = 0
      for (const term of terms) {
        if (content.has(term)) contentMatches++
        else if (applicability.has(term)) applicabilityMatches++
      }
      return contentMatches || applicabilityMatches ? [{messageId:id, contentMatches, applicabilityMatches}] : []
    })
  }
}

interface Frontier {
  item: MemoryItem
  root: MemoryItem
  rootRank: number
  depth: number
}
type Stop = 'recall-depth-limit' | 'recall-neighbor-limit' | 'recall-visit-limit' | 'recall-target-unavailable' | 'recall-edge-ineligible'
type Visit = { from: Frontier; visit: number } & (
  | { reason: Stop }
  | { reason: 'relation-discovery' | 'relation-already-candidate'; target: MemoryItem; relation: MemoryRelation }
)

/** @param seeds - Direct hits in descending retrieval priority. @param candidates - Sources already admitted to evaluation.
 * @param byId - Snapshot allowed by the material owner. @param allowed - Current scope, validity and recall checks.
 * @param limits - Independent caps on graph work. @returns Ordered visits; unavailable targets carry no identifying fields.
 */
export function* walkMemoryRelations(seeds: readonly MemoryItem[], candidates: ReadonlySet<string>, byId: ReadonlyMap<string, MemoryItem>,
  allowed: (item: MemoryItem) => boolean, limits: z.output<typeof recallLimitsSchema>): Generator<Visit> {
  const known = new Set(candidates)
  const queued = new Set(seeds.map(item => item.memoryId))
  const frontier: Frontier[] = seeds.map((item, index) => ({item, root:item, rootRank:index + 1, depth:0}))
  let visit = 0
  for (let index = 0; index < frontier.length; index++) {
    const from = frontier[index]!
    const edges = from.item.relations ?? []
    if (!edges.length) continue
    if (from.depth >= limits.maxDepth) {
      yield { from, visit, reason: 'recall-depth-limit' }
      continue
    }
    for (let i = 0; i < edges.length; i++) {
      if (visit >= limits.maxVisits) {
        yield { from, visit, reason: 'recall-visit-limit' }
        return
      }
      if (i >= limits.maxNeighbors) {
        yield { from, visit, reason: 'recall-neighbor-limit' }
        break
      }
      visit++
      const relation = edges[i]!
      if (!relation.sourceEvidence.some(source => source.sourceKind !== 'unknown')) {
        yield {from, visit, reason:'recall-edge-ineligible'}
        continue
      }
      const target = byId.get(relation.targetMemoryId)
      if (!target || !allowed(target)) {
        yield { from, visit, reason: 'recall-target-unavailable' }
        continue
      }
      const existing = known.has(target.memoryId)
      const expandable = relation.kind !== 'contradicts' && relation.kind !== 'supersedes'
      if (!existing && !expandable) {
        yield { from, visit, reason: 'recall-edge-ineligible' }
        continue
      }
      yield {from, visit, target, relation, reason: existing ? 'relation-already-candidate' : 'relation-discovery'}
      known.add(target.memoryId)
      if (expandable && !queued.has(target.memoryId)) {
        queued.add(target.memoryId)
        frontier.push({item:target, root:from.root, rootRank:from.rootRank, depth:from.depth + 1})
      }
    }
  }
}
