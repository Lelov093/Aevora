/** Match one inspected source to this dispatch, never to a later attempt or a replacement revision. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { recallEvidence } from '../recall-layout.ts'
import { decisionSubjects } from '../scene-projection.ts'
import type { CognitiveSourceId, CognitiveWorldSnapshot } from '../types.ts'
import { packingReason, readSentSnapshot, type Message } from './RequestCards.tsx'
import type { ConsciousOceanKey } from './locales.ts'
import type { RequestNavigation } from './use-request-navigation.ts'

type Evidence = Pick<RequestNavigation, 'durable' | 'call' | 'visibleInputs' | 'visibleDecisions' | 'cutoff' | 'inputState'>

function positions(messages: readonly Message[], id: string, paragraph: number | undefined) {
  return messages.flatMap((message, index) => message.sources?.flatMap((source, sourceIndex) => {
    if (source.id !== id || source.status === 'withheld' || message.status === 'withheld'
      || !['memory', 'diary', 'recall', 'episode'].includes(source.kind)
      || (paragraph !== undefined && source.diary?.paragraph !== paragraph)) return []
    const block = message.content[0]
    const text = source.status === 'located' && source.start !== undefined && source.end !== undefined
      && block && typeof block === 'object' && 'text' in block && typeof block.text === 'string'
      ? block.text.slice(source.start, source.end) : undefined
    return [{ index, sourceIndex, seq: message.eventSeq, source, text }]
  }) ?? [])
}

function stateOf(node: CognitiveWorldSnapshot['nodes'][number] | undefined): ConsciousOceanKey {
  if (!node) return 'sourceContentUnavailable'
  if (node.deletionState === 'deleted') return 'memoryDeleted'
  if (node.deletionState === 'delete_pending') return 'memoryDeletionPending'
  if (node.recallState === 'forgotten') return 'recallDisabled'
  if (node.validityState === 'expired') return 'memoryExpired'
  if (node.validityState === 'superseded') return 'memorySuperseded'
  if (node.validityState === 'not-yet-valid') return 'whyFuture'
  if (node.admissionState === 'candidate') return 'memoryPending'
  if (node.admissionState === 'rejected') return 'memoryRejected'
  if (node.admissionState === 'accepted' && node.validityState === 'current') {
    const now = Date.now()
    if (node.validFrom !== undefined && now < node.validFrom) return 'whyFuture'
    if (node.validUntil !== undefined && now > node.validUntil) return 'memoryExpired'
    return 'memoryStored'
  }
  return 'statusUnknown'
}

/** @param session - Chat owning the frozen inputs.
 * @param id - Source selected in a scene, candidate or message.
 * @param request - Visible replay evidence and the latest permission history.
 * @param world - Current authorized Memory snapshot, independent of the historical scene.
 * @param complete - Whether the latest diary permissions can be determined.
 * @param selection - Specific message or fragment being read.
 * @returns Displayable excerpts, their recorded reasons, current status and separate token evidence.
 */
