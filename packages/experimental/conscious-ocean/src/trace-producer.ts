/** Optional Host Trace Producer bound to the real AgentLoop lifecycle. */

import { observeAuxiliaryCalls } from './auxiliary-producer.ts'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import { appendPluginRecord, SessionSeq } from '@deepseek-ai/dsh-session'
import type { Session, SessionSeq as SessionSeqType } from '@deepseek-ai/dsh-session'
import {
  CONVERSATION_PREFERENCE_POLICY, TASK_CONTINUATION_POLICY, conversationPreferences, personalMaterialFilter,
  type MemoryItem, type MemoryProvider, type MemoryScope,
} from '@deepseek-ai/dsh-experimental-memory'
import { DEFAULT_COMPILER_VERSION, DEFAULT_POLICY_VERSION, memorySourceId, prepareDeterministicMemoryActivation } from './activation.ts'
import type { RecallLimits } from './associative-recall.ts'
import type { MemoryAccessibilityPolicy, PreferenceFeedbackCount } from './activation.ts'
import { recallKey, type EpisodeContextCandidate } from './episode-context.ts'
import { createContextManifestAttachment } from './context-attachment.ts'
import { reconcileRecallHistory, repliesUsingWithdrawnRecall, type RecallPolicy } from './history-exclusion.ts'
import { replyPreferenceReader } from './reply-preferences.ts'
import type {
  CognitionRequestAttempt, CognitionRequestSubmittedEvent, CognitionTraceEndEvent, CognitionTraceStartEvent,
} from './session-events.ts'
import { ActivationRequestId, ActivationTraceId } from './types.ts'
import type { ActivationTraceEvent, ActivationTraceStatus, ContextManifest } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Historical preference-use reader for the local Profile's learning activities. */
    consciousOceanReplyPreferences: typeof replyPreferenceReader
  }
  interface Events {
    /**
     * Resolve current feedback for the matching preference revisions before ranking.
     * @mode parallel
     * @param candidates - Source-eligible standing preferences matching the request.
     * @param report - Report counts for an inspected preference.
     * @param signal - Lifetime of the request being prepared.
     * @param replyPrefs - Check which scene preferences were present in a reply's historical input.
     */
    'conscious-ocean/preference-feedback'(
      candidates: readonly MemoryItem[], report: (id: MemoryItem['memoryId'], feedback: PreferenceFeedbackCount) => void, signal: AbortSignal,
      replyPrefs: typeof replyPreferenceReader,
    ): void | Promise<void>
    /**
     * Offer current topic labels for the approved memories selected for this request.
     * @mode parallel
     * @param items - Already selected, scoped and eligible Memory records.
     * @param report - Apply a topic label to an exact selected record.
     * @param signal - Request lifetime checked before applying a label.
     */
    'conscious-ocean/memory-topics'(
      items: readonly MemoryItem[], report: (item: MemoryItem, topic: string) => void, signal: AbortSignal,
    ): void | Promise<void>
  }
}

/** Configuration for the optional request-lifecycle producer. */
export interface ActivationTraceProducerOptions {
  /** Candidate budget used by the deterministic confirmed-Memory baseline. */
  readonly budgetTokens?: number
  /** Maximum depth, outgoing neighbors and edge visits for one request. */
  readonly recallLimits?: RecallLimits
  /** Memory scope resolved for each Agent. */
  readonly scopeOf?: (agent: Agent) => MemoryScope
  /** Minimum read-time recall accessibility accepted by deterministic activation. */
  readonly minimumRecallability?: number
  /** Stable policy identifier stored in the trace batch. */
  readonly policyVersion?: string
  /** Stable compiler identifier stored in the prepared Manifest. */
  readonly compilerVersion?: string
  /** Deterministic clock used by keyless tests and replay fixtures. */
  readonly now?: () => number
  /** Optional explicit accessibility recipe for Context Activation. */
  readonly accessibilityPolicy?: MemoryAccessibilityPolicy
  /** Opt in to AgentLoop admission of selected Memory as a model-visible message. */
  readonly attachPreparedManifest?: boolean
}

