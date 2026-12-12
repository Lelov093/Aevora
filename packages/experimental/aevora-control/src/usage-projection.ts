/** Session projection of compact, content-free attempt receipts. Only owner-requested reports expose the rows. */
import { lastAssistantStreamChunk, runFirstVisibleTime } from '@deepseek-ai/dsh-llm'
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { z } from 'zod'
import type { UsageAttempt, UsageKind, VoiceReceipt } from './usage-types.ts'

const count = z.int().nonnegative()
const unit = z.number().nonnegative()
const phase = z.enum(['completed', 'failed', 'cancelled'])
const code = z.string().regex(/^[\w.\-/]{1,120}$/u)
const tokenSample = z.object({ inputTokens: count, outputTokens: count, cacheReadTokens: count.optional(),
  cacheWriteTokens: count.optional(), reasoningTokens: count.optional(), totalTokens: count.optional() })
const playback = z.object({ observation: z.object({
  batchId: z.string(), requestId: z.string(), sequence: count, outcome: z.enum(['done', 'stopped']).nullable(),
  step: count.nullable(), attempt: count.nullable(), usage: z.object({
    inputTokens: count.nullable(), outputTokens: count.nullable(), characters: count.nullable(),
  }),
}) })
const search = z.object({ attemptId: z.uuid(), callId: z.string().nullable(), queryIndex: count, startedAt: count, durationMs: count,
  provider: z.string(), status: phase, reason: z.string().nullable(), credits: unit.nullable() })
/** Only measured counters and identifiers can enter the Session. */
export const voiceReceipt: z.ZodType<VoiceReceipt> = z.strictObject({
  kind: z.enum(['asr', 'tts']), operation: code, tasks: z.int().positive(), userSeq: count.nullable(), provider: code.nullable(),
  status: phase, reason: code.nullable(), durationMs: count.nullable(), audioSeconds: unit.nullable(), characters: count.nullable(),
  input: count.nullable(), output: count.nullable(),
})
declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    /** Per-query provider observation without the query, URLs or results. */
    'plugin:aevora-control/search-usage': z.infer<typeof search>
    /** A local voice task or a final playback batch, without recorded media. */
    'plugin:aevora-control/voice-usage': VoiceReceipt
  }
}

const rowSchema: z.ZodType<UsageAttempt> = z.object({
  seq: count, resultSeq: count.nullable(), at: count, turn: count.nullable(), step: count.nullable(),
  attempt: count, operation: z.string(), purpose: z.string(), kind: z.enum(['model', 'vision', 'search', 'asr', 'tts']),
  provider: z.string().nullable(), model: z.string().nullable(), status: phase.or(z.literal('unknown')), reason: z.string().nullable(),
  firstMs: count.nullable(), durationMs: count.nullable(), count: count.nullable(), input: count.nullable(), output: count.nullable(),
  tokens: count.nullable(), images: count.nullable(), credits: unit.nullable(), audioSeconds: unit.nullable(), characters: count.nullable(),
  fee: z.null(),
})
const child = z.object({ childId: z.string().transform(SessionId), childCreatedAt: count,
  mode: z.enum(['continuable', 'one-shot', 'unknown', 'external']), label: z.string().default('') })
const stateSchema = z.object({
  inherited: count, turn: count.nullable(), step: count.nullable(), model: z.string().nullable(), provider: z.string().nullable(),
  children: z.array(child), rows: z.array(rowSchema), localSteps: count, incomplete: z.boolean(), companion: z.boolean(),
  searchIds: z.array(z.string()),
  lastUser: z.object({ seq: count, turn: count.nullable(), request: z.string().nullable() }).nullable(),
  searches: z.array(z.object({ id: z.string(), seq: count, turn: count, step: count, observed: z.boolean() })),
  unverifiedSearches: count,
})
type State = z.infer<typeof stateSchema>
const auxiliary = z.object({ purpose: z.string(), ownerSeq: count, input: z.object({ model: z.string(), provider: z.string() }) })
const auxiliaryAdapter = z.object({ callSeq: count, changes: z.object({ provider: z.string().optional(), model: z.string().optional() }) })
const auxiliaryEnd = z.object({ callSeq: count, finish: z.string(), usage: tokenSample.optional(),
  firstTextAt: count.optional(), failureCode: z.string().optional() })