export function explainRecall(session: SessionId, id: CognitiveSourceId, request: Evidence,
  world: CognitiveWorldSnapshot | undefined, complete: boolean,
  selection: { index?: number; fragment?: string; paragraph?: number } = {}) {
  const { durable, call, visibleInputs, visibleDecisions, cutoff } = request
  const through = (seq: number) => cutoff === undefined || seq <= cutoff
  const inputs = visibleInputs ?? []
  const history = recallEvidence(session, durable, complete)
  const diary = id.startsWith('diary:')
  const page = diary ? history.enabledPage(id) : undefined
  const hidden = diary && !page
  const matches = hidden ? [] : positions(inputs, id, selection.paragraph)
  const receipt = visibleInputs && readSentSnapshot(call, cutoff)
  const sent = receipt?.receipt ? positions(receipt.messages, id, selection.paragraph) : []
  const decisions = visibleDecisions.flatMap(({ activation }) => activation ? [activation] : [])
  const subjects = decisions.filter(e => decisionSubjects(e).includes(id))
  const reasons = new Set<ConsciousOceanKey>()
  let matchCount: number | undefined, candidateRevision: number | undefined, budget: number | undefined
  for (const e of subjects) {
    const data = e.data
    if (data && typeof data === 'object') {
      if ('sourceRevision' in data && typeof data.sourceRevision === 'number') candidateRevision = data.sourceRevision
      if ('targetRevision' in data && typeof data.targetRevision === 'number') candidateRevision = data.targetRevision
      if ('matchCount' in data && typeof data.matchCount === 'number') matchCount = data.matchCount
      if ('budgetOrder' in data && 'estimatedTokens' in data && typeof data.estimatedTokens === 'number') budget = data.estimatedTokens
    }
    const why = e.reasonCode === 'request-direct-hit' ? 'recallDirect'
      : e.reasonCode === 'applicability-mismatch' ? 'explainScope' : packingReason(e.reasonCode)
    if (why && why !== 'whyScope' && why !== 'whyPolicy') reasons.add(why)
  }
  if (decisions.some(e => e.reasonCode?.startsWith('conflict-with:') && e.sourceRefs[1] === id)) reasons.add('explainWon')
  if (decisions.some(e => e.reasonCode === 'relation-already-candidate' && e.sourceRefs[1] === id)) reasons.add('recallKnownWhy')
  if (matches.length > 1) reasons.add('explainRepeated')
  const node = world?.nodes.find(n => n.sourceId === id)
  const now = page?.revision ?? node?.revision
  const status: ConsciousOceanKey = diary ? page ? 'explainDiaryOpen' : 'hiddenContent' : stateOf(node)
  const conflicts = world?.relations.filter(r => r.visibility === 'visible' && r.kind === 'contradicts'
    && (r.fromId === id || r.toId === id)).length ?? 0
  const exclusions = !hidden && visibleInputs && call && 'historyExclusions' in call ? call.historyExclusions ?? [] : []
  const removed = exclusions.filter(record => record.forgottenSources.includes(id) && through(record.replacementSeq))
    .map(record => {
      const revision = history.layouts.get(record.originalSeq)?.find(range => range.sourceId === id
        && (selection.paragraph === undefined || range.diary?.paragraph === selection.paragraph))?.revision
      const same = matches.some(hit => hit.source.revision === revision && hit.seq !== undefined && hit.seq > record.originalSeq)
      const why: ConsciousOceanKey = revision === undefined ? 'explainUncertain'
        : same ? 'explainDedup' : matches.some(hit => hit.source.revision !== undefined && hit.source.revision > revision)
          ? 'explainReplaced' : 'explainUncertain'
      return { seq: record.originalSeq, revision, why }
    })
  const fragments = new Map(durable.flatMap(event => event.type === 'cognition/trace-end' && through(event.seq)
    && event.data.manifest?.sessionId === session && event.data.manifest.traceId === event.data.traceId
    ? event.data.manifest.fragments.map(f => [f.fragmentId, f] as const) : []))
  const used = matches.map(hit => {
    const { revision, fragmentId } = hit.source
    const fragment = fragmentId && fragments.get(fragmentId)
    const received = fragmentId ? sent.find(other => other.seq === hit.seq && hit.seq !== undefined && other.source.fragmentId === fragmentId
      && other.source.revision === revision && other.source.status === 'located') : undefined
    const inherited = hit.seq !== undefined && call && 'submission' in call && !call.submission.contextEventSeqs.some(seq => seq === hit.seq)
    const estimated = fragment && fragment.sourceRefs.includes(id) && fragment.sourceRevision === revision
      ? fragment.estimatedTokens : inherited === false && matches.length === 1 && fragmentId && candidateRevision === revision ? budget : undefined
    return { ...hit, estimated, received: received?.index, inherited,
      alias: hit.text && /^同 Memory (\d+)$/mu.exec(hit.text)?.[1] }
  }).sort((a,b) => {
    const priority = (hit: typeof a) => Number(hit.index === selection.index || !!selection.fragment && hit.source.fragmentId === selection.fragment)
    return priority(b) - priority(a)
  })
  const result = visibleInputs && call && 'result' in call ? call.result : undefined
  const restricted = inputs.some(m => m.status === 'withheld' || m.sources?.some(s => s.status === 'withheld'))
  const reported = !restricted && result && 'usage' in result && 'eventSeq' in result && typeof result.eventSeq === 'number'
    && through(result.eventSeq) && !('status' in result && result.status === 'withheld') ? result.usage : undefined
  const usage = reported && typeof reported === 'object' && 'inputTokens' in reported && typeof reported.inputTokens === 'number'
    ? reported.inputTokens : undefined
  const basis: ConsciousOceanKey = request.inputState === 'before' ? 'beforeDispatch'
    : !visibleInputs ? 'requestUnavailable' : call?.status === 'legacy-submission-prefix' ? 'callLegacy'
    : !used.length ? 'explainNotUsed' : receipt?.receipt ? 'adapterVerified' : 'noReceipt'
  return { used, status, now, conflicts, reasons: [...reasons], removed, basis, usage, candidateRevision, matchCount, budget,
    hidden, diary, current: status === 'memoryStored' || status === 'explainDiaryOpen' }
}
