/** Word matches for recalling earlier passages in the current audience. */
const words = new Intl.Segmenter(undefined, { granularity: 'word' })
const common = new Set('一个 我们 你们 咱们 什么 今天 昨天 当时 之前 关于 记得 记住 日记 回忆 聊聊 那个 这个 可以 事情 一下 觉得 怎么 还有 现在 时候 what about that this with your have remember diary the and you'.split(' '))
/** @param text - A query or candidate passage. @returns Its distinct searchable terms. */
export function contextTerms(text: string) {
  const tokens = new Set<string>()
  let previous = ''
  for (const { segment, isWordLike } of words.segment(text.normalize('NFKC').toLowerCase())) {
    if (isWordLike && segment.length > 1 && !common.has(segment)) tokens.add(segment)
    const singleHan = /^\p{Script=Han}$/u.test(segment)
    if (singleHan && previous && !common.has(previous + segment)) tokens.add(previous + segment)
    previous = singleHan ? segment : ''
  }
  return tokens
}
