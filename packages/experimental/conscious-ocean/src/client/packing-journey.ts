/** Request stages and contribution links shared by the directory, canvas, and inspector. */
import { decisionSubjects, recordedCandidateState } from '../scene-projection.ts'
import type { ActivationCandidateState, CognitiveSourceId } from '../types.ts'
import type { ConsciousOceanKey } from './locales.ts'
import type { Message } from './RequestCards.tsx'
import type { PackingStep } from './request-timeline.ts'

export const phaseTitles = {
  prepare:'packingPrepare', recall:'packingRecall', assemble:'packingAssemble',
  dispatch:'packingDispatch', outcome:'packingOutcome',
} as const satisfies Record<string, ConsciousOceanKey>
export const contributionTitles = {
  system:'systemPrompt', conversation:'userInput', history:'packingHistoryInput', runtime:'runtimeInput',
  recall:'recallInput', skills:'skillCatalogInput', time:'timeContextInput',
  'tool-results':'toolOutput', 'tool-updates':'partTool', tools:'packingToolDefinitions',
} as const satisfies Record<string, ConsciousOceanKey>

export type ContributionKind = keyof typeof contributionTitles
type Phase = keyof typeof phaseTitles
export interface PackingCandidate {
  readonly id: CognitiveSourceId
  readonly ordinal: number
  readonly evidence: readonly PackingStep[]
  readonly state: ActivationCandidateState
  readonly attachment?: PackingStep
  readonly nextAttachment?: PackingStep
  readonly sentPositions: readonly number[]
}
export interface PackingContribution {
  readonly kind: ContributionKind
  readonly sent: boolean
  readonly positions: readonly number[]
  readonly attachments?: readonly PackingStep[]
  readonly tools?: number
}

/** @param step - A recorded point in the current request. @returns Its group in the request directory. */
export function packingPhase(step: PackingStep): Phase {
  if (step.attached) return 'assemble'
  if (step.submitted || step.label==='stageSubmitted') return 'dispatch'
  switch (step.activation?.stage) {
    case 'activation.started': case 'activation.frame_ready': return 'prepare'
    case 'activation.candidates_found': case 'activation.candidate_assessed': case 'activation.relation_expanded':
    case 'activation.candidate_filtered': case 'activation.budget_selected': return 'recall'
    case 'activation.compiled': case 'activation.validated': return 'assemble'
    case 'activation.submitted': return 'dispatch'
    default: return step.status==='forming' ? 'prepare' : step.status==='prepared' ? 'assemble' : 'outcome'
  }
}

interface SentInput { readonly messages: readonly Message[]; readonly tools: number; readonly hasSystemField: boolean }

function contributionKind(message: Message, start: number, attachments: ReadonlySet<number>): ContributionKind {
  if (message.role==='system') return 'system'
  if (message.role==='tool') return 'tool-results'
  if (message.source?.kind==='tool-registry') return 'tool-updates'
  if (message.source?.kind==='conscious-ocean-context') return message.eventSeq!==undefined && attachments.has(message.eventSeq) ? 'recall' : 'history'
  if (message.eventSeq!==undefined && message.eventSeq<start || message.role==='assistant' || message.source?.kind==='compact-checkpoint') return 'history'
  switch (message.source?.kind) {
    case 'skill-catalog': return 'skills'
    case 'time-context': return 'time'
    case 'runtime-context': return 'runtime'
    default: return message.role==='user' && (!message.source || message.source.kind==='user') ? 'conversation' : 'runtime'
  }
}

/**
 * @param steps - Recorded steps for the selected attempt.
 * @param point - Current live or historical cursor.
 * @param start - Session sequence where this attempt's trace starts.
 * @param sent - Permission-filtered snapshot in the order shown by the sent-request reader.
 * @returns Recorded stage groups, current candidate decisions, and supported links into the sent snapshot.
 */
