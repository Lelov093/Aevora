/** Historical AgentLoop and local adapter inputs for one recorded submission. */
import { z } from 'zod'
import { projectFilesToText, projectImagesForTextModel, projectToolUpdates } from '@deepseek-ai/dsh-llm/content'
import type { LlmCallConfig, Message, ToolHistory, ToolSchema } from '@deepseek-ai/dsh-llm'
import { deriveEventMessage, foldSurface, ToolHistoryProjection } from '@deepseek-ai/dsh-session/surface'
import { currentSessionMessageProjections } from '@deepseek-ai/dsh-session-format-catalog/message-projections'
import type { SessionEvent, SessionId, SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { CognitionRequestSubmittedEvent } from './session-events.ts'
import { historyExclusionSchema, type HistoryExclusion } from './recall-layout.ts'

const receiptSchema = z.object({
  submissionEventSeq: z.number().int().nonnegative(),
  projection: z.object({
    toolUpdate: z.enum(['in-history', 'addition-only']).optional(),
    imagesAsText: z.boolean(),
    filePaths: z.array(z.string().nullable()),
    strippedReplayProviders: z.array(z.string()),
    inlineImagesOnly: z.literal(true).optional(),
  }).strict(),
}).strict()

/** One ordered model message and the Session surface node from which it derives. */
export interface OceanInputMessage {
  readonly eventSeq: SessionSeq
  readonly message: Message
}

/** Input under the recorded request header, before or after local adapter projection. */
export interface OceanRequestEnvelope {
  readonly messages: readonly OceanInputMessage[]
  readonly config: LlmCallConfig
  readonly tools?: readonly ToolSchema[]
  readonly toolHistory: ToolHistory
  readonly inlineImagesOnly?: true
}

/** An old submission prefix is an estimate. Only a recorded freeze cursor identifies the exact input. */
export type OceanRequestInput =
  | { readonly status: 'unavailable'; readonly reason: 'submission' | 'incomplete-prefix' | 'identity' | 'header' | 'surface' }
  | {
    readonly status: 'frozen' | 'legacy-submission-prefix'
    readonly submission: CognitionRequestSubmittedEvent
    readonly submissionEventSeq: SessionSeq
    readonly headerEventSeq: SessionSeq
    readonly input: OceanRequestEnvelope
    readonly historyExclusions?: readonly HistoryExclusion[]
    readonly adapter: { readonly status: 'unobserved' | 'invalid-receipt' }
      | { readonly status: 'observed'; readonly eventSeq: SessionSeq; readonly input: OceanRequestEnvelope }
  }

function adapterInput(input: OceanRequestEnvelope, projection: z.infer<typeof receiptSchema>['projection']): OceanRequestEnvelope {
  // Route projections preserve message order and copy changed messages by spreading the original.
  const sourceSeq = Symbol('input event sequence')
  let paths = 0
  const messages = projectFilesToText(input.messages.map(({ eventSeq, message }) => ({ ...message, [sourceSeq]: eventSeq })), () => {
    if (paths >= projection.filePaths.length) throw new Error('Missing recorded file path')
    return projection.filePaths[paths++] ?? undefined
  })
  if (paths !== projection.filePaths.length) throw new Error('Unexpected recorded file path')
  const projected = projectToolUpdates(projection.imagesAsText ? projectImagesForTextModel(messages) : messages,
    input.tools, projection.toolUpdate, input.toolHistory)
  const stripped = new Set(projection.strippedReplayProviders)
  return {
    config: input.config,
    toolHistory: input.toolHistory,
    ...projected.tools === undefined ? {} : { tools: projected.tools },
    ...projection.inlineImagesOnly ? { inlineImagesOnly: true } : {},
    messages: projected.messages.map(entry => {
      if (entry.id === undefined || !(sourceSeq in entry)) throw new Error('Missing projected message reference')
      const { [sourceSeq]: eventSeq, ...message } = entry as Message & { [sourceSeq]: SessionSeq }
      if (message.role === 'assistant' && message.source.replayState !== undefined && stripped.has(message.source.provider)) {
        const { provider, model } = message.source
        return { eventSeq, message: { ...message, source: { kind: 'model', provider, model } } }
      }
      return { eventSeq, message }
    }),
  }
}

function recordsFor(events: readonly SessionEvent[], seq: SessionSeq, type: string) {
  return events.filter(event => {
    if (event.seq <= seq || event.ignorable !== true || String(event.type) !== type) return false
    const data: unknown = event.data
    return typeof data === 'object' && data !== null && 'submissionEventSeq' in data && data.submissionEventSeq === seq
  })
}

function readAdapter(events: readonly SessionEvent[], seq: SessionSeq, input: OceanRequestEnvelope) {
  const receipts = recordsFor(events, seq, 'plugin:conscious-ocean/adapter-input')
  const event = receipts[0]
  if (!event) return { status: 'unobserved' } as const
  const record = receiptSchema.safeParse(event.data)
  if (receipts.length !== 1 || !record.success) return { status: 'invalid-receipt' } as const
  try {
    return { status: 'observed', eventSeq: event.seq, input: adapterInput(input, record.data.projection) } as const
  } catch {
    return { status: 'invalid-receipt' } as const
  }
}

/**
 * Read a historical attempt from an already loaded Session window. No model, tools or filesystem are consulted.
 * @param sessionId - owner of this event window.
 * @param events - durable events in ascending Session order.
 * @param seq - exact cognition/request-submitted sequence to inspect.
 * @returns ordered inputs with their historical references, or the missing evidence.
 */
export function readOceanRequestInput(sessionId: SessionId, events: readonly SessionEvent[], seq: SessionSeq): OceanRequestInput {
  const submitted = events.find(event => event.seq === seq)
  if (submitted?.type !== 'cognition/request-submitted') return { status: 'unavailable', reason: 'submission' }
  const data = submitted.data
  if (data.sessionId !== sessionId) return { status: 'unavailable', reason: 'identity' }
  const freezes = recordsFor(events, seq, 'plugin:conscious-ocean/frozen-input')
  const cursor = z.object({ inputThroughSeq: z.number().int().nonnegative() }).safeParse(freezes[0]?.data)
  if (freezes.length > 1 || (freezes.length === 1 && !cursor.success)) return { status: 'unavailable', reason: 'incomplete-prefix' }
  const through = cursor.data?.inputThroughSeq ?? seq - 1
  if (!Number.isSafeInteger(through) || through < 0 || through >= seq || events[seq] !== submitted) {
    return { status: 'unavailable', reason: 'incomplete-prefix' }
  }
  const prefix = events.slice(0, through + 1)
  if (prefix.some((event, index) => event.seq !== index)) return { status: 'unavailable', reason: 'incomplete-prefix' }
  const start = prefix.findLast(event => event.type === 'cognition/trace-start' && event.data.traceId === data.traceId)
  const step = prefix.findLast(event => event.type === 'step/start' || event.type === 'step/end')
  if (start?.type !== 'cognition/trace-start') return { status:'unavailable', reason:'incomplete-prefix' }
  if (start.data.sessionId !== sessionId || start.data.requestId !== data.requestId
    || start.data.turn !== data.turn || start.data.step !== data.step || start.data.agentScope !== data.agentScope
    || start.data.requestKind !== data.requestKind) {
    return { status: 'unavailable', reason: 'identity' }
  }
  if (!step) return { status:'unavailable', reason:'incomplete-prefix' }
  if (step.type !== 'step/start' || step.data.turn !== data.turn || step.data.step !== data.step) {
    return { status:'unavailable', reason:'identity' }
  }
  const failures = prefix.slice(step.seq + 1).filter(event => event.type === 'assistant/attempt'
    && event.data.turn === data.turn && event.data.step === data.step)
  if (data.requestAttempt !== failures.length + 1) return { status: 'unavailable', reason: 'identity' }
  const header = prefix.findLast(event => event.type === 'request/header')
  if (!header || (data.requestHeaderSeq !== undefined && header.seq !== data.requestHeaderSeq)) {
    return { status: 'unavailable', reason: 'header' }
  }
  let input: OceanRequestEnvelope
  const historyExclusions: HistoryExclusion[] = []
  try {
    const surface = foldSurface(prefix, currentSessionMessageProjections)
    const history = new ToolHistoryProjection()
    const replacements = new Map(surface.replacements.map(op => [Number(op.seq), op]))
    for (const event of prefix) {
      history.apply(event)
      if (event.ignorable !== true || String(event.type) !== 'plugin:conscious-ocean/history-exclusion') continue
      const exclusion = historyExclusionSchema.safeParse(event.data).data
      const op = exclusion && replacements.get(exclusion.replacementSeq)
      if (exclusion && op && op.seq < event.seq && op.start === exclusion.originalSeq && op.end === exclusion.originalSeq) {
        historyExclusions.push(exclusion)
      }
    }
    input = {
      config: header.data.header.config,
      ...header.data.header.tools === undefined ? {} : { tools: header.data.header.tools },
      toolHistory: history.snapshot(),
      messages: surface.nodes.flatMap(eventSeq => {
        const message = deriveEventMessage(prefix[eventSeq]!, surface.projectedMessages)
        return message === null ? [] : [{ eventSeq, message }]
      }),
    }
  } catch {
    return { status: 'unavailable', reason: 'surface' }
  }
  return {
    status: cursor.success ? 'frozen' : 'legacy-submission-prefix',
    submission: data, submissionEventSeq: seq, headerEventSeq: header.seq, input,
    ...(historyExclusions.length ? { historyExclusions } : {}),
    adapter: cursor.success ? readAdapter(events, seq, input) : { status: 'unobserved' },
  }
}
