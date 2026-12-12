/** Recorded source spans in messages assembled by Context Packing. */
import { SessionSeq, type SessionEvent, type SessionId } from '@deepseek-ai/dsh-session/types'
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
const page = z.object({ id: z.string(), paragraphs: z.array(z.string()), recall: z.literal('candidate').optional() })
const choice = z.object({ id: z.string(), enabled: z.boolean(), revision: z.int().positive() })
export type SavedRecallLocation = z.infer<typeof location>

/** The two surface events that explain the exclusion of withdrawn recall. */
export const historyExclusionSchema = z.object({
  originalSeq: offset,
  replacementSeq: offset,
  forgottenSources: z.array(z.string()).min(1),
  wholeMessage: z.boolean(),
})
export type HistoryExclusion = z.infer<typeof historyExclusionSchema>

/**
 * @param sessionId - Owner of the recorded pages and choices.
 * @param events - Ordered Session events containing the recall source receipts.
 * @param complete - Whether the latest choice for every page can be determined.
 * @returns Source spans and current page permissions for request assembly and review.
 */
export function recallEvidence(sessionId: SessionId, events: readonly SessionEvent[], complete: boolean) {
  const layouts = new Map<number, readonly SavedRecallLocation[]>()
  const pages = new Map<string, { seq: number; page: z.infer<typeof page> }>()
  const choices = new Map<string, z.infer<typeof choice>>()
  let choicesReadable = complete
  for (const event of events) {
    if (event.ignorable !== true) continue
    switch (String(event.type)) {
      case 'plugin:conscious-ocean/recall-sources': {
        const data = record.safeParse(event.data).data
        if (data && data.eventSeq < event.seq) layouts.set(data.eventSeq, layouts.has(data.eventSeq) ? [] : data.locations)
        break
      }
      case 'plugin:aevora-control/diary-page':
      case 'plugin:aevora-control/private-diary': {
        const data = page.safeParse(event.data).data
        if (data) pages.set(`diary:${sessionId}:${event.seq}`, { seq: event.seq, page: data })
        break
      }
      case 'plugin:aevora-control/diary-context-choice': {
        const data = choice.safeParse(event.data).data
        if (!data) choicesReadable = false
        else if (data.revision > (choices.get(data.id)?.revision ?? 0)) choices.set(data.id, data)
        break
      }
    }
  }
  function enabledPage(sourceId: string) {
    const entry = pages.get(sourceId)
    if (!entry || !choicesReadable) return
    const latest = choices.get(entry.page.id)
    if (latest?.enabled ?? entry.page.recall === 'candidate') return { ...entry, revision: (latest?.revision ?? 0) + 1 }
  }
  function paragraph(range: SavedRecallLocation, eventSeq: number) {
    const ref = range.diary
    if (!ref || ref.sessionId !== sessionId || ref.pageSeq >= eventSeq) return
    const entry = enabledPage(range.sourceId)
    if (entry?.seq !== ref.pageSeq || entry.page.id !== ref.pageId) return
    const text = entry.page.paragraphs[ref.paragraph - 1]
    if (text !== undefined) return { text, revision: entry.revision }
  }
  return { layouts, choicesReadable, enabledPage, paragraph }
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
