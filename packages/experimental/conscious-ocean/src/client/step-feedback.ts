/** The current cursor's visual mark and the recorded objects it acts on. */
import { decisionSubjects } from '../scene-projection.ts'
import type { DisplayProjection } from './display-projection.ts'
import type { PackingStep } from './request-timeline.ts'

/** @param step - One recorded event. @returns A static symbol shared by the map, timeline and inspector. */
export function stepGlyph(step: PackingStep) {
  switch (step.label) {
    case 'stageStarted': return '○'
    case 'stageFrameReady': return '▤'
    case 'stageCandidatesFound': return '◌'
    case 'stageCandidateFiltered': return '⊣'
    case 'stageValidated': return '☑'
    case 'attemptEnded': case 'statusUnknown': return '?'
    case 'recallDirect': return '◎'
    case 'recallVia': return '↗'
    case 'recallKnown': case 'stageRelationExpanded': return '↦'
    case 'recallStopped': case 'nodeDenied': case 'nodeOmitted': return '⊣'
    case 'stageCandidateAssessed': return '◇'
    case 'recallPinned': return '◆'
    case 'nodeActive': return '✦'
    case 'stageBudgetSelected': case 'nodeSelected': return '✓'
    case 'stageCompiled': return '≡'
    case 'packingAttached': return '⊕'
    case 'stageSubmitted': return '↥'
    case 'stageFailed': case 'requestFailed': return '×'
    case 'stageCancelled': case 'requestCancelled': case 'attemptInterrupted': case 'statusRejected': return '⊘'
    case 'requestCompleted': case 'attemptCompleted': case 'stageCompleted': return '●'
    default: return '·'
  }
}

/** @param step - Cursor event. @param view - Authorized map at the same instant.
 * @returns Current targets, ordered fragments, and the single checked edge when identifiable.
 */
export function stepFeedback(step: PackingStep, view: DisplayProjection) {
  const a = step.activation
  const visible = new Set(view.sources.map(s => s.id))
  const pair = a?.stage === 'activation.relation_expanded' ? a.sourceRefs : undefined
  const data = a?.data
  const relationId = data && typeof data === 'object' && 'relationId' in data ? data.relationId : undefined
  const kind = data && typeof data === 'object' && 'relationKind' in data ? data.relationKind : undefined
  const matches = pair && pair.length === 2 && !a?.reasonCode?.startsWith('recall-') ? view.relations.filter(r =>
    r.state === 'active' && r.fromId === pair[0] && r.toId === pair[1] && (relationId === undefined || r.id === relationId) && (kind === undefined || r.kind === kind)) : []
  const edge = matches.length === 1 ? matches[0] : undefined
  const core = view.aggregationCore.id
  const ids = data && typeof data === 'object' && 'fragmentIds' in data && Array.isArray(data.fragmentIds) ? data.fragmentIds : undefined
  const fragmentIds = step.attached ?? ids
  const fragments = view.contextFragments.filter(f => fragmentIds ? fragmentIds.includes(f.id) : f.eventSeq === step.eventSeq)
    .sort((one,two) => one.order - two.order)
  let targets: string[]
  if (step.attached) targets = [...fragments.map(f => f.id),core]
  else if (a?.stage === 'activation.compiled') targets = fragments.map(f => f.id)
  else if (pair) targets = edge ? [edge.toId] : a?.reasonCode?.startsWith('recall-') ? pair.slice(0,1).filter(id => visible.has(id)) : []
  else if (a && ['activation.candidates_found','activation.candidate_assessed','activation.candidate_filtered','activation.budget_selected'].includes(a.stage))
    targets = decisionSubjects(a).filter(id => visible.has(id))
  else targets = [core]
  return {traceId:step.traceId, eventSeq:step.eventSeq, sessionSeq:step.sessionSeq, label:step.label, glyph:stepGlyph(step), targets, edge}
}
