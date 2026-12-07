/** Submit one authorized external contact's text through the bound Agent's native request and retry lifecycle. */
import type { Agent, FollowupControls } from '@deepseek-ai/dsh-agent'
import { createUserMessage, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { appendPluginRecord, type SessionSeq } from '@deepseek-ai/dsh-session'
import type { QqTurnControls } from './qq-social-types.ts'

/** The calling channel owns authorization, filtered request assembly and the final delivery address. */
export async function runAudienceTurn(agent: Agent, controls: QqTurnControls | undefined, signal: AbortSignal,
  prepare: NonNullable<FollowupControls['audience']>['prepare']): Promise<string> {
  signal.throwIfAborted()
  const wake = createUserMessage({ source: { kind: 'user' }, content: [] })
  const done = Promise.withResolvers<string>()
  let requestSeq: SessionSeq
  const aborted = () => {
    agent.inbox.remove(wake.id)
    done.reject(Error('QQ_TURN_CANCELLED'))
  }
  signal.addEventListener('abort', aborted, { once: true })
  try {
    const { reasoningEffort, ...limits } = controls ?? {}
    agent.followup(wake, { ...limits, ...(reasoningEffort && { reasoningEffort: ReasoningEffortId(reasoningEffort) }), audience: {
      signal, prepare: async (config, attemptSignal) => {
        const result = await prepare(config, attemptSignal)
        requestSeq = result.eventSeq
        return result
      },
      fail: error => done.reject(error),
      settle: message => appendPluginRecord(agent.session, 'plugin:aevora-control/qq-attempt', { requestSeq,
        ...(message && { text: message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('') }) }),
      answer: message => {
        const text = message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
        if (text.trim()) done.resolve(text)
        else done.reject(Error('QQ_EMPTY_REPLY'))
      },
    } })
    void agent.whenIdle().then(() => done.reject(Error('QQ_TURN_CLOSED')), error => done.reject(error))
    return await done.promise
  } finally {
    signal.removeEventListener('abort', aborted)
    agent.inbox.remove(wake.id)
  }
}
