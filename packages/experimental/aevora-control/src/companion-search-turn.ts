/** Bind the search, page selection and cited reply to a single authorized companion turn. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller'
import { isAgentLoopRequest, LlmError, type ToolCallBlock, type ToolCallId } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { z } from 'zod'

const queryArgs = z.object({ queries: z.tuple([z.string().trim().min(1)]) }).strict()
const fetchArgs = z.object({ url: z.string() }).strict()
const searchReceipt = z.object({ sources: z.array(z.object({ url: z.string() })) })
const pageReceipt = z.object({ url: z.string(), statusCode: z.int().min(200).max(299), bodyVisible: z.literal(true) })

type RequiredTool = 'web_search' | 'web_fetch'
type Step =
  | { kind: 'call'; name: RequiredTool }
  | { kind: 'search-result'; id: ToolCallId }
  | { kind: 'page-result'; id: ToolCallId; url: string }
  | { kind: 'share'; mayRead: boolean }
  | { kind: 'failed'; error: LlmError }

function toolArguments(call: ToolCallBlock | undefined, name: RequiredTool): unknown {
  if (call?.name !== name) return undefined
  try { return JSON.parse(call.arguments) }
  catch (error) { if (error instanceof SyntaxError) return undefined; throw error }
}

/**
 * Require the model to select a fresh candidate and release a cited answer after a visible body arrives.
 * @param ctx - Host context containing the selected companion.
 * @param agent - Idle agent for the companion chat.
 * @param requestId - Request identity carrying the authorized question and caller-owned dispatch limits.
 * @returns Disposal for a cancelled or unsubmitted activity.
 */
