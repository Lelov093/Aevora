/** Session-local catalogue and permission-aware inspection of independent and AgentLoop requests. */
import { z } from 'zod'
import { deriveEventMessage } from '@deepseek-ai/dsh-session/surface'
import type { SessionEvent, SessionId, SessionSeq } from '@deepseek-ai/dsh-session/types'
import { readOceanRequestInput } from './request-input.ts'
import { requestSourceReader, reviewOceanInput } from './request-sources.ts'

const counter = z.int().nonnegative()
const message = z.looseObject({ role: z.string(), content: z.array(z.looseObject({ type: z.string() })),
  id: z.string().optional(), source: z.looseObject({ kind: z.string() }).optional() })
const options = z.object({ provider: z.string(), model: z.string(), messages: z.array(message), system: z.string().optional(),
  maxTokens: counter.optional(), reasoningEffort: z.string().optional(), stop: z.array(z.string()).optional(), temperature: z.number().optional(),
  tools: z.array(z.unknown()).optional(), toolHistory: z.unknown().optional(), purpose: z.string().optional(),
  sessionId: z.string().optional(), inlineImagesOnly: z.literal(true).optional() })
const identity = z.object({ purpose: z.string(), ownerSeq: counter })
const adapter = z.object({ callSeq: counter, changes: options.partial() })
const result = z.object({ callSeq: counter, finish: z.string(), output: z.array(z.unknown()), usage: z.record(z.string(), counter).optional() })
const owners = new Map([
  ['plugin:aevora-control/diary-request', 'diary'], ['plugin:aevora-control/qq-request', 'qq-decision'],
  ['plugin:aevora-control/work-method-request', 'work-method'],
  ['plugin:aevora-control/mission-request', 'mission'],
  ['compaction/start', 'compaction'], ['session/title-llm-request', 'session-title'], ['voice/interruption-request', 'voice-interruption'],
  ['plugin:translator/request', 'translation'],
])
const kind = (e: SessionEvent) => String(e.type)

/** One selectable attempt. An owner-only record proves admission alone. */
export interface OceanCallRow { seq: SessionSeq; purpose: string; evidence: 'submission' | 'owner-record'; turn?: number; step?: number; attempt?: number }

/** @param events - selected Session in durable order.
 * @returns separate calls ordered by admission, including older business records without a dispatch receipt.
 */
export function listOceanCalls(events: readonly SessionEvent[]): OceanCallRow[] {
  const rows: OceanCallRow[] = []
  const linked = new Set<number>()
  for (const e of events) {
    if (e.type === 'cognition/request-submitted') {
      rows.push({ seq: e.seq, purpose: 'main', evidence: 'submission', turn: e.data.turn, step: e.data.step, attempt: e.data.requestAttempt })
    } else if (e.ignorable && kind(e) === 'plugin:conscious-ocean/call') {
      const data = identity.safeParse(e.data).data
      if (data && data.ownerSeq < e.seq) {
        rows.push({ seq: e.seq, purpose: data.purpose, evidence: 'submission' })
        linked.add(data.ownerSeq)
      }
    } else {
      const purpose = owners.get(kind(e))
      if (purpose) rows.push({ seq: e.seq, purpose, evidence: 'owner-record' })
    }
  }
  return rows.filter(row => row.evidence !== 'owner-record' || !linked.has(row.seq))
}

function diaryRequestWithheld(events: readonly SessionEvent[], owner: SessionEvent | undefined, complete: boolean) {
  const data = z.object({ id: z.string(), key: z.string() }).safeParse(owner?.data).data
  if (!complete || !data) return true
  let key: unknown
  try { key = JSON.parse(data.key) } catch { return true }
  const ids = new Set([data.id])
  if (Array.isArray(key) && typeof key[0] === 'number' && typeof key[1] === 'number') {
    for (const e of events) {
      if (!['plugin:aevora-control/private-diary', 'plugin:aevora-control/diary-page'].includes(kind(e))) continue
      const page = z.object({ id: z.string(), readSeq: counter, followup: z.unknown().optional() }).safeParse(e.data).data
      if (page && !page.followup && page.readSeq === key[0]) ids.add(page.id)
    }
  }
  const latest = new Map<string, { enabled: boolean; revision: number }>()
  for (const e of events) {
    if (kind(e) !== 'plugin:aevora-control/diary-context-choice') continue
    const choice = z.object({ id: z.string(), enabled: z.boolean(), revision: counter }).safeParse(e.data).data
    if (!choice) return true
    if (ids.has(choice.id) && choice.revision > (latest.get(choice.id)?.revision ?? 0)) latest.set(choice.id, choice)
  }
  return [...latest.values()].some(choice => !choice.enabled)
}

