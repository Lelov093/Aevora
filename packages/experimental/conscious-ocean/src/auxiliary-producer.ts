/** Record explicitly owned independent LLM streams alongside their business records. */
import { deepEqualJson } from '@deepseek-ai/dsh-util-values'
import type { Context } from '@deepseek-ai/cordis'
import { auxiliaryCallOwner, BlockAssembler, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { appendPluginRecord, type Session, type SessionSeq } from '@deepseek-ai/dsh-session'

/** @param ctx - Host containing the Session writers and LLM waterfall.
 * @returns disposer for both observers.
 */
export function observeAuxiliaryCalls(ctx: Context): () => void {
  const calls = new WeakMap<GenerateOptions, { session: Session; seq: SessionSeq; input: Omit<GenerateOptions, 'signal'> }>()
  const stopAdapter = ctx.on('llm/adapter-input', (request, _projection, actual) => {
    const call = calls.get(request)
    if (!call) return
    const { signal: _signal, ...fields } = actual
    const changes = Object.fromEntries(Object.entries(fields).filter(([key, value]) => !deepEqualJson(value, Reflect.get(call.input, key))))
    appendPluginRecord(call.session, 'plugin:conscious-ocean/call-adapter', { callSeq: call.seq, changes: structuredClone(changes) })
  })
  const stopCalls = ctx.on('llm/stream', (request, next) => {
    const owner = auxiliaryCallOwner(request)
    if (!owner) return next()
    const session = ctx.get('sessions')?.get(owner.sessionId)
    if (!session) return next()
    const { signal, ...fields } = request
    async function* observe(session: Session, purpose: string, ownerSeq: number): AsyncGenerator<StreamChunk> {
      let seq: SessionSeq
      try {
        const input = structuredClone(fields)
        seq = appendPluginRecord(session, 'plugin:conscious-ocean/call', { purpose, ownerSeq, input })
        calls.set(request, { session, seq, input })
      } catch (error) {
        ctx.logger.warn('conscious-ocean: independent call could not be recorded', error)
        yield* next()
        return
      }
      const assembled = new BlockAssembler()
      let firstTextAt: number | undefined
      let finished = false
      const settle = (finish: string, code?: string): void => {
        finished = true
        try {
          appendPluginRecord(session, 'plugin:conscious-ocean/call-result', { callSeq: seq, finish,
            output: assembled.blocks(), ...(assembled.usage && { usage: assembled.usage }),
            ...(code && /^[\w.\-/]{1,120}$/u.test(code) && { failureCode: code }),
            ...(firstTextAt !== undefined && { firstTextAt }) })
        } catch (error) { ctx.logger.warn('conscious-ocean: independent result could not be recorded', error) }
      }
      try {
        for await (const chunk of next()) {
          if (chunk.type === 'text-delta' && chunk.text.trim() && firstTextAt === undefined) firstTextAt = Date.now()
          assembled.push(chunk)
          if (chunk.type === 'finish') {
            const reason = chunk.reason
            settle(reason.kind, reason.kind === 'error' || reason.kind === 'aborted' ? reason.failure.code : undefined)
          }
          yield chunk
        }
      } catch (error) {
        if (!finished) settle(signal?.aborted ? 'aborted' : 'error')
        throw error
      } finally {
        calls.delete(request)
        if (!finished) settle(signal?.aborted ? 'aborted' : 'unknown')
      }
    }
    return observe(session, owner.purpose, owner.eventSeq)
  })
  return () => { stopCalls(); stopAdapter() }
}