const imageReceipt = z.object({ submissionEventSeq: count, images: count.optional() })
const retry = z.object({ turn: count, step: count, failure: z.object({ code: z.string() }) })
const qq = z.object({ id: z.string(), turn: count, media: z.object({ speech: z.object({
  provider: z.string(), usage: z.object({ inputTokens: count.nullable(), outputTokens: count.nullable(), characters: count.nullable() }),
}) }) })

function initial(state: State, event: SessionEvent, kind: UsageKind, operation: string, purpose: string): UsageAttempt {
  return { seq: event.seq, resultSeq: null, at: event.time, turn: state.turn, step: state.step, attempt: 1,
    kind, purpose, operation, provider: null, model: null, status: 'unknown', reason: null,
    firstMs: null, durationMs: null, count: 1, input: null, output: null, tokens: null,
    images: null, credits: null, audioSeconds: null, characters: null, fee: null }
}
const elapsed = (start: number, end: number | undefined) => end !== undefined && end >= start ? end - start : null
const reasonCode = (raw: string | null) => code.safeParse(raw).data ?? null

function counters(sample: z.infer<typeof tokenSample> | undefined) {
  if (!sample) return {}
  const { inputTokens, outputTokens, cacheReadTokens: read, cacheWriteTokens: write, totalTokens, reasoningTokens } = sample
  const known = inputTokens + outputTokens + (read ?? 0) + (write ?? 0)
  const complete = read !== undefined && write !== undefined
  if (!Number.isSafeInteger(known) || known < 0 || (reasoningTokens ?? 0) > outputTokens
    || (totalTokens !== undefined && (totalTokens < known || complete && totalTokens !== known))) return {}
  const tokens = totalTokens ?? (complete ? known : null)
  return { tokens, input: tokens === null ? inputTokens : tokens - outputTokens, output: outputTokens }
}

function put(state: State, row: UsageAttempt, prior?: UsageAttempt): State {
  const rows = state.rows.slice()
  if (prior) rows[rows.lastIndexOf(prior)] = row
  else rows.push(row)
  return { ...state, rows }
}

function modelEnd(state: State, event: SessionEvent<'assistant/message' | 'assistant/attempt'>): State {
  const { turn, step, stream } = event.data
  const pending = state.rows.findLast(r => r.purpose === 'main' && r.turn === turn && r.step === step && r.resultSeq === null)
  const row = pending ?? { ...initial(state, event, 'model', turn + '/' + step, 'main'), turn, step,
    attempt: 1 + (state.rows.findLast(r => r.purpose === 'main' && r.turn === turn && r.step === step)?.attempt ?? 0),
    model: state.model, provider: state.provider }
  const message = event.type === 'assistant/message' ? event.data : undefined
  const end = lastAssistantStreamChunk(stream, 'finish')?.reason
  const cancelled = end?.kind === 'aborted' || message?.interrupted
  const failure = end?.kind === 'error' || end?.kind === 'aborted' ? reasonCode(end.failure.code) : null
  let first: number | undefined
  for (const record of stream) {
    if (record.type === 'text-chunks') first = runFirstVisibleTime(record)
    else if (record.type === 'chunk' && record.chunk.type === 'text-delta' && record.chunk.text.trim()) first = record.time
    if (first !== undefined) break
  }
  return put(state, { ...row, resultSeq: event.seq, provider: message?.message.source?.provider ?? row.provider,
    model: message?.message.source?.model ?? row.model, status: cancelled ? 'cancelled' : !message || end?.kind === 'error' ? 'failed' : 'completed',
    reason: failure, durationMs: pending ? elapsed(row.at, event.time) : null,
    firstMs: pending && first !== undefined && first <= event.time ? elapsed(row.at, first) : null,
    ...counters(message?.usage ?? lastAssistantStreamChunk(stream, 'usage')?.usage) }, pending)
}