function ownerEvidence(event: SessionEvent, purpose: string, events: readonly SessionEvent[], complete: boolean) {
  if (purpose === 'diary' && diaryRequestWithheld(events, event, complete)) return { status: 'withheld' }
  if (purpose === 'diary' || purpose === 'qq-decision') {
    return z.object({ provider: z.string(), model: z.string(), input: z.string(), effort: z.string().optional(),
      maxTokens: counter.optional(), outputLimit: counter.optional() }).safeParse(event.data).data
  }
  if (purpose === 'mission') return z.object({ config: options.omit({ messages: true }), messages: z.array(message),
    id: z.string(), run: z.string() }).safeParse(event.data).data
  if (purpose === 'work-method') return z.object({ config: options.omit({ messages: true }), messages: z.array(message),
    selected: z.array(counter).min(2).max(6) }).safeParse(event.data).data
  if (purpose === 'session-title') return z.object({ messageSeqs: z.array(counter), system: z.string(), messages: z.array(message),
    route: z.object({ provider: z.string(), model: z.string() }), maxTokens: counter }).safeParse(event.data).data
  if (purpose === 'voice-interruption') return z.object({ system: z.string(), context: z.string(), model: z.string(), provider: z.string() }).safeParse(event.data).data
  if (purpose === 'compaction') {
    const id = z.object({ compactionId: z.string() }).safeParse(event.data).data?.compactionId
    if (!id) return
    for (const e of events) {
      if (e.seq <= event.seq || kind(e) !== 'compaction/summary') continue
      const summary = z.object({ compactionId: z.literal(id), llmStreamCall: z.literal(true), provider: z.string(), model: z.string(),
        shadowedSeqs: z.array(counter), usage: z.record(z.string(), counter).optional() }).safeParse(e.data).data
      if (summary) return { ...summary, summarySeq: e.seq }
    }
  }
}

function mainSettlement(events: readonly SessionEvent[], submission: Extract<SessionEvent, { type: 'cognition/request-submitted' }>) {
  const trace = events.find(e => e.type === 'cognition/trace-end' && e.data.traceId === submission.data.traceId)
  if (trace?.type === 'cognition/trace-end' && trace.data.requestAttempts) {
    const seq = trace.data.requestAttempts.find(a => a.submissionEventSeq === submission.seq)?.settlementEventSeq
    return seq === undefined ? undefined : events.find(e => e.seq === seq)
  }
  // After an interrupted write the assistant record can be durable before the trace summary.
  let previous = Number(submission.seq)
  for (let i = events.indexOf(submission) + 1; i < events.length; i++) {
    const e = events[i]!
    if (e.seq !== ++previous) break
    switch (e.type) {
      case 'assistant/message': case 'assistant/attempt':
        return e.data.turn === submission.data.turn && e.data.step === submission.data.step ? e : undefined
      case 'cognition/request-submitted': case 'cognition/trace-start': case 'cognition/trace-end':
      case 'step/start': case 'step/end': case 'turn/start': case 'turn/end':
        return undefined
    }
  }
  return undefined
}

/** @param sessionId - selected Session.
 * @param events - durable window including any later permission changes.
 * @param seq - row chosen from the call catalogue.
 * @param complete - whether the current permission history is present.
 * @returns ordered admitted and local adapter inputs, and the observed result.
 */
