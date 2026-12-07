/** Explicit standing preferences stated by the owner in conversation. */

/** Records under this policy require an applicability match on each new request. */
export const CONVERSATION_PREFERENCE_POLICY = 'aevora-conversation-preference-v1'

const lasting = /(?:^|[。！？!?；;，,]\s*)(?:请记住[：:，,]\s*|(?:以后|今后|往后|从现在起|下次起|每次)[，,]?\s*)(?:每次)?(?:当)?(?:我们|我|你)?(?:在|想|问)?\s*(?<scene>[^。！？!?；;，,：:\n]{2,80}?)(?:的时候|时)[，,：:]?\s*(?<preference>[^。！？!?；;\n]+)/u
const lastingEnglish = /(?:^|[.!?;,]\s*)(?:please remember[:,]\s*|(?:from now on|going forward|in future)[, ]+)(?:when|for)\s+(?<scene>[^,.!?;\n]{2,80})[, :]\s*(?<preference>[^.!?;\n]+)/iu
const temporary = /^(?:这一次|这次|本次|这一轮|今天|今晚|暂时|先试试|this (?:time|session|one)\b|just (?:today|this)\b)/iu

/** @param text - One local owner message. @returns Its explicit scene and standing preference, if stated. */
export function readConversationPreference(text: string) {
  const statement = text.trim()
  if (/[`]{3}/u.test(statement) || /^(?:[>「“"']|例如|举例|假设|假如|比如|示例|引用|(?:for example|suppose|imagine)\b)/iu.test(statement)) return
  const match = lasting.exec(statement) ?? lastingEnglish.exec(statement)
  if (!match?.groups) return
  const applicability = match.groups.scene?.trim()
  const content = match.groups.preference?.trim()
  if (!applicability || !content || temporary.test(applicability) || temporary.test(content)) return
  if (/[?？]/u.test(statement.slice(match.index, match.index + match[0].length + 1))) return
  return { applicability, content }
}

function normalized(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim()
}

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
const actionFamilies = [
  ['介绍', '概述', '概括', '简介', '简述', '概览', '总结', 'introduce', 'overview', 'summarize', 'summarise', 'summarizing'],
  ['精读', '细读', '研读'],
  ['写', '撰写', '编写', '起草', 'write', 'writing', 'draft', 'drafting', 'compose'],
  ['审查', '审阅', '复核', 'review', 'reviewing', 'audit'],
  ['汇报', '简报', '报告', 'report', 'brief'],
  ['翻译', '译', 'translate', 'translating', 'translation'],
  ['解释', '讲解', '说明', 'explain', 'explaining'],
  ['排查', '诊断', '调试', 'debug', 'diagnose', 'troubleshoot'],
  ['对比', '比较', 'compare', 'contrast'],
  ['整理', '归整', 'organize', 'organise', 'sort'],
  ['查找', '搜索', '检索', 'search', 'find'],
  ['读', '阅读', 'read', 'reading'],
  ['下载', 'download'],
  ['分析', 'analyze', 'analyse'],
  ['计算', 'calculate', 'compute'],
  ['排版', 'format'],
]
const actionByWord = new Map(actionFamilies.flatMap(family => family.map(word => [word, family[0]!] as const)))
const filler = new Set('请 请问 麻烦 帮 给 为 我 你 我们 一下 简单 简要 一点 这个 那个 这 那 篇 份 的 了 吗 呢 它 它们 帮忙 please could can would you me i a an the this that it to of'.split(' '))
const declined = /(?:不要|别(?!忘)|不必|不用|无需|不想|不需要|不是(?:要|让|想|叫)|禁止|跳过|\b(?:do not|don['’]t|no need to|avoid|skip)\b)/u
const example = /^(?:比如|例如|譬如|举例|假设|假如|示例|引用|(?:for example|suppose|quote)\b)/u
const earlierRequest = /^(?:(?:我|你)(?:刚才|上次|之前|刚刚|昨天)|(?:刚才|上次|之前|刚刚|昨天)(?:我|你)|(?:earlier|previously)\s+(?:i|you)\b)/u
const completedBefore = /(?:已经|已|曾经|刚刚|\balready)\s*$/u
const completedAfter = /^\s*(?:过(?:[了这那一的]|$)|完了|好了)/u
const clauseBreak = /[。！？!?；;\n]+|\.(?=\s|$)/u
const phraseBreak = /[，,]+|(?:然后|接着|而是|另外)|\b(?:and then|then|instead|but)\b/u
const sceneAlternatives = /\s*(?:[、/]|或(?:者)?|\bor\b)\s*/u
const quotedText = /“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"|`[^`\n]*`/gu

interface Word {
  readonly text: string
  readonly index: number
}

function terms(text: string): Word[] {
  return [...segmenter.segment(text)].flatMap(({ segment, isWordLike, index }) =>
    isWordLike && !filler.has(segment) ? [{ text: segment, index }] : [])
}

function containsTerms(required: readonly Word[], available: readonly Word[]): boolean {
  let next = 0
  for (const term of available) {
    if (term.text === required[next]?.text) next++
  }
  return next === required.length
}

function matchesScene(words: readonly Word[], sentence: string): boolean {
  const commands = words.filter(word => actionByWord.has(word.text))
  const action = commands.length === 1 ? commands[0] : undefined
  const subject = words.filter(word => word !== action)
  let precedingTopic: Word[] = []
  for (const chunk of sentence.split(phraseBreak)) {
    const phrase = chunk.trim()
    if (example.test(phrase) || earlierRequest.test(phrase)) {
      precedingTopic = []
      continue
    }
    const spoken = terms(phrase)
    const actionPositions = spoken.flatMap((word, index) => actionByWord.has(word.text) ? [index] : [])
    if (!action) {
      if (!declined.test(phrase) && containsTerms(subject, spoken)) return true
    } else {
      for (const [index, position] of actionPositions.entries()) {
        const verb = spoken[position]!
        if (actionByWord.get(verb.text) !== actionByWord.get(action.text)) continue
        const previous = actionPositions[index - 1]
        const next = actionPositions[index + 1]
        const from = previous === undefined ? 0 : position
        const prefix = phrase.slice(previous === undefined ? 0 : spoken[previous]!.index, verb.index)
        const following = phrase.slice(verb.index + verb.text.length)
        if (declined.test(prefix) || completedBefore.test(prefix) || completedAfter.test(following)) continue
        const target = spoken.slice(from, next).filter(word => word !== verb)
        if (containsTerms(subject, target.length ? target : precedingTopic)) return true
      }
    }
    precedingTopic = !actionPositions.length && !declined.test(phrase) ? spoken : []
  }
  return false
}

/**
 * Compare the requested action and subject with the saved scene. A request may
 * put its subject first or insert modifiers, names, and polite phrasing.
 * @param applicability - Stated scene, optionally with explicit alternatives.
 * @param text - Newly claimed user text.
 * @returns Whether a request in the message applies to the scene.
 */
export function matchesConversationScene(applicability: string | undefined, text: string): boolean {
  if (!applicability) return false
  const sentences = text.replace(quotedText, ' ').split(clauseBreak).map(normalized).filter(sentence => !example.test(sentence))
  return normalized(applicability).split(sceneAlternatives).map(terms)
    .some(scene => scene.length > 0 && sentences.some(sentence => matchesScene(scene, sentence)))
}
