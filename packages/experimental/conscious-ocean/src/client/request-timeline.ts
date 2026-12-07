/** Chronological, Session-backed steps for one trace or dispatch attempt. */
import { lastAssistantStreamChunk } from '@deepseek-ai/dsh-llm/assistant-stream'
import type { SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { ActivationTraceEvent, ActivationTraceId, ActivationTraceStatus, ContextManifest, CognitiveWorldSnapshot, CognitiveSourceId } from '../types.ts'
import { requestSourceReader } from '../request-sources.ts'
import { buildOceanSceneProjection } from '../scene-projection.ts'
import { activationLabel, type ConsciousOceanKey } from './locales.ts'

export interface PackingStep {
  eventSeq: number
  traceId: ActivationTraceId
  label: ConsciousOceanKey
  sessionSeq?: SessionSeq
  activation?: ActivationTraceEvent
  status: ActivationTraceStatus
  attached?: readonly string[]
  attachmentSources?: readonly CognitiveSourceId[]
  submitted?: readonly SessionSeq[]
}

/** @param events - Ordered durable window from this Session.
 * @param traceId - Trace selected on the map or through request history.
 * @param attempt - Optional specific dispatch for retry isolation.
 * @returns Recorded stages with their owning Session event, including settlement when evidenced.
 */
export function requestTimeline(events: readonly SessionEvent[], traceId: string | undefined, attempt?: SessionSeq) {
  const start = events.find(e => e.type === 'cognition/trace-start' && e.data.traceId === traceId)
  if (start?.type !== 'cognition/trace-start') return undefined
  const trace = start.data
  const end = events.find(e => e.type === 'cognition/trace-end' && e.data.traceId === traceId)
  const finish = end?.type === 'cognition/trace-end' ? end.data : undefined
  const attempts = finish?.requestAttempts ?? []
  const steps: PackingStep[] = []
  let status: ActivationTraceStatus = 'forming'
  let lastDispatch: SessionSeq | undefined
  let dispatch: SessionSeq | undefined
  function add(event: SessionEvent, label: ConsciousOceanKey, extra?: Partial<PackingStep>) {
    steps.push({ traceId: trace.traceId, eventSeq: (steps.at(-1)?.eventSeq ?? 0) + 1, label, status, sessionSeq: event.seq, ...extra })
  }
  const hasBatch = events.some(e => e.type === 'cognition/activation-batch' && e.data.traceId === traceId && e.data.events.length)
  if (!hasBatch) add(start, 'stageStarted')
  for (const event of events) {
    if (event.type === 'cognition/activation-batch' && event.data.traceId === traceId) {
      for (const activation of event.data.events) {
        if (activation.traceId !== traceId) continue
        if (activation.stage === 'activation.compiled') status = 'prepared'
        const eventSeq = Math.max(activation.eventSeq, (steps.at(-1)?.eventSeq ?? 0) + 1)
        add(event, activationLabel(activation), { eventSeq, activation: { ...activation, eventSeq } })
      }
    } else if (event.type === 'user/message' && event.data.source.kind === 'conscious-ocean-context' && event.data.source.traceId === traceId) {
      add(event, 'packingAttached', { attached: event.data.source.fragmentIds, attachmentSources: event.data.source.sourceRefs })
    } else if (event.type === 'cognition/request-submitted' && event.data.traceId === traceId) {
      lastDispatch = event.seq
      dispatch = event.seq
      if (attempt !== undefined && attempt !== dispatch) continue
      status = 'submitted'
      add(event, 'stageSubmitted', { submitted: event.data.contextEventSeqs })
    } else if ((event.type === 'assistant/message' || event.type === 'assistant/attempt') && dispatch !== undefined
      && (attempt === undefined || dispatch === attempt) && event.data.turn === trace.turn && event.data.step === trace.step
      && (!attempts.length || attempts.some(a => a.submissionEventSeq === dispatch && a.settlementEventSeq === event.seq))) {
      if (event.type === 'assistant/message') {
        status = event.data.interrupted ? 'cancelled' : 'completed'
        add(event, event.data.interrupted ? 'attemptInterrupted' : 'attemptCompleted')
      } else {
        const reason = lastAssistantStreamChunk(event.data.stream, 'finish')?.reason.kind
        status = reason === 'aborted' ? 'cancelled' : reason === 'error' ? 'failed' : 'unknown'
        add(event, status === 'cancelled' ? 'requestCancelled' : status === 'failed' ? 'requestFailed' : 'attemptEnded')
      }
      dispatch = undefined
    } else if (event === end && finish && (attempt === undefined || attempts.at(-1)?.submissionEventSeq === attempt || (!attempts.length && lastDispatch === attempt))) {
      const label = {
        completed: 'requestCompleted', failed: lastDispatch === undefined ? 'stageFailed' : 'requestFailed', cancelled: 'requestCancelled',
        rejected_before_dispatch: 'statusRejected', unknown: 'statusUnknown', submitted: 'stageSubmitted', prepared: 'statusPrepared', forming: 'statusForming'
      } as const
      if (steps.at(-1)?.status !== finish.status) { status = finish.status; add(event, label[status]) }
    }
  }
  return { trace, steps, manifest: finish?.manifest }
}

/** Keep the selected attempt's timeline when an independent Session event arrives. */
export function createRequestTimelineReader() {
  let previous: { traceId:string; attempt:SessionSeq|undefined; records:readonly SessionEvent[]; timeline:ReturnType<typeof requestTimeline> } | undefined
  return (events:readonly SessionEvent[], traceId:string|undefined, attempt?:SessionSeq) => {
    const start = events.find(e=>e.type==='cognition/trace-start' && e.data.traceId===traceId)
    if (!traceId || start?.type!=='cognition/trace-start') { previous=undefined; return undefined }
    const { turn, step } = start.data
    const records = events.filter(event=>{
      switch (event.type) {
        case 'cognition/trace-start': case 'cognition/activation-batch': case 'cognition/request-submitted': case 'cognition/trace-end':
          return event.data.traceId===traceId
        case 'user/message':
          return event.data.source.kind==='conscious-ocean-context' && event.data.source.traceId===traceId
        case 'assistant/message': case 'assistant/attempt':
          return event.data.turn===turn && event.data.step===step
        default: return false
      }
    })
    if (previous?.traceId===traceId && previous.attempt===attempt && previous.records.length===records.length &&
      records.every((event,index)=>previous?.records[index]===event)) return previous.timeline
    const timeline=requestTimeline(records,traceId,attempt)
    previous={traceId,attempt,records,timeline}
    return timeline
  }
}

/** Read the selected fragment from its observed attachment under current source permissions.
 * @param events - Durable events of the selected Session.
 * @param step - Attachment observed at or before the current replay cursor.
 * @param fragmentId - Fragment selected on the map.
 * @param complete - Whether the current permission history has been fully loaded.
 * @returns Authorized text for the fragment when its position is established.
 */
export function attachedFragmentText(events: readonly SessionEvent[], step: PackingStep, fragmentId: string, complete: boolean) {
  const event = events.find(e => e.seq === step.sessionSeq)
  if (event?.type !== 'user/message' || event.data.source.kind !== 'conscious-ocean-context') return
  const origin = event.data.source
  const index = origin.fragmentIds.indexOf(fragmentId)
  if (index < 0 || origin.traceId !== step.traceId) return
  const sessionId = events.find(e => e.type === 'cognition/trace-start' && e.data.traceId === step.traceId)
  if (sessionId?.type !== 'cognition/trace-start') return
  const reviewed = requestSourceReader(sessionId.data.sessionId, events, complete)({eventSeq: event.seq, message: event.data})
  const source = reviewed.sources[index]
  const block = reviewed.message.content[0]
  if (source?.status === 'withheld') return {withheld: true}
  if (!source || block?.type !== 'text' || reviewed.sources.some(s => s.status === 'withheld')) return
  if (source.start !== undefined && source.end !== undefined) return {text: block.text.slice(source.start,source.end)}
  if (origin.fragmentIds.length === 1 && origin.sourceRefs.length === 1 && source.id.startsWith('memory:')) return {text: block.text}
}

/** @param world - Authorized current source map.
 * @param timeline - Records for one logical trace or attempt.
 * @param through - Last step visible on the map.
 * @returns Only decisions and fragment states evidenced by that step.
 */
export function sceneThroughStep(world: CognitiveWorldSnapshot, timeline: NonNullable<ReturnType<typeof requestTimeline>>, through: number) {
  const steps = timeline.steps.filter(p => p.eventSeq <= through)
  const events = steps.flatMap(p => p.activation ? [p.activation] : [])
  const compiled = events.find(e => e.stage === 'activation.compiled')
  const attached = steps.filter(p => p.attached)
  const included = new Set(steps.flatMap(p => p.submitted ?? []))
  let manifest: ContextManifest | undefined
  const original = timeline.manifest
  if (original && compiled?.data && typeof compiled.data === 'object' && 'manifestId' in compiled.data && compiled.data.manifestId === original.manifestId) {
    const fragments = original.fragments.map(f => {
      const seen = attached.filter(p => p.attached?.includes(f.fragmentId))
      const submitted = seen.some(p => p.sessionSeq !== undefined && included.has(p.sessionSeq))
      return { ...f, attached: seen.length ? 'yes' as const : 'unknown' as const, submitted: submitted ? 'yes' as const : 'unknown' as const }
    })
    manifest = { ...original, fragments, status: fragments.some(f => f.submitted === 'yes') ? 'submitted' : 'prepared' }
  }
  const scene = buildOceanSceneProjection(world, {
    traceId: timeline.trace.traceId, sessionId: timeline.trace.sessionId,
    status: steps.at(-1)?.status ?? 'forming', events, ...(manifest && { manifest })
  })
  const message = attached.at(-1)
  const metadata = compiled?.data
  const recordedIds = metadata && typeof metadata === 'object' && 'fragmentIds' in metadata ? metadata.fragmentIds : undefined
  const compiledIds = Array.isArray(recordedIds) && recordedIds.every((id): id is string => typeof id === 'string') ? recordedIds : undefined
  const ids = message?.attached ?? compiledIds
  const sources = message?.attachmentSources ?? compiled?.sourceRefs
  if (manifest || !ids?.length || !sources || ids.length !== sources.length) return scene

  // Live requests can already have an attachment before the trace-end manifest exists.
  const submitted = message?.sessionSeq !== undefined && included.has(message.sessionSeq)
  const fragments = ids.map((fragmentId, i) => {
    const angle = i * 2 * Math.PI / ids.length
    return {
      fragmentId, order: i + 1, sourceRefs: [sources[i]!],
      position: [0.38 * Math.cos(angle), 0.38 * Math.sin(angle), 0.12] as const,
      status: submitted ? 'submitted' as const : message ? 'attached' as const : 'compiled' as const,
    }
  })
  return { ...scene, contextFragments: fragments, aggregationCore: { ...scene.aggregationCore, fragmentCount: fragments.length } }
}