export function bindCompanionSearchTurn(ctx: Context, agent: Agent, requestId: SessionRequestId): () => void {
  let turn: number | undefined
  let requestSignal: AbortSignal | undefined
  let step: Step = { kind: 'call', name: 'web_search' }
  const candidates = new Set<string>()
  const readUrls = new Set<string>()
  let pagesAttempted = 0
  const effects: (() => void)[] = []
  const dispose = () => {
    turn = undefined
    for (const release of effects.splice(0).reverse()) release()
  }
  effects.push(agent.ctx.tools.restrictStep(name => {
    if (turn === undefined) return true
    if (step.kind === 'call') return name === step.name
    return step.kind === 'share' && step.mayRead && name === 'web_fetch'
  }))
  effects.push(agent.ctx.systemPrompt.section({
    name: 'aevora:required-web-search', order: agent.ctx.systemPrompt.getSectionOrder('TOOL_WEB_SEARCH'),
    text: () => turn === undefined ? '' : 'Submit one web_search query, then choose a result URL with web_fetch. If the first body answers the question, reply now. If evidence is missing, use web_fetch once more on a different candidate from this search. After two attempts, give one final answer using the bodies you actually read. State what the pages verify and which requested details remain unknown. Search snippets are not page evidence. The Host attaches the sources.',
  }))
  effects.push(ctx.on('agent/inbox/claimed', event => {
    const source = event.message.source
    if (event.agent === agent && source.kind === 'user' && 'rpcId' in source && source.rpcId === requestId) turn = event.turn
  }, { global: true }))
  effects.push(ctx.on('session/event', (session, event) => {
    if (session !== agent.session || turn === undefined) return
    if (event.type === 'turn/end' && event.data.turn === turn) dispose()
    if (event.type !== 'tool/result' || event.data.turn !== turn) return
    const { message, meta } = event.data
    if (step.kind === 'search-result' && message.toolCallId === step.id) {
      if (message.isError) {
        step = { kind: 'failed', error: new LlmError('本轮搜索失败，详情见本轮搜索工具回执。', 'AEVORA_SEARCH_FAILED') }
        return
      }
      const receipt = searchReceipt.safeParse(meta)
      for (const source of receipt.data?.sources ?? []) {
        const url = URL.parse(source.url)
        if (url && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) candidates.add(source.url)
      }
      step = candidates.size ? { kind: 'call', name: 'web_fetch' } : {
        kind: 'failed', error: new LlmError('搜索没有返回可选网页，本轮未读到正文。', 'AEVORA_NO_CANDIDATES'),
      }
    } else if (step.kind === 'page-result' && message.toolCallId === step.id) {
      const receipt = pageReceipt.safeParse(meta)
      if (!message.isError && receipt.data?.url === step.url) readUrls.add(step.url)
      const mayRead = pagesAttempted < 2 && candidates.size > 0
      if (readUrls.size) step = { kind: 'share', mayRead }
      else if (mayRead) step = { kind: 'call', name: 'web_fetch' }
      else step = { kind: 'failed', error: new LlmError('本轮未取得所选网页的正文，只取得了搜索结果。', 'AEVORA_PAGE_UNREAD') }
    }
  }))
  effects.push(ctx.on('agent/request-error', (event, next) => event.agent === agent && event.turn === turn
    ? Promise.resolve(undefined) : next(), { global: true, prepend: true }))
  effects.push(ctx.on('llm/required-tool', options => {
    if (turn === undefined || requestSignal === undefined || options.signal !== requestSignal || options.sessionId !== agent.session.id) return
    if (step.kind === 'call') return step.name
    if (step.kind === 'share' && !step.mayRead) return { kind: 'none' }
  }, { global: true }))
  effects.push(ctx.on('llm/stream', async function* (options, next) {
    if (turn === undefined || options.sessionId !== agent.session.id || !isAgentLoopRequest(options)) {
      yield* next()
      return
    }
    const current = step
    if (current.kind === 'failed') throw current.error
    if (current.kind === 'search-result' || current.kind === 'page-result') {
      throw new LlmError('本轮工具回执尚未确认。', 'AEVORA_RESEARCH_PENDING')
    }
    requestSignal = options.signal
    let call: ToolCallBlock | undefined
    let count = 0
    const paragraphs: string[] = []
    for await (const chunk of next()) {
      if (chunk.type === 'usage') yield chunk
      if (chunk.type === 'block-end' && chunk.block.type === 'tool-call') { count++; call = chunk.block }
      if (current.kind === 'share' && chunk.type === 'block-end' && chunk.block.type === 'text') paragraphs.push(chunk.block.text)
      if (chunk.type !== 'finish') continue
      if (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted') { yield chunk; return }
      if (current.kind === 'share' && chunk.reason.kind === 'stop') {
        if (count) break
        const answer = paragraphs.join('\n').trim()
        const links = new Set(answer.match(/https?:\/\/[^\s<>()[\]「」“”]+/giu))
        let remainingTargets = answer
        for (const url of readUrls) remainingTargets = remainingTargets.replaceAll('](' + url + ')', '')
        if (!answer || remainingTargets.includes('](') || [...links].some(url => !readUrls.has(url))) break
        const missing = [...readUrls].filter(url => !links.has(url))
        const text = missing.length ? answer + '\n\n实读出处：' + missing.join('\n') : answer
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      } else {
        if (chunk.reason.kind !== 'tool-calls' || count !== 1 || !call) break
        if (current.kind === 'share' && !current.mayRead) break
        const name = current.kind === 'share' ? 'web_fetch' : current.name
        const args = toolArguments(call, name)
        if (name === 'web_search') {
          if (!queryArgs.safeParse(args).success) break
          step = { kind: 'search-result', id: call.id }
        } else {
          const selected = fetchArgs.safeParse(args).data
          if (!selected || !candidates.delete(selected.url)) break
          pagesAttempted++
          step = { kind: 'page-result', id: call.id, url: selected.url }
        }
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'block-end', index: 0, block: call }
      }
      yield { type: 'finish', reason: chunk.reason }
      return
    }
    if (current.kind === 'share') throw new LlmError('已读到正文，本轮未形成可附上该出处的分享。', 'AEVORA_SHARE_UNCONFIRMED')
    if (current.name === 'web_fetch') throw new LlmError('本轮只取得搜索结果，伙伴未提交有效的候选页读取。', 'AEVORA_PAGE_NOT_CALLED')
    throw new LlmError('本轮未发起搜索：模型没有提交一个有效的网页搜索查询。', 'AEVORA_SEARCH_NOT_CALLED')
  }, { global: true, prepend: true }))
  return dispose
}
