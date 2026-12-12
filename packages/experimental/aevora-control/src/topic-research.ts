/** Exact-page research uses literal passages from the approved reader. No summarizer or search result supplies evidence. */
import { pluginRecordOf, type SessionEvent } from '@deepseek-ai/dsh-session'
import { contextTerms } from './context-terms.ts'
import { ACTIVITY_READING, activityReading } from './reading-activity-diary.ts'
import type { ReadingActivitySpec, ResearchEvidence, ResearchStudy } from './reading-activity-types.ts'

const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' })
const negative = /不支持|不允许|不能|无法|不可以|不可用|禁止|不兼容|不需要|无需|\b(?:unsupported|not supported|does not support|cannot|unavailable|not required)\b/iu
const positive = /支持|允许|可以|可用|兼容|需要|\b(?:supports?|supported|available|required)\b/iu

/** @param value - A retained passage. @returns A whitespace and typographic comparison key preserving numbers and negation. */
export function passageKey(value: string): string {
  return value.normalize('NFKC').replace(/\s+/gu, ' ').trim().replace(/[。.!！]+$/u, '')
}

/**
 * @param text - Bounded plain text rendered by the anonymous reader.
 * @param question - Owner's topic used for lexical matching in the absence of a keyword.
 * @param policy - Scope and optional literal anchor for this authorization.
 * @returns One verbatim passage with its UTF-16 position. An unmatched sample never becomes a finding.
 */
export function researchPassage(text: string, question: string, policy: NonNullable<ReadingActivitySpec['research']>) {
  const { keyword, condition } = policy
  const terms = [...contextTerms(question)]
  const target = keyword.toLowerCase()
  let score = 0, offset = 0
  let excerpt = text.trimStart().slice(0, 512).trimEnd()
  for (const { segment, index } of sentences.segment(text)) {
    const sentence = segment.trim()
    if (!sentence || sentence.length > 512 || /[?？]$/u.test(sentence)) continue
    const lower = sentence.toLowerCase()
    if (target && !lower.includes(target)) continue
    const hits = terms.filter(term => lower.includes(term)).length
    if (!target && !hits && !lower.includes(question.toLowerCase())) continue
    const rank = hits * 2 + 1 + Number(negative.test(sentence) || positive.test(sentence))
    if (rank <= score) continue
    excerpt = sentence
    offset = index + segment.indexOf(sentence)
    score = rank
  }
  if (!score) offset = text.indexOf(excerpt)
  return { excerpt, research: { question, keyword, condition, offset, matched: score > 0 } }
}

function assessment(current: ResearchEvidence[]): ResearchStudy['status'] {
  const found = current.filter(row => row.matched)
  if (!found.length) return 'unresolved'
  if (new Set(found.map(row => passageKey(row.excerpt))).size === 1) return 'observed'
  const against = found.filter(row => negative.test(row.excerpt))
  const forIt = found.filter(row => !negative.test(row.excerpt) && positive.test(row.excerpt))
  if (against.some(a => forIt.some(b => new URL(a.source).hostname !== new URL(b.source).hostname))) return 'conflict'
  return 'compare'
}

/**
 * @param events - Own events from the selected companion chat, excluding inherited history.
 * @returns Most recent studies first. Only the latest observation of each source informs the current comparison.
 */
export function researchStudies(events: readonly SessionEvent[]): ResearchStudy[] {
  const studies = new Map<string, { study: ResearchStudy; latest: Map<string, ResearchEvidence> }>()
  for (const event of events) {
    const record = pluginRecordOf(event)
    if (record?.type !== ACTIVITY_READING) continue
    const read = activityReading.safeParse(record.data).data
    if (!read?.research) continue
    const { question, condition, keyword, matched, offset } = read.research
    const id = read.activityId
    let entry = studies.get(id)
    if (!entry) {
      entry = { study: { id, question, condition, keyword, status: 'unresolved', evidence: [] }, latest: new Map() }
      studies.set(id, entry)
    }
    const { source, excerpt, readAt } = read
    const prior = entry.latest.get(source)
    const item = { seq: event.seq, source, excerpt, readAt, offset, matched, version: (prior?.version ?? 0) + 1 }
    entry.study.evidence.push(item)
    entry.latest.set(source, item)
  }
  return [...studies.values()].reverse().map(({ study, latest }) => ({
    ...study, status: assessment([...latest.values()]),
  }))
}