function observation(state: State, event: SessionEvent, value: VoiceReceipt, turn: number | null) {
  const prior = state.rows.findLast(r => r.kind === value.kind && r.operation === value.operation)
  if (prior && prior.purpose !== 'playback') return state
  return put(state, { ...initial(state, event, value.kind, value.operation, 'voice'), turn, step: prior?.step ?? null,
    resultSeq: event.seq, count: value.tasks, status: value.status, reason: value.reason, provider: value.provider,
    input: value.input, output: value.output, audioSeconds: value.audioSeconds, characters: value.characters,
    durationMs: value.durationMs, at: prior?.at ?? event.time }, prior)
}

function extra(state: State, event: SessionEvent): State {
  const invalid = () => state.incomplete ? state : { ...state, incomplete: true }
  switch (String(event.type)) {
    case 'plugin:aevora-identity/companion-chat': return { ...state, companion: true }
    case 'subagent/catalog': {
      const data = child.safeParse(event.data).data
      if (!data) return invalid()
      return state.children.some(c => c.childId === data.childId) ? state : { ...state, children: [...state.children, data] }
    }
    case 'llm/retry': {
      const data = retry.safeParse(event.data).data
      if (!data) return invalid()
      const row = state.rows.findLast(r => r.purpose === 'main' && r.turn === data.turn && r.step === data.step)
      return row ? put(state, { ...row, status: 'failed', reason: reasonCode(data.failure.code),
        resultSeq: row.resultSeq ?? event.seq, durationMs: row.durationMs ?? elapsed(row.at, event.time) }, row) : invalid()
    }
    case 'plugin:conscious-ocean/adapter-input': {
      const data = imageReceipt.safeParse(event.data).data
      if (!data) return invalid()
      if (!data.images) return state
      const row = state.rows.findLast(r => r.seq === data.submissionEventSeq && r.purpose === 'main')
      return row ? put(state, { ...row, kind: 'vision', images: data.images }, row) : invalid()
    }
    case 'plugin:conscious-ocean/call': {
      const data = auxiliary.safeParse(event.data).data
      if (!data || data.ownerSeq >= event.seq) return invalid()
      const operation = '#' + data.ownerSeq
      const last = state.rows.findLast(r => r.operation === operation && r.purpose === data.purpose)
      return put(state, { ...initial(state, event, 'model', operation, data.purpose), ...data.input, attempt: (last?.attempt ?? 0) + 1 })
    }
    case 'plugin:conscious-ocean/call-adapter': {
      const data = auxiliaryAdapter.safeParse(event.data).data
      const row = data && state.rows.findLast(r => r.seq === data.callSeq && r.kind === 'model' && r.purpose !== 'main')
      if (!data || !row) return invalid()
      return put(state, { ...row, provider: data.changes.provider ?? row.provider, model: data.changes.model ?? row.model }, row)
    }
    case 'plugin:conscious-ocean/call-result': {
      const data = auxiliaryEnd.safeParse(event.data).data
      const row = data && state.rows.findLast(r => r.seq === data.callSeq && r.kind === 'model' && r.purpose !== 'main')
      if (!data || !row) return invalid()
      if (row.resultSeq !== null) return state
      const status = data.finish === 'aborted' ? 'cancelled' : data.finish === 'error' ? 'failed'
        : ['stop', 'tool-calls', 'max-tokens'].includes(data.finish) ? 'completed' : 'unknown'
      return put(state, { ...row, ...counters(data.usage), resultSeq: event.seq, status,
        reason: reasonCode(data.failureCode ?? null),
        firstMs: data.firstTextAt !== undefined && data.firstTextAt <= event.time ? elapsed(row.at, data.firstTextAt) : null,
        durationMs: elapsed(row.at, event.time) }, row)
    }
    case 'plugin:aevora-control/search-usage': {
      const data = search.safeParse(event.data).data
      if (!data) return invalid()
      if (state.searchIds.includes(data.attemptId)) return state
      const call = data.callId === null ? undefined : state.searches.findLast(c => c.id === data.callId)
      const operation = (call ? '#' + call.seq : '#' + event.seq) + '/' + (data.queryIndex + 1)
      const prior = state.rows.findLast(r => r.kind === 'search' && r.operation === operation)
      const next = { ...state, searchIds: [...state.searchIds, data.attemptId],
        searches: call && !call.observed ? state.searches.map(c => c === call ? { ...c, observed: true } : c) : state.searches }
      return put(next, { ...initial(state, event, 'search', operation, data.callId ? 'web_search' : 'reading'),
        attempt: (prior?.attempt ?? 0) + 1, turn: call?.turn ?? null, step: call?.step ?? null,
        provider: data.provider, at: data.startedAt, durationMs: data.durationMs, status: data.status,
        credits: data.credits, reason: reasonCode(data.reason), resultSeq: event.seq })
    }
    case 'voice/playback-observation': {
      const data = playback.safeParse(event.data).data?.observation
      if (!data) return invalid()
      const old = state.rows.findLast(r => r.kind === 'tts' && r.operation === data.batchId)
      if (old && (old.resultSeq !== null || old.purpose !== 'playback')) return state
      const row = old ?? initial(state, event, 'tts', data.batchId, 'playback')
      return put(state, { ...row, step: data.step, count: null,
        turn: state.lastUser?.request === data.requestId ? state.lastUser.turn : old?.turn ?? null,
        input: data.usage.inputTokens, output: data.usage.outputTokens, characters: data.usage.characters,
        resultSeq: data.outcome ? event.seq : null, status: data.outcome === 'done' ? 'completed' : data.outcome ? 'cancelled' : 'unknown' }, old)
    }
    case 'plugin:aevora-control/voice-usage': {
      const data = voiceReceipt.safeParse(event.data).data
      if (!data) return invalid()
      return observation(state, event, data, state.lastUser?.seq === data.userSeq ? state.lastUser.turn : null)
    }
    case 'plugin:aevora-control/qq-owner-media-delivery': {
      const data = qq.safeParse(event.data).data
      if (!data) return state
      const { provider, usage } = data.media.speech
      return observation(state, event, { kind: 'tts', provider, operation: data.id, userSeq: null, tasks: 1,
        status: 'completed', reason: null, input: usage.inputTokens, output: usage.outputTokens, characters: usage.characters,
        audioSeconds: null, durationMs: null }, data.turn)
    }
    default: return state // Other plugins own unrelated Session records.
  }
}