export function readOceanCall(sessionId: SessionId, events: readonly SessionEvent[], seq: SessionSeq, complete: boolean) {
  const event = events.find(e => e.seq === seq)
  if (!event) return { status: 'unavailable' } as const
  if (event.type === 'cognition/trace-start') return { status: 'packing' } as const
  const inspect = requestSourceReader(sessionId, events, complete)
  if (event.type === 'cognition/request-submitted') {
    const read = reviewOceanInput(readOceanRequestInput(sessionId, events, seq), inspect)
    if (read.status === 'unavailable') return read
    const end = mainSettlement(events, event)
    const receipt = end?.type === 'assistant/message' ? { eventSeq: end.seq, finish: end.data.interrupted ? 'interrupted' : 'message', output: end.data.message.content, usage: end.data.usage }
      : end?.type === 'assistant/attempt' ? { eventSeq: end.seq, finish: 'attempt', stream: end.data.stream } : { finish: 'unknown' }
    return { ...read, purpose: 'main', result: receipt }
  }
  if (kind(event) !== 'plugin:conscious-ocean/call' || !event.ignorable) {
    const purpose = owners.get(kind(event))
    return purpose ? { status: 'owner-record', purpose, eventSeq: seq, evidence: ownerEvidence(event, purpose, events, complete) } as const : { status: 'unavailable' } as const
  }
  const call = identity.extend({ input: options }).safeParse(event.data).data
  if (!call || call.ownerSeq >= seq || call.input.sessionId && call.input.sessionId !== sessionId) return { status: 'unavailable' } as const
  const durable = new Map<string, { eventSeq: SessionSeq; message: NonNullable<ReturnType<typeof deriveEventMessage>> }>()
  const adapters: { eventSeq: SessionSeq; input: z.infer<typeof options> }[] = []
  const results: { eventSeq: SessionSeq; data: z.infer<typeof result> }[] = []
  let invalid = false
  let ownerFound = false
  for (const e of events) {
    if (e.seq < seq) {
      if (e.seq === call.ownerSeq && owners.get(kind(e)) === call.purpose) ownerFound = true
      const m = deriveEventMessage(e)
      if (m) durable.set(m.id, { eventSeq: e.seq, message: m })
    } else if (e.ignorable && e.seq > seq && kind(e).startsWith('plugin:conscious-ocean/call-')
      && z.object({ callSeq: z.literal(Number(seq)) }).safeParse(e.data).success) {
      if (kind(e) === 'plugin:conscious-ocean/call-adapter') {
        const data = adapter.safeParse(e.data).data
        if (data) adapters.push({ eventSeq: e.seq, input: { ...call.input, ...data.changes } as typeof call.input })
        else invalid = true
      } else if (kind(e) === 'plugin:conscious-ocean/call-result') {
        const data = result.safeParse(e.data).data
        if (data) results.push({ eventSeq: e.seq, data })
        else invalid = true
      }
    }
  }
  if (!ownerFound || invalid || results.length > 1) return { status: 'unavailable' } as const
  const hideDiary = call.purpose === 'diary' && diaryRequestWithheld(events, events.find(e => e.seq === call.ownerSeq), complete)
  let withheld = hideDiary
  const review = (input: typeof call.input) => ({ ...input, messages: input.messages.map(m => {
    if (hideDiary) return { role: m.role, status: 'withheld', content: [] }
    const origin = m.id && durable.get(m.id)
    if (origin) {
      const checked = inspect(origin)
      if (checked.sources.some(s => s.status === 'withheld')) {
        withheld = true
        return { eventSeq: origin.eventSeq, role: m.role, content: checked.message.content, sources: checked.sources }
      }
      return { ...m, eventSeq: origin.eventSeq, sources: checked.sources }
    }
    if (m.source && ['conscious-ocean-context', 'compact-checkpoint'].includes(m.source.kind)) {
      withheld = true
      return { role: m.role, content: [], status: 'withheld' }
    }
    return { ...m, ownerSeq: call.ownerSeq }
  }) })
  const input = review(call.input)
  const adapterInputs = adapters.map(a => ({ eventSeq: a.eventSeq, input: review(a.input) }))
  const outcome = results[0]
  return { status: 'recorded', purpose: call.purpose, ownerSeq: call.ownerSeq, input, adapter: adapterInputs,
    result: outcome ? { eventSeq: outcome.eventSeq, finish: outcome.data.finish, usage: outcome.data.usage,
      ...(withheld ? { status: 'withheld' } : { output: outcome.data.output }) } : { finish: 'unknown' } } as const
}
