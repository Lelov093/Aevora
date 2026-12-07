/** Resolve explained reply feedback from durable owner chats. */

import type { Context } from '@deepseek-ai/cordis'
import type { MemoryItem, PreferenceFeedbackCount } from '@deepseek-ai/dsh-experimental-conscious-ocean'
import type { ReplyPreference, replyPreferenceReader } from '@deepseek-ai/dsh-experimental-conscious-ocean/src/reply-preferences.ts'
import type { MessageId } from '@deepseek-ai/dsh-llm'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import { z } from 'zod'
import { contextTerms } from './context-terms.ts'
import { learningFeedbackSources } from './personal-sources.ts'

const explained = z.object({ item: z.object({ rating: z.enum(['positive', 'negative']), note: z.string().trim().min(1) }) })
const genericWords = new Set('感觉 更好 喜欢 感谢 回答 回复 内容 效果 这样 这次 需要 希望 适合 非常 清楚 明白 because liked answer response good great helpful please content'.split(' '))
const presentation = /(?:顺序|开头|末尾|前面|后面|排在|放在|分点|分条|表格|格式|篇幅|长短|简洁|啰嗦|简短|详细|展开|太长|太短|先\s*(?:给|说|讲|解释|看|放|写|列|展示|介绍)|\b(?:first|before|after|order|format|table|concise|brief|detailed|expand)\b)/iu
const factualCorrection = /(?:写错|说错|算错|有误|不准确|事实错误|编造|卡顿|超时|延迟|\b(?:incorrect|inaccurate|made up|latency|timeout)\b)/iu

/** Current explained feedback resolved to one confirmed scene preference. */
export interface AttributedRating {
  readonly memoryId: MemoryItem['memoryId']
  readonly revision: number
  readonly ownerMessageId: MessageId
  readonly occurredAt: number
  readonly rating: 'positive' | 'negative'
  readonly note: string
  readonly source: { readonly sessionId: string; readonly eventSeq: number; readonly version: string }
}

function feedbackTerms(text: string): Set<string> {
  return new Set([...contextTerms(text)].filter(term => /\p{L}/u.test(term) && !genericWords.has(term)))
}

function reasonMatch(note: string, noteWords: Set<string>, preference: ReplyPreference): number {
  const sceneWords = feedbackTerms(preference.scene)
  const shared = [...feedbackTerms(preference.content)].filter(word => noteWords.has(word) && !sceneWords.has(word)).length
  const describesPresentation = presentation.test(note) && presentation.test(preference.content)
  if (!describesPresentation && (factualCorrection.test(note) || shared < 2)) return 0
  return shared
}

function attributedRatings(sessionId: SessionId, inheritedCount: number, events: readonly SessionEvent[],
  readReplies: typeof replyPreferenceReader): AttributedRating[] {
  const feedback = learningFeedbackSources(sessionId, events).flatMap(source => {
    const event = events[source.eventSeq]
    const rating = event && event.seq >= inheritedCount ? explained.safeParse(event.data).data?.item : undefined
    return rating && event ? [{ source, rating, occurredAt: event.time }] : []
  })
  if (!feedback.length) return []

  const readReply = readReplies(sessionId, inheritedCount, events)
  const ratings: AttributedRating[] = []
  for (const { source, rating, occurredAt } of feedback) {
    const reply = readReply(source.messageId)
    if (!reply) continue
    const noteWords = feedbackTerms(rating.note)
    const matches = new Map<MemoryItem['memoryId'], { revision: number; score: number }>()
    for (const preference of reply.preferences) {
      const score = reasonMatch(rating.note, noteWords, preference)
      if (score) matches.set(preference.id, { revision: preference.revision, score })
    }
    const ranked = [...matches].sort((left, right) => right[1].score - left[1].score)
    const best = ranked[0]
    if (!best || best[1].score === ranked[1]?.[1].score) continue
    ratings.push({ memoryId: best[0], revision: best[1].revision,
      ownerMessageId: reply.ownerMessageId, occurredAt, rating: rating.rating, note: rating.note,
      source: { sessionId: source.sessionId, eventSeq: source.eventSeq, version: source.version } })
  }
  return ratings
}

function samePreferenceVersion(item: MemoryItem, revision: number): boolean {
  if (revision === item.revision) return true
  const prior = item.revisionHistory?.find(value => value.revision === revision)
  return !!prior && prior.kind === item.kind && prior.scope.kind === item.scope.kind
    && prior.content === item.content && prior.applicability === item.applicability
    && item.sourceEvidence.some(source => prior.sourceEvidence.some(old => old.evidenceId === source.evidenceId))
}

/** Read only the latest committed feedback from each Session before candidate ranking or consolidation.
 * @param ctx - Aevora Profile with canonical Session persistence.
 * @returns A reader that shares the same Session revision cache with ranking.
 */
export function installPreferenceFeedback(ctx: Context) {
  const cache = new Map<SessionId, { revision: string; ratings: readonly AttributedRating[] }>()

  async function current(candidates: readonly MemoryItem[], signal: AbortSignal, readReplies: typeof replyPreferenceReader) {
    const counts = new Map(candidates.map(item => [item.memoryId, {
      item, turns: new Map<MessageId, AttributedRating>(),
    }]))
    let complete = true
    try {
      const stored = await ctx.sessionPersistence.list({ signal })
      const currentIds = new Set(stored.map(entry => entry.header.id))
      for (const id of cache.keys()) if (!currentIds.has(id)) cache.delete(id)
      for (const entry of stored) {
        if (signal.aborted) return { counts, complete: false }
        if (entry.formatStatus === 'migration-required') continue
        const id = entry.header.id
        let snapshot = cache.get(id)
        if (snapshot?.revision !== entry.revision) {
          try {
            await using reader = await ctx.sessionPersistence.open(id, 'read', { signal })
            const { events } = await reader.read(0, undefined, { signal })
            snapshot = { revision: entry.revision, ratings: attributedRatings(id, reader.inheritedEventCount, events, readReplies) }
            cache.set(id, snapshot)
          } catch {
            complete = false
            if (!signal.aborted) ctx.logger.warn('Aevora preference feedback could not read Session %s', id)
            continue
          }
        }
        for (const rating of snapshot.ratings) {
          const candidate = counts.get(rating.memoryId)
          if (!candidate || !samePreferenceVersion(candidate.item, rating.revision)) continue
          const previous = candidate.turns.get(rating.ownerMessageId)
          if (!previous || previous.occurredAt <= rating.occurredAt) candidate.turns.set(rating.ownerMessageId, rating)
        }
      }
    } catch {
      if (!signal.aborted) ctx.logger.warn('Aevora preference feedback could not list stored Sessions')
      return { counts, complete: false }
    }
    return { counts, complete }
  }

  ctx.on('conscious-ocean/preference-feedback', async (candidates, report, signal, readReplies) => {
    const { counts } = await current(candidates, signal, readReplies)
    if (signal.aborted) return
    for (const { item, turns } of counts.values()) {
      const support = [...turns.values()].filter(vote => vote.rating === 'positive').length
      const count: PreferenceFeedbackCount = { support, concerns: turns.size - support }
      report(item.memoryId, count)
    }
  })
  return current
}

/** Session evidence lookup used by the idle consolidation job. */
export type PreferenceEvidenceReader = ReturnType<typeof installPreferenceFeedback>