/** Host-only receipt rows for explicit inspection. No messages, audio or image bytes enter checkpoints. */
export const usageProjection: ProjectionDefinition<'aevora-control/usage', State> = {
  key: 'aevora-control/usage', stateVersion: 1, stateSchema,
  init: (_header, inherited) => ({ inherited, turn: null, step: null, model: null, provider: null,
    rows: [], children: [], localSteps: 0, lastUser: null, searches: [], searchIds: [], unverifiedSearches: 0, incomplete: false, companion: false }),
  apply(state, event) {
    if (event.seq < state.inherited) return state
    switch (event.type) {
      case 'turn/start': return { ...state, turn: event.data.turn, step: null }
      case 'step/start': return { ...state, step: event.data.step }
      case 'step/end': return { ...state, step: null }
      case 'turn/end': return { ...state, turn: null, step: null, searches: [],
        unverifiedSearches: state.unverifiedSearches + state.searches.filter(c => !c.observed).length }
      case 'user/message': {
        const source = event.data.source
        if (source.kind !== 'user') return state
        return { ...state, lastUser: { seq: event.seq, turn: state.turn, request: 'rpcId' in source && typeof source.rpcId === 'string' ? source.rpcId : null } }
      }
      case 'request/header': {
        const { provider, model } = event.data.header.config
        return { ...state, provider, model }
      }
      case 'cognition/request-submitted': {
        const { turn, step, requestAttempt } = event.data
        return put(state, { ...initial(state, event, 'model', turn + '/' + step, 'main'),
          turn, step, attempt: requestAttempt, model: state.model, provider: state.provider })
      }
      case 'assistant/message': case 'assistant/attempt': return modelEnd(state, event)
      case 'tool/call': {
        const { name, callId, turn, step } = event.data
        if (name !== 'web_search') return state
        return { ...state, searches: [...state.searches, { id: callId, turn, step, seq: event.seq, observed: false }] }
      }
      case 'tool/result': {
        const call = state.searches.find(c => c.id === event.data.message.toolCallId)
        if (!call) return { ...state, localSteps: state.localSteps + 1 }
        return { ...state, searches: state.searches.filter(c => c !== call), unverifiedSearches: state.unverifiedSearches + (call.observed ? 0 : 1) }
      }
      default: return extra(state, event)
    }
  },
}
