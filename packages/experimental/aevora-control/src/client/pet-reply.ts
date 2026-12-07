/** Present the original Chat turn owned by one explicit pet submission. */
import type { AssistantBlock, ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { SubmissionHandle } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** State while the Session controller accepts or rejects the pet submission. */
export type PetDelivery = 'sending' | 'queued' | 'failed' | 'unknown'

/** Window-local identity used to match the submitted prompt in the existing Chat view. */
export interface PetReplyRequest {
  readonly token: string
  readonly title: string
  readonly sessionId: SessionId | undefined
  readonly requestId: SubmissionHandle['requestId'] | undefined
  readonly delivery: PetDelivery
  turn?: number
}

/** Plain-text data displayed in the local companion shell. */
export interface PetReplyView {
  readonly token: string
  readonly title: string
  readonly sessionId: SessionId | undefined
  readonly phase: PetDelivery | 'thinking' | 'replying' | 'replied' | 'waiting' | 'stopped' | 'blocked' | 'unfinished' | 'checkSession'
  readonly text?: string
  readonly messageId?: string
}

function sourceMatches(data: unknown, requestId: string): boolean {
  if (typeof data !== 'object' || data === null || !('source' in data)) return false
  const source = data.source
  return typeof source === 'object' && source !== null && 'kind' in source && source.kind === 'user'
    && 'rpcId' in source && source.rpcId === requestId
}

function preview(blocks: readonly AssistantBlock[]): string {
  let result = ''
  for (const block of blocks) {
    if (block.kind !== 'text') continue
    const remaining = 420 - result.length
    result += block.text.trimStart().slice(0, remaining)
    if (result.length >= 420) break
  }
  return result.trim()
}

/**
 * Read lifecycle and user-visible content from the same Chat turn as the primary window.
 * @param request - Current window's submission, with a cached resolved turn number.
 * @param chat - Chat projection of the submission's Session.
 * @param waiting - The original Session has an active interaction awaiting the user.
 * @returns Reply bubble content, excluding reasoning blocks and unrelated turns.
 */
export function projectPetReply(request: PetReplyRequest, chat: ChatSnapshot | undefined, waiting: boolean): PetReplyView {
  const { token, title, sessionId, requestId, delivery } = request
  const view = { token, title, sessionId }
  if (chat === undefined || requestId === undefined) return { ...view, phase: delivery }
  if (request.turn === undefined) {
    const node = chat.nodes.values().find(candidate => (candidate.kind === 'user' || candidate.kind === 'steering')
      && sourceMatches(candidate.data, requestId))
    if (node?.location.kind === 'step' || node?.location.kind === 'turn') request.turn = node.location.turn.turn
  }
  const turn = request.turn === undefined ? undefined : chat.timeline.turns.get(request.turn)
  if (turn === undefined) return { ...view, phase: delivery }

  const end = turn.end?.data.reason.kind
  if (end !== undefined) {
    if (end === 'completed') {
      const answer = turn.data.get('turn-tail')?.closing
      if (answer == null || answer.finalNode.messageId === undefined) return { ...view, phase: 'checkSession' }
      return { ...view, phase: 'replied', text: preview(answer.blocks), messageId: answer.finalNode.messageId }
    }
    if (end === 'aborted' || end === 'interrupted') return { ...view, phase: 'stopped' }
    if (end === 'blocked') return { ...view, phase: 'blocked' }
    return { ...view, phase: end === 'max-tokens' ? 'unfinished' : 'failed' }
  }

  if (turn.status !== 'open') return { ...view, phase: delivery }
  if (waiting) return { ...view, phase: 'waiting' }
  for (let index = turn.steps.length - 1; index >= 0; index--) {
    const assistant = turn.steps[index]?.data.get('assistant-step')
    if (assistant === undefined || assistant.status === 'interrupted') continue
    const text = preview(assistant.blocks)
    if (text !== '') return { ...view, phase: 'replying', text }
  }
  return { ...view, phase: 'thinking' }
}