interface ActiveTrace {
  readonly session: Session
  readonly traceId: ReturnType<typeof ActivationTraceId>
  readonly requestId: ReturnType<typeof ActivationRequestId>
  readonly turn: number
  readonly step: number
  readonly excluded: ReadonlySet<string>
  manifest: ContextManifest
  pendingAttachedManifest: ContextManifest | undefined
  pendingLocations?: { messageId: string; locations: readonly import('./context-attachment.ts').RecallLocation[] }
  readonly coverage: {
    readonly sourceSnapshot: 'complete' | 'partial' | 'not_instrumented' | 'unavailable'
    readonly candidateDecisions: 'complete' | 'partial' | 'not_instrumented' | 'unavailable'
    readonly finalContext: 'complete' | 'partial' | 'not_instrumented' | 'unavailable'
  }
  readonly startEvent: CognitionTraceStartEvent
  requestHeaderSeq?: SessionSeqType
  readonly contextEventSeqs: SessionSeqType[]
  readonly requestAttempts: RequestAttemptState[]
  assistantEventSeq?: SessionSeqType
  assistantInterrupted?: boolean
  attemptEventSeq?: SessionSeqType
  readonly attemptEventSeqs: SessionSeqType[]
}

interface RequestAttemptState extends CognitionRequestAttempt {
  settlementEventSeq?: SessionSeqType
  settlementType?: 'assistant/message' | 'assistant/attempt'
}

const DEFAULT_BUDGET_TOKENS = 1800
const DEFAULT_SCOPE: MemoryScope = { kind: 'user' }
const installedProducers = new WeakMap<Context, () => void>()

function traceKey(turn: number, step: number): string {
  return `${turn}:${step}`
}

function sessionWatermark(session: Session): -1 | SessionSeqType {
  return session.seq === 0 ? -1 : SessionSeq(Number(session.seq) - 1)
}

function statusForStep(active: ActiveTrace): ActivationTraceStatus {
  if (active.assistantInterrupted === true) return 'cancelled'
  if (active.assistantEventSeq !== undefined) return 'completed'
  if (active.attemptEventSeq !== undefined) return 'failed'
  return 'unknown'
}

function appendEvent(ctx: Context, session: Session, type: 'cognition/trace-start', data: CognitionTraceStartEvent): void
function appendEvent(ctx: Context, session: Session, type: 'cognition/trace-end', data: CognitionTraceEndEvent): void
function appendEvent(ctx: Context, session: Session, type: 'cognition/trace-start' | 'cognition/trace-end', data: CognitionTraceStartEvent | CognitionTraceEndEvent): void {
  try {
    session.append(type, data)
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    ctx.logger.warn(`conscious-ocean trace event ${type} could not be recorded: ${message}`)
  }
}

function appendBatch(ctx: Context, session: Session, active: ActiveTrace, events: readonly ActivationTraceEvent[]): void {
  try {
    session.append('cognition/activation-batch', {
      traceId: active.traceId,
      requestId: active.requestId,
      batchSeq: 1,
      sessionWatermark: active.startEvent.sessionWatermark,
      events,
    })
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    ctx.logger.warn(`conscious-ocean activation batch could not be recorded: ${message}`)
  }
}

function appendRequestSubmitted(
  ctx: Context,
  session: Session,
  data: CognitionRequestSubmittedEvent,
): SessionSeqType | undefined {
  try {
    return session.append('cognition/request-submitted', data).seq
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    ctx.logger.warn(`conscious-ocean request submission event could not be recorded: ${message}`)
    return undefined
  }
}

function markManifestSubmitted(manifest: ContextManifest, fragmentIds: ReadonlySet<string>): ContextManifest {
  return {
    ...manifest,
    status: 'submitted',
    fragments: manifest.fragments.map(fragment => ({ ...fragment, submitted: fragmentIds.has(fragment.fragmentId) ? 'yes' : 'no' })),
  }
}

/**
 * Install a trace producer without changing AgentLoop message admission or Compaction.
 *
 * The producer observes preparation, frozen loop attempts, local adapter inputs and
 * assistant settlements. When
 * `attachPreparedManifest` is enabled, the existing AgentLoop admission path receives
 * the prepared context message and remains the owner of persistence and request assembly.
 *
 * @param ctx - Host context that owns the lifecycle listeners.
 * @param memory - confirmed Memory provider used for candidate preparation.
 * @param options - deterministic policy, scope, and optional accessibility settings.
 * @returns an idempotent disposer; repeated installation on one Context returns the same producer.
 */
