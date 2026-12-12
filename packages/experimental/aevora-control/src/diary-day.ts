/** Direct conversation, retained readings and completed activities belonging to one companion chat. */
import { pluginRecordOf, type Session, type SessionEvent } from '@deepseek-ai/dsh-session'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { z } from 'zod'
import { COMPANION_MESSAGE_RECORD, companionMessageSchema } from './companion-message.ts'
import { personalSources } from './personal-sources.ts'
import { QQ_OWNER_MESSAGE, qqOwnerMessage } from './qq-owner-record.ts'
import type { DiarySource } from './diary-record.ts'
import { ACTIVITY_READING, activityReading } from './reading-activity-diary.ts'

const readable = z.object({ url: z.url({ protocol: /^https?$/ }), statusCode: z.int().min(200).max(299), bodyVisible: z.literal(true) })
type Call = SessionEvent<'tool/call'>
type Experience = { source: DiarySource; excerpt?: string }

function visibleText(blocks: readonly ContentBlock[]) {
  return blocks.flatMap(b => b.type === 'text' ? [b.text] : []).join('\n').trim()
}

function fetchedPage(result: SessionEvent<'tool/result'>, call: Call | undefined) {
  if (result.data.message.isError || call?.data.name !== 'web_fetch') return
  const meta = readable.safeParse(result.data.meta).data
  if (!meta) return
  let args: unknown
  try { args = JSON.parse(call.data.arguments) } catch (error) { if (error instanceof SyntaxError) return; throw error }
  if (!z.object({ url: z.literal(meta.url) }).safeParse(args).success) return
  const body = visibleText(result.data.message.content)
  if (body) return { body, url: meta.url, readAt: new Date(result.time).toISOString() }
}

function retainedReading(result: SessionEvent) {
  const record = pluginRecordOf(result)
  if (record?.type !== ACTIVITY_READING) return
  const reading = activityReading.parse(record.data)
  if (reading.research) return
  return { body: reading.excerpt, url: reading.source, readAt: reading.readAt }
}

/**
 * Resolve the completed page and matching call, or a scheduled reader's retained excerpt.
 * @param events - Ordered events from the original chat.
 * @param seq - Reading receipt sequence.
 * @returns The recorded text, address and completion time if a read succeeded.
 */
export function readingAt(events: readonly SessionEvent[], seq: number) {
  const result = events.find(e => e.seq === seq)
  if (!result) return
  if (result.type !== 'tool/result') return retainedReading(result)
  const call = events.findLast(e => e.seq < seq && e.type === 'tool/call' && e.data.turn === result.data.turn
    && e.data.step === result.data.step && e.data.callId === result.data.message.toolCallId)
  return fetchedPage(result, call?.type === 'tool/call' ? call : undefined)
}

/**
 * Resolve the diary date in the device's local calendar.
 * @param date - Local date and time of the experience.
 * @returns An ISO calendar date without a time or offset.
 */
export function diaryDay(date: Date): string {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
}

function callKey(turn: number, step: number, id: string) { return JSON.stringify([turn, step, id]) }

/**
 * Collect the same two kinds of receipt as the diary, including only visible, successful fetches.
 * @param events - Eligible original chat events, in order.
 * @returns Reading details indexed by receipt sequence.
 */
export function savedReadings(events: readonly SessionEvent[]) {
  const calls = new Map<string, Call>()
  const readings = new Map<number, { url: string; readAt: string; body: string }>()
  for (const event of events) {
    if (event.type === 'tool/call') {
      calls.set(callKey(event.data.turn, event.data.step, event.data.callId), event)
      continue
    }
    const reading = event.type === 'tool/result' && event.surfaceOp === 'append'
      ? fetchedPage(event, calls.get(callKey(event.data.turn, event.data.step, event.data.message.toolCallId)))
      : retainedReading(event)
    if (reading) readings.set(event.seq, reading)
  }
  return readings
}

