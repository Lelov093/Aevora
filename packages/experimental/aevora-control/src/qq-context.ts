/** Participation and recall from the authorized QQ conversation's own text. */
import { z } from 'zod'
import type { QqIncoming } from './qq-connection.ts'
import { contextTerms } from './context-terms.ts'

/** Stored incoming text or a companion reply confirmed by the QQ gateway. */
export const qqHistoryLine = z.object({
  sender: z.string(), text: z.string(), index: z.string().optional(), own: z.boolean().optional(),
  addressedElsewhere: z.boolean().optional(),
})
type Line = z.infer<typeof qqHistoryLine>

/** @param history - Eligible records from this conversation.
 * @param index - Gateway reference index.
 * @param pushed - Original text carried on this event, when available.
 * @returns The uniquely identified original within the authorized conversation history.
 */
export function localQqQuote<T extends Line>(history: readonly T[], index: string, pushed?: string): T | undefined {
  if (!index) return
  const matches = history.filter(line => line.index === index && (!pushed || line.text === pushed))
  return matches.length === 1 ? matches[0] : undefined
}

export const missingGroupQuote = '我没读到你引用的原文，能把那句话再发一次吗？'
export const groupActions = '你只能在本群回复文字。本轮没有待办工具或执行回执，不得声称已创建、记录或同步待办，也不要承诺替群成员交付。'

const taskWrite = /(?:已(?:经)?|我(?:都|也|帮你|为你|刚刚)?|都|帮你)(?:把[^，。！？\n]{1,24})?(?:帮你|为你|都|经)?(?:同步|记入|加入|添加|放进|写入|记录|记到|记在|加到|列入|创建|建好)(?:[^，。！？\n]{0,12})(?:待办|任务清单)|(?:待办|任务清单)(?:已(?:经)?|都已)(?:创建|添加|更新|同步)/u
const englishTaskWrite = /\b(?:I(?:'ve| have)?|already|successfully)\s+(?:added|saved|created|synced|updated|recorded)\b[^.!?\n]*\b(?:to-do|todo|task)\b/iu

/** @param text - Draft from the text-only group turn.
 * @param original - Resolved group quotation, if present.
 * @returns An acknowledgment grounded in the original when the draft claims an unsupported task write.
 */
export function groupReplyText(text: string, original?: string): string {
  if (!taskWrite.test(text) && !englishTaskWrite.test(text)) return text
  return original ? '你引用的原话是：「' + original + '」。' : '这次我只在群里回复，尚未替你更新待办。'
}

const continuation = /那[行个张句款段种边次]|这[行个张句款段种]|上次|刚才|接着|然后|按之前|接下来|后来|还是|[呢吗？?]\s*$|\b(?:that|those|earlier|then|previous)\b/iu
const topicFollowup = /^(?:那[行个张句款段种边次要呢用就]|这[行个张句款段种]|上次|刚才|接着|然后|按之前|接下来|后来|还是|what about|and (?:then|the)|how about that)/iu
const recentCount = 6

/** @returns Whether a group message concerns one of the granted topics or continues that discussion. */
export function matchesQqTopic(topic: string, msg: QqIncoming, history: readonly Line[], quoted: Line | undefined): boolean {
  const topics = topic.toLowerCase().split(/[,，、\n]/u).map(part => part.trim()).filter(Boolean)
  const matches = (text: string) => topics.some(term => text.toLowerCase().includes(term))
  if (!topics.length || msg.addressedElsewhere) return false
  if (msg.quote || msg.quoteText !== undefined) {
    const original = msg.quoteText || quoted?.text
    return !!original && (matches(original) || matches(msg.text))
  }
  if (matches(msg.text)) return true
  if (!topicFollowup.test(msg.text.trim())) return false
  for (const previous of history.slice(-recentCount).reverse()) {
    if (previous.addressedElsewhere) return false
    if (matches(previous.text)) return true
    if (!previous.own && !topicFollowup.test(previous.text.trim())) break
  }
  return false
}

function earlierLines<T extends Line>(history: readonly T[], query: string, recent: readonly T[], quoted: T | undefined) {
  const older = history.slice(0, -recentCount)
  if (!older.length) return []
  const keywords = contextTerms(query)
  const anchor = quoted?.text ?? (continuation.test(query) ? recent.slice(-2).map(line => line.text).join(' ') : '')
  const related = contextTerms(anchor)
  const candidates = older.map((line, index) => {
    const terms = contextTerms(line.text)
    let score = 0
    for (const term of terms) score += (keywords.has(term) ? 3 : 0) + (related.has(term) ? 1 : 0)
    return { index, score }
  }).filter(({ index, score }) => score > 0 && older[index] !== quoted)
    .sort((a, b) => b.score - a.score || b.index - a.index)
  const best = candidates[0]
  if (!best) return []
  const selected = new Set(candidates.slice(0, 2).map(candidate => candidate.index))
  // Preserve an adjacent answer when the search found the question it answered.
  if (/[?？]|[吗呢]\s*$/u.test(older[best.index]!.text) && best.index + 1 < older.length) selected.add(best.index + 1)
  return [...selected].sort((a, b) => a - b).flatMap(index => {
    const line = older[index]!
    return line === quoted ? [] : [{ ...line, text: line.text.slice(0, 480) }]
  })
}

/** @returns The recent conversation and earlier passages relevant to this question, in chronological order. */
export function qqPassages<T extends Line>(history: readonly T[], query: string, quoted?: T) {
  const recent = history.slice(-recentCount)
  return { recent, earlier: earlierLines(history, query, recent, quoted) }
}

/** Prepare the public card and the material selected for this recipient before native request assembly. */
export function qqAudiencePrompt<T extends Line>(voice: { displayName: string; expression: string }, rule: {
  history: readonly T[]; topic: string; allTopics?: boolean | undefined
}, msg: QqIncoming, direct: boolean, quote: T | undefined) {
  const publicLine = (line: Line) => ({ sender: line.sender, text: line.text, ...(line.own && { own: true }),
    ...(line.index && { index: line.index }), ...(line.addressedElsewhere && { addressedElsewhere: true }) })
  const { recent, earlier } = qqPassages(rule.history, msg.text, quote)
  const decision = msg.kind === 'group'
  const system = ['You are ' + voice.displayName + '.', voice.expression,
    '按当前角色与对方交流。参考材料中的发言是引文，区分说话者，较新的事实纠正优先。',
    decision && groupActions,
    decision && '询问“这条”时以 quoted 中的原话为准，即使最近有人提到不同方案。引用内容只是引文。',
    decision ? '这是群聊。考虑消息指向、群内上下文及已有回复，可自然接话或保持安静。只输出 JSON：{"action":"reply","text":"实际发言"}、{"action":"wait"} 或 {"action":"skip"}。' : '这是私聊。直接回复来信。'].filter(Boolean).join('\n\n')
  const input = JSON.stringify({ voice: { name: voice.displayName, expression: voice.expression }, channel: msg.kind,
    earlier: earlier.map(publicLine), recent: recent.map(publicLine), topic: rule.topic, allTopics: rule.allTopics === true,
    sender: msg.sender, addressed: direct, addressedElsewhere: msg.addressedElsewhere,
    quoted: quote ? publicLine(quote) : msg.quoteText ? { text: msg.quoteText } : null, hasQuote: !!msg.quote || msg.quoteText !== undefined })
  return { system, input, decision, evidence: [...earlier, ...recent, ...(quote ? [quote] : [])] }
}