export function installActivationTraceProducer(
  ctx: Context,
  memory: MemoryProvider,
  options: ActivationTraceProducerOptions = {},
): () => void {
  const existing = installedProducers.get(ctx)
  if (existing !== undefined) return existing
  const stopReplyPreferences = ctx.provide('consciousOceanReplyPreferences', replyPreferenceReader)
  const activeBySession = new WeakMap<Session, Map<string, ActiveTrace>>()
  const submissions = new WeakMap<GenerateOptions, { session: Session; seq: SessionSeqType }>()
  const budgetTokens = options.budgetTokens ?? DEFAULT_BUDGET_TOKENS
  const scopeOf = options.scopeOf ?? (() => DEFAULT_SCOPE)
  const recallPolicy = (agent: Agent): RecallPolicy => ({
    scope: scopeOf(agent), time: options.now?.() ?? Date.now(),
    ...(options.minimumRecallability === undefined ? {} : { minimum: options.minimumRecallability }),
  })
  const current = (session: Session, turn: number, step: number): ActiveTrace | undefined => (
    activeBySession.get(session)?.get(traceKey(turn, step))
  )
  const byTrace = (session: Session, traceId: string): ActiveTrace | undefined => (
    [...(activeBySession.get(session)?.values() ?? [])].find(active => String(active.traceId) === traceId)
  )
  const put = (active: ActiveTrace): void => {
    const traces = activeBySession.get(active.session) ?? new Map<string, ActiveTrace>()
    traces.set(traceKey(active.turn, active.step), active)
    activeBySession.set(active.session, traces)
  }
  const remove = (active: ActiveTrace): void => {
    const traces = activeBySession.get(active.session)
    traces?.delete(traceKey(active.turn, active.step))
  }
  const finish = (active: ActiveTrace, status: ActivationTraceStatus): void => {
    remove(active)
    appendEvent(ctx, active.session, 'cognition/trace-end', {
      traceId: active.traceId,
      requestId: active.requestId,
      status,
      sessionWatermark: sessionWatermark(active.session),
      coverage: { ...active.coverage, finalContext: status === 'rejected_before_dispatch' ? 'unavailable' : active.coverage.finalContext },
      manifest: active.manifest,
      ...(active.requestHeaderSeq === undefined ? {} : { requestHeaderSeq: active.requestHeaderSeq }),
      ...(active.contextEventSeqs.length === 0 ? {} : { contextEventSeqs: [...active.contextEventSeqs] }),
      ...(active.requestAttempts.length === 0 ? {} : { requestAttempts: active.requestAttempts.map(attempt => ({ ...attempt })) }),
      ...(active.assistantEventSeq === undefined ? {} : { assistantEventSeq: active.assistantEventSeq }),
      ...(active.attemptEventSeq === undefined ? {} : { attemptEventSeq: active.attemptEventSeq }),
      ...(active.attemptEventSeqs.length === 0 ? {} : { attemptEventSeqs: [...active.attemptEventSeqs] }),
      attemptCount: active.attemptEventSeqs.length + (active.assistantEventSeq === undefined ? 0 : 1),
    })
  }
  const stopHistoryBeforeStep = ctx.on('agent/pre-step', ({ agent, signal }, next) => {
    if (!signal.aborted) reconcileRecallHistory(agent.session, memory, recallPolicy(agent))
    return next()
  }, { prepend: true })
  const stopHistoryBeforeFreeze = ctx.on('agent/before-request-freeze', ({ agent, turn, step, signal }) => {
    if (signal.aborted) return
    const active = current(agent.session, turn, step)
    try {
      if (active?.pendingLocations) {
        for (const seq of active.contextEventSeqs) recordAttachmentLocations(active, seq)
      }
      const policy = recallPolicy(agent)
      reconcileRecallHistory(agent.session, memory, active ? { ...policy, excluded: active.excluded } : policy, active?.manifest)
    } catch (error) {
      // Notification listeners cannot veto dispatch by throwing. The loop checks cancellation before freezing.
      agent.cancel({ kind: 'hook', reason: '无法核对自动回忆，已停止本次请求。请重试。' }, { keepInbox: true })
      ctx.logger.warn('conscious-ocean: could not verify automatic recall before dispatch', error)
    }
  })
  const stopPreStep = ctx.on('agent/pre-step', async ({ agent, messages, turn, step, signal }, next): Promise<PreStepDecision> => {
    if (signal.aborted) return next()
    const requestId = ActivationRequestId(`request:${String(agent.session.id)}:${turn}:${step}`)
    const startEvent: CognitionTraceStartEvent = {
      traceId: ActivationTraceId('trace:' + requestId), requestId, sessionId: agent.session.id,
      agentScope: String(agent.id), turn, step, attempt: 1, requestKind: 'main',
      policyVersion: options.policyVersion ?? DEFAULT_POLICY_VERSION,
      compilerVersion: options.compilerVersion ?? DEFAULT_COMPILER_VERSION,
      sessionWatermark: sessionWatermark(agent.session),
    }
    appendEvent(ctx, agent.session, 'cognition/trace-start', startEvent)
    let prepared: ReturnType<typeof prepareDeterministicMemoryActivation>
    const topics = new Map<MemoryItem, string>()
    const excluded = new Set<string>()
    try {
      const offered: EpisodeContextCandidate[] = []
      if (options.attachPreparedManifest && messages.some(message => message.source.kind === 'user')) {
        ctx.emit('conscious-ocean/episode-candidates', agent.session, messages, candidate => { offered.push(candidate) })
      }
      const items = memory.list({ includeForgotten: true })
      const episodeSources = offered.map(episode => ({ sourceEvidence: episode.eventSeqs.map(eventSeq => ({ sessionId: agent.session.id, eventSeq })) }))
      const eligible = await personalMaterialFilter(ctx, [...items, ...episodeSources])
      const eligibleItems = items.filter(item => {
        if (eligible(item)) return true
        excluded.add(memorySourceId(item.memoryId))
        return false
      })
      const policy = recallPolicy(agent)
      const { scope } = policy
      const excludedReplies = offered.length
        ? repliesUsingWithdrawnRecall(agent.session.id, agent.session.snapshotEvents(), eligibleItems, policy)
        : undefined
      const episodes = offered.filter((episode, index) => eligible(episodeSources[index]!)
        && !episode.eventSeqs.some(seq => excludedReplies?.has(seq)))
      const queryMessages = messages.flatMap(({ id, source, content }) => source.kind === 'user' ? [{
        id: String(id), text: content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n'),
        localOwner: 'rpcId' in source && !('principal' in source) && !('aevoraOwnerQq' in source),
      }] : [])
      const preferenceFeedback = new Map<MemoryItem['memoryId'], PreferenceFeedbackCount>()
      const localOwner = queryMessages.some(message => message.localOwner)
      if (options.attachPreparedManifest && scope.kind === 'user' && localOwner && !signal.aborted) {
        const preferences = conversationPreferences(eligibleItems, policy.time)
        const matches = queryMessages.filter(message => message.localOwner).map(message => preferences.select(message.text))
        const candidates = eligibleItems.filter(item => item.scope.kind === 'user' && item.kind === 'preference'
          && item.policyVersion === CONVERSATION_PREFERENCE_POLICY && matches.some(ids => ids.has(item.memoryId)))
        if (candidates.length) {
          await ctx.parallel('conscious-ocean/preference-feedback', candidates, (id, count) => { preferenceFeedback.set(id, count) }, signal, replyPreferenceReader)
        }
      }
      prepared = prepareDeterministicMemoryActivation(memory, {
        queryMessages,
        ...(options.recallLimits && { recallLimits: options.recallLimits }),
        eligibleItems,
        preferenceFeedback,
        sessionId: agent.session.id,
        requestId: String(requestId),
        agentScope: String(agent.id),
        turn,
        step,
        attempt: 1,
        traceId: startEvent.traceId,
        sessionWatermark: startEvent.sessionWatermark,
        scope,
        budgetTokens,
        episodes,
        ...(options.minimumRecallability === undefined ? {} : { minimumRecallability: options.minimumRecallability }),
        ...(options.policyVersion === undefined ? {} : { policyVersion: options.policyVersion }),
        ...(options.compilerVersion === undefined ? {} : { compilerVersion: options.compilerVersion }),
        now: policy.time,
        ...(options.accessibilityPolicy === undefined ? {} : { accessibilityPolicy: options.accessibilityPolicy }),
      })
      // A previous copy cannot bypass this request's admission or budget decision.
      for (const omission of prepared.manifest.omissions ?? []) {
        for (const ref of omission.sourceRefs) if (ref.startsWith('memory:')) excluded.add(ref)
      }
      if (offered.length) {
        const admitted = new Set(prepared.selectedEpisodes?.map(episode => recallKey(episode.sourceId, episode.diary)))
        for (const episode of offered) {
          const key = recallKey(episode.sourceId, episode.diary)
          if (!admitted.has(key)) excluded.add(key)
        }
      }
      // Scoped preferences and task continuations need a fresh match on a new user turn.
      if (queryMessages.length) {
        const selected = new Set(prepared.selectedItems)
        for (const item of eligibleItems) {
          if ((item.policyVersion === CONVERSATION_PREFERENCE_POLICY || item.policyVersion === TASK_CONTINUATION_POLICY)
            && !selected.has(item)) excluded.add(memorySourceId(item.memoryId))
        }
      }
      if (options.attachPreparedManifest && scope.kind === 'user' && localOwner && prepared.selectedItems.length && !signal.aborted) {
        await ctx.parallel('conscious-ocean/memory-topics', prepared.selectedItems, (item, topic) => {
          topics.set(item, topic)
        }, signal)
      }
    } catch (error: unknown) {
      appendEvent(ctx, agent.session, 'cognition/trace-end', {
        traceId: startEvent.traceId, requestId, status: signal.aborted ? 'cancelled' : 'failed',
        sessionWatermark: sessionWatermark(agent.session),
        coverage: { sourceSnapshot: 'unavailable', candidateDecisions: 'unavailable', finalContext: 'unavailable' },
      })
      throw error
    }
    const active: ActiveTrace = {
      session: agent.session,
      traceId: prepared.trace.traceId,
      requestId,
      turn,
      step,
      excluded,
      manifest: prepared.manifest,
      pendingAttachedManifest: undefined,
      coverage: prepared.trace.coverage,
      startEvent,
      contextEventSeqs: [],
      requestAttempts: [],
      attemptEventSeqs: [],
    }
    put(active)
    signal.addEventListener('abort', () => {
      queueMicrotask(() => {
        const live = current(agent.session, turn, step)
        if (live !== undefined && live.requestAttempts.length === 0) finish(live, 'cancelled')
      })
    }, { once: true })
    try {
      appendBatch(ctx, agent.session, active, prepared.trace.events)
      const attachment = options.attachPreparedManifest === true
        ? createContextManifestAttachment(prepared, topics)
        : undefined
      const decision = await next()
      if (decision.kind === 'reject' || (step === 1 && decision.messages.length === 0)) {
        finish(active, 'rejected_before_dispatch')
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- cancellation can race with the downstream waterfall.
      } else if (attachment !== undefined && !signal.aborted) {
        active.pendingAttachedManifest = attachment.manifest
        active.pendingLocations = { messageId: attachment.message.id, locations: attachment.locations }
        return { ...decision, messages: [...decision.messages, attachment.message] }
      }
      return decision
    } catch (error: unknown) {
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- cancellation can race while downstream pre-step listeners await.
      finish(active, signal.aborted ? 'cancelled' : 'failed')
      throw error
    }
  })
  function recordAttachmentLocations(active: ActiveTrace, seq: SessionSeqType) {
    const pending = active.pendingLocations
    const attached = active.session.eventAt(seq)
    if (!pending || attached?.type !== 'user/message' || attached.data.id !== pending.messageId) return
    try {
      appendPluginRecord(active.session, 'plugin:conscious-ocean/recall-sources', { eventSeq: seq, locations: pending.locations })
      delete active.pendingLocations
    } catch (error: unknown) {
      ctx.logger.warn('conscious-ocean: could not record attachment locations', error)
    }
  }
  const stopSession = ctx.on('session/event', (session, event) => {
    if (event.type === 'assistant/message') {
      const active = current(session, event.data.turn, event.data.step)
      if (active !== undefined) {
        active.assistantEventSeq = event.seq
        active.assistantInterrupted = event.data.interrupted === true
        settleRequestAttempt(active, event.seq, 'assistant/message')
      }
      return
    }
    if (event.type === 'user/message' && event.data.source.kind === 'conscious-ocean-context') {
      const active = byTrace(session, String(event.data.source.traceId))
      if (active !== undefined) {
        active.contextEventSeqs.push(event.seq)
        // Session observers cannot append during publication of the attachment itself.
        queueMicrotask(() => recordAttachmentLocations(active, event.seq))
        if (active.pendingAttachedManifest !== undefined) {
          active.manifest = active.pendingAttachedManifest
          active.pendingAttachedManifest = undefined
        }
      }
      return
    }
    if (event.type === 'assistant/attempt') {
      const active = current(session, event.data.turn, event.data.step)
      if (active !== undefined) {
        active.attemptEventSeq = event.seq
        active.attemptEventSeqs.push(event.seq)
        settleRequestAttempt(active, event.seq, 'assistant/attempt')
      }
      return
    }
    if (event.type === 'step/end') {
      queueMicrotask(() => {
        const active = current(session, event.data.turn, event.data.step)
        if (active !== undefined) finish(active, statusForStep(active))
      })
    }
  })
  const stopAuxiliary = observeAuxiliaryCalls(ctx)
  const stopSections = ctx.on('agent/system-sections', ({ agent, eventSeq, sections }) => {
    appendPluginRecord(agent.session, 'plugin:conscious-ocean/system-sections', { eventSeq, sections })
  })
  const stopDispatch = ctx.on('agent/request-dispatch', position => {
    const { request, agent: { session } } = position
    const active = current(session, position.turn, position.step)
    if (active === undefined) return
    const requestAttempt = position.attempt
    active.requestHeaderSeq = position.headerSeq
    const fragmentIds = new Set(request.messages.flatMap(({ source }) => source?.kind === 'conscious-ocean-context'
      && source.manifestId === active.manifest.manifestId && source.traceId === active.traceId ? source.fragmentIds : []))
    const attached = fragmentIds.size > 0
    const contextEventSeqs = attached ? active.contextEventSeqs.filter(seq => session.surface.nodes.includes(seq)) : []
    const submissionSeq = appendRequestSubmitted(ctx, session, {
      traceId: active.traceId,
      requestId: active.requestId,
      sessionId: session.id,
      agentScope: active.startEvent.agentScope,
      turn: active.turn,
      step: active.step,
      requestAttempt,
      requestKind: active.startEvent.requestKind,
      requestOwner: 'dsh-agent-loop',
      requestHeaderSeq: position.headerSeq,
      contextEventSeqs,
    })
    if (submissionSeq !== undefined) {
      active.requestAttempts.push({ requestAttempt, submissionEventSeq: submissionSeq })
      submissions.set(request, { session, seq: submissionSeq })
      if (attached || active.manifest.fragments.some(fragment => fragment.attached === 'yes')) {
        active.manifest = markManifestSubmitted(active.manifest, fragmentIds)
      }
      try {
        for (const seq of active.contextEventSeqs) recordAttachmentLocations(active, seq)
        appendPluginRecord(session, 'plugin:conscious-ocean/frozen-input', {
          submissionEventSeq: submissionSeq, inputThroughSeq: position.inputThroughSeq,
        })
      } catch (error: unknown) {
        ctx.logger.warn('conscious-ocean: failed to record the frozen input cursor', error)
      }
    }
  })
  const stopAdapter = ctx.on('llm/adapter-input', (request, projection, actual) => {
    const submission = submissions.get(request)
    if (submission === undefined) return
    const images = actual.messages.reduce((sum, msg) => sum + msg.content.filter(block => block.type === 'image').length, 0)
    appendPluginRecord(submission.session, 'plugin:conscious-ocean/adapter-input', {
      submissionEventSeq: submission.seq, projection, ...(images > 0 && { images }),
    })
  })
  const dispose = (): void => {
    stopReplyPreferences()
    stopHistoryBeforeStep()
    stopHistoryBeforeFreeze()
    stopPreStep()
    stopSession()
    stopAuxiliary()
    stopSections()
    stopDispatch()
    stopAdapter()
    if (installedProducers.get(ctx) === dispose) installedProducers.delete(ctx)
  }
  installedProducers.set(ctx, dispose)
  return dispose
}

function settleRequestAttempt(
  active: ActiveTrace,
  settlementEventSeq: SessionSeqType,
  settlementType: 'assistant/message' | 'assistant/attempt',
): void {
  const pending = active.requestAttempts.findLast(attempt => attempt.settlementEventSeq === undefined)
  if (pending === undefined) return
  pending.settlementEventSeq = settlementEventSeq
  pending.settlementType = settlementType
}
