/** Submit an authenticated owner message and return only its native turn's final answer. */
import type { Context } from '@deepseek-ai/cordis'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { QqTurnControls } from './qq-social-types.ts'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { UserMessage } from '@deepseek-ai/dsh-session'

/** @param ctx - Host receiving durable Session events.
 * @param agent - Bound desktop Agent.
 * @param input - Identified owner input.
 * @param signal - Grant or connection revocation.
 * @param controls - Settings for this QQ conversation.
 * @returns The committed assistant message for this input.
 */
export async function runOwnerTurn(ctx: Context, agent: Agent, input: UserMessage, signal: AbortSignal, controls?: QqTurnControls) {
  signal.throwIfAborted()
  const done = Promise.withResolvers<{ id: string; text: string }>()
  let turn: number | undefined, admitted = false, mixed = false
  let answer: { id: string; text: string } | undefined
  const offClaim = ctx.on('agent/inbox/claimed', event => {
    if (event.agent === agent && event.message.id === input.id) turn = event.turn
  }, { global: true })
  const offDiscard = ctx.on('agent/inbox/discarded', event => {
    if (event.agent === agent && event.message.id === input.id) done.reject(Error('QQ_INPUT_DISCARDED'))
  }, { global: true })
  const offEvent = ctx.on('session/event', (session, event) => {
    if (session !== agent.session || turn === undefined) return
    if (event.type === 'user/message' && event.data.source.kind === 'user') {
      if (event.data.id === input.id) admitted = true
      else mixed = true
    }
    if (event.type === 'assistant/message' && event.data.turn === turn) {
      const { message, interrupted } = event.data
      const text = message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
      answer = !interrupted && text.trim() && !message.content.some(block => block.type === 'tool-call')
        ? { id: message.id, text } : undefined
    }
    if (event.type === 'turn/end' && event.data.turn === turn) {
      turn = undefined
      const kind = event.data.reason.kind
      if ((kind === 'completed' || kind === 'max-tokens') && admitted && !mixed && answer) done.resolve(answer)
      else done.reject(Error('QQ_NO_DELIVERABLE_REPLY'))
    }
  })
  const abort = () => {
    if (turn !== undefined && !mixed) agent.cancel({ kind: 'hook', reason: 'QQ authorization changed' }, { keepInbox: true })
    else agent.inbox.remove(input.id)
    done.reject(Error('QQ_TURN_CANCELLED'))
  }
  signal.addEventListener('abort', abort, { once: true })
  try {
    const { reasoningEffort, ...limits } = controls ?? {}
    agent.followup(input, controls && { ...limits, ...(reasoningEffort && { reasoningEffort: ReasoningEffortId(reasoningEffort) }) })
    // Admission middleware can reject a queued item before a message is committed.
    void agent.whenIdle().then(() => done.reject(Error('QQ_TURN_CLOSED')), error => done.reject(error))
    return await done.promise
  } finally {
    signal.removeEventListener('abort', abort)
    offEvent(); offDiscard(); offClaim()
    if (!admitted) agent.inbox.remove(input.id)
  }
}