/**
 * Read evidenced experiences for a day or recover the exact events cited by an existing entry.
 * @param session - The selected companion's original chat.
 * @param events - Its immutable events at the beginning of this writing request.
 * @param day - Local calendar date for a new diary.
 * @param budget - Available bytes for selected excerpts and their origin labels.
 * @param saved - Existing sources, in their original order, when answering about a paragraph.
 * @returns Dated source references and bounded excerpts; tool results contribute only their names.
 */
export function dayExperiences(session: Session, events: readonly SessionEvent[], day: string, budget: number, saved?: DiarySource[]): Experience[] {
  const calls = new Map<string, Call>()
  const experiences = new Map<number, Experience>()
  const eligible = personalSources(session.id, events)
  const required = saved && new Set(saved.map(source => source.seq))
  for (const e of events) {
    if (!session.isOwnSeq(e.seq) || !eligible(e.seq)) continue
    if (e.type === 'tool/call') {
      calls.set(callKey(e.data.turn, e.data.step, e.data.callId), e)
      continue
    }
    if (required && !required.has(e.seq)) continue
    const reading = retainedReading(e)
    const at = reading?.readAt ?? new Date(e.time).toISOString()
    if (!required && diaryDay(new Date(at)) !== day) continue
    let kind: DiarySource['kind']
    let excerpt: string | undefined
    let label: string | undefined
    let url: string | undefined
    if (reading) {
      kind = 'reading'; url = reading.url; excerpt = reading.body
    } else if (e.type === 'tool/result' && e.surfaceOp === 'append' && !e.data.message.isError) {
      const call = calls.get(callKey(e.data.turn, e.data.step, e.data.message.toolCallId))
      if (!call) continue
      if (call.data.name === 'web_fetch') {
        const fetched = fetchedPage(e, call)
        if (!fetched) continue
        kind = 'reading'; url = fetched.url; excerpt = fetched.body
      } else {
        kind = 'activity'; label = call.data.name
      }
    } else if (e.type === 'user/message' && e.surfaceOp === 'append' && e.data.source.kind === 'user') {
      kind = 'user'; excerpt = visibleText(e.data.content)
    } else if (e.type === 'assistant/message' && e.surfaceOp === 'append' && !e.data.interrupted
      && !e.data.message.content.some(block => block.type === 'tool-call')) {
      kind = 'companion'; excerpt = visibleText(e.data.message.content)
    } else {
      const record = pluginRecordOf(e)
      if (record?.type === QQ_OWNER_MESSAGE) {
        const message = qqOwnerMessage.safeParse(record.data).data
        if (message?.sessionId !== session.id) continue
        kind = message.delivery.kind === 'received' ? 'user' : 'companion'
        label = 'QQ'; excerpt = message.text
      } else {
        if (record?.type !== COMPANION_MESSAGE_RECORD) continue
        const message = companionMessageSchema.safeParse(record.data).data
        if (message?.sessionId !== session.id) continue
        kind = 'companion'; excerpt = message.text
      }
    }
    if (kind !== 'activity' && !excerpt) continue
    const source = { kind, seq: e.seq, at, ...(label ? { label } : {}), ...(url ? { url } : {}) }
    experiences.set(e.seq, { source, ...(excerpt ? { excerpt: Array.from(excerpt.slice(0, 1024)).slice(0, 512).join('') } : {}) })
  }
  if (saved) return saved.flatMap(source => experiences.get(source.seq) ?? [])
  // Reserve a place for each kind before filling the remaining space with the most recent experiences.
  const recent = [...experiences.values()].reverse()
  const kinds = new Set<DiarySource['kind']>()
  const representatives = recent.filter(item => {
    if (kinds.has(item.source.kind)) return false
    kinds.add(item.source.kind)
    return true
  })
  const selected = new Map<number, Experience>()
  for (const item of [...representatives, ...recent]) {
    if (selected.has(item.source.seq)) continue
    const size = Buffer.byteLength(JSON.stringify(JSON.stringify(item))) - 2 + 1
    if (size > budget) continue
    selected.set(item.source.seq, item)
    budget -= size
  }
  return [...selected.values()].sort((a, b) => a.source.seq - b.source.seq)
}