export function projectPackingJourney(steps: readonly PackingStep[], point: PackingStep | undefined, start: number, sent?: SentInput) {
  const phases = new Map<Phase, PackingStep[]>()
  const candidates = new Map<CognitiveSourceId, {state: ActivationCandidateState; evidence: PackingStep[]}>()
  const activePhase = point && packingPhase(point)
  const attached: PackingStep[] = []
  const attachments = new Map<CognitiveSourceId, PackingStep[]>()
  let submitted = new Set<number>()
  let dispatched = false
  for (const step of steps) {
    const phase = packingPhase(step)
    const group = phases.get(phase)
    if (group) group.push(step)
    else phases.set(phase,[step])
    if (step.attached) for (const id of new Set(step.attachmentSources)) {
      const previous = attachments.get(id)
      if (previous) previous.push(step)
      else attachments.set(id,[step])
    }
    if (step.eventSeq>(point?.eventSeq??-1)) continue
    if (step.attached) attached.push(step)
    if (step.submitted) {
      dispatched = true
      submitted = new Set(step.submitted)
    }
    const activation=step.activation
    const state=activation && recordedCandidateState(activation)
    if (!activation || !state) continue
    for (const id of decisionSubjects(activation)) {
      const previous = candidates.get(id)
      if (previous) {
        previous.state = state
        previous.evidence.push(step)
      } else candidates.set(id,{state,evidence:[step]})
    }
  }

  const resolvedCandidates: PackingCandidate[] = [...candidates.entries()].map(([id,candidate],i)=>{
    const evidence = attachments.get(id)
    const attachment = evidence?.findLast(step=>step.eventSeq<=(point?.eventSeq??-1))
    const nextAttachment = candidate.state==='selected'||candidate.state==='compiled'
      ? evidence?.find(step=>step.eventSeq>(point?.eventSeq??-1)) : undefined
    const attachmentSeq=attachment?.sessionSeq
    const isSubmitted=attachmentSeq!==undefined && submitted.has(attachmentSeq)
    const sentPositions=attachmentSeq===undefined ? [] : sent?.messages.flatMap((message,index)=>
      message.eventSeq===attachmentSeq && message.sources?.some(source=>source.id===id && source.status!=='withheld') ? [index] : []
    ) ?? []
    return {id,ordinal:i+1,evidence:candidate.evidence,state:isSubmitted?'submitted':attachment?'attached':candidate.state,
      ...(attachment && {attachment}),...(nextAttachment && {nextAttachment}),sentPositions}
  })

  const contributions = new Map<ContributionKind,PackingContribution>()
  const dispatchedAttachments=attached.filter(step=>step.sessionSeq!==undefined && submitted.has(step.sessionSeq))
  if (dispatched && sent) {
    const currentAttachments = new Set(attached.flatMap(step=>step.sessionSeq===undefined?[]:[step.sessionSeq]))
    const positions = new Map<ContributionKind,number[]>()
    sent.messages.forEach((message,index)=>{
      const kind=contributionKind(message,start,currentAttachments)
      const list=positions.get(kind)
      if (list) list.push(index)
      else positions.set(kind,[index])
    })
    for (const [kind,messages] of positions) contributions.set(kind,{kind,sent:true,positions:messages,
      ...(kind==='recall' && {attachments:dispatchedAttachments})})
    if (sent.hasSystemField && !contributions.has('system')) contributions.set('system',{kind:'system',sent:true,positions:[]})
    if (sent.tools) contributions.set('tools',{kind:'tools',sent:true,positions:[],tools:sent.tools})
  } else if (attached.length) {
    const attachmentSeqs=new Set<number>(attached.flatMap(step=>step.sessionSeq===undefined?[]:[step.sessionSeq]))
    const positions=sent?.messages.flatMap((message,index)=>message.eventSeq!==undefined && attachmentSeqs.has(message.eventSeq) && message.content.length ? [index] : []) ?? []
    contributions.set('recall',{kind:'recall',sent:dispatchedAttachments.length>0,positions,
      attachments:dispatchedAttachments.length ? dispatchedAttachments : attached})
  }
  return {phases,activePhase,candidates:resolvedCandidates,contributions}
}

export type PackingJourney = ReturnType<typeof projectPackingJourney>
