/** Recorded source spans in messages assembled by Context Packing. */
import { SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session/types'
import { z } from 'zod'
import type { ConsciousOceanContextSource, RecallLocation } from './types.ts'

const offset = z.int().nonnegative()
const location = z.object({
  fragmentId: z.string(), sourceId: z.string(), revision: offset, start: offset, end: offset,
  diary: z.object({
    sessionId: z.string(), pageId: z.string(), pageSeq: offset.transform(SessionSeq),
    paragraph: z.int().positive(), replySeq: offset.transform(SessionSeq).optional(),
  }).optional(),
}).transform(({ diary, ...range }): RecallLocation => {
  if (!diary) return range
  const { replySeq, ...reference } = diary
  return { ...range, diary: { ...reference, ...(replySeq === undefined ? {} : { replySeq }) } }
})
const record = z.object({ eventSeq: offset, locations: z.array(location) })
export type SavedRecallLocation = z.infer<typeof location>

/** The two surface events that explain the exclusion of forgotten recall. */
export const historyExclusionSchema = z.object({
  originalSeq: offset,
  replacementSeq: offset,
  forgottenSources: z.array(z.string()).min(1),
  wholeMessage: z.boolean(),
})
export type HistoryExclusion = z.infer<typeof historyExclusionSchema>

/**
 * @param events - Ordered Session events containing the recall source receipts.
 * @returns Source spans by original message sequence. Duplicate receipts invalidate that sequence.
 */
export function recallLayouts(events: readonly SessionEvent[]): ReadonlyMap<number, readonly SavedRecallLocation[]> {
  const result = new Map<number, readonly SavedRecallLocation[]>()
  for (const event of events) {
    if (event.ignorable !== true || String(event.type) !== 'plugin:conscious-ocean/recall-sources') continue
    const data = record.safeParse(event.data).data
    if (data && data.eventSeq < event.seq) result.set(data.eventSeq, result.has(data.eventSeq) ? [] : data.locations)
  }
  return result
}

/**
 * @param source - Source identities recorded on the rendered recall.
 * @param body - The exact original text block.
 * @param ranges - The durable positions for the same event.
 * @returns Whether every fragment can be read by its recorded identity and position.
 */
export function hasRecallLayout(
  source: ConsciousOceanContextSource,
  body: string,
  ranges: readonly SavedRecallLocation[] | undefined,
): ranges is readonly SavedRecallLocation[] {
  return ranges !== undefined && ranges.length > 0 && ranges.length === source.fragmentIds.length
    && ranges.length === source.sourceRefs.length && ranges.at(-1)?.end === body.length
    && ranges.every((range, index) => range.fragmentId === source.fragmentIds[index]
      && range.sourceId === source.sourceRefs[index] && range.end > range.start && range.end <= body.length
      && (index === 0 || range.start === ranges[index - 1]!.end + 2))
}
