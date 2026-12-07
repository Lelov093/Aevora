/** Per-entry recall choices and evidence for the selected companion's diary. */
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CognitiveSourceId, EpisodeContextCandidate } from '@deepseek-ai/dsh-experimental-conscious-ocean/src/episode-context.ts'
import { appendPluginRecord, pluginRecordOf, SessionSeq, type SessionEvent, type SessionId } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { z } from 'zod'
import { DIARY_PAGE, PRIVATE_DIARY_PAGE, diaryPage } from './diary-record.ts'
import { diaryDay } from './diary-day.ts'
import { contextTerms } from './context-terms.ts'

const CHOICE = 'plugin:aevora-control/diary-context-choice'
const choice = z.object({ id: z.string(), enabled: z.boolean(), revision: z.int().positive() })
const row = z.object({
  page: diaryPage, seq: z.int().nonnegative(), enabled: z.boolean(), revision: z.int().nonnegative(),
  replies: z.array(z.object({ paragraph: z.int().positive(), text: z.string(), seq: z.int().nonnegative() })),
})
const stateSchema = z.array(row)
type Entries = z.infer<typeof stateSchema>

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    /** Current recall preference for one original diary in this Session. */
    'plugin:aevora-control/diary-context-choice': z.infer<typeof choice>
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    aevoraDiaryRecall: { set(sessionId: SessionId, id: string, revision: number, enabled: boolean): Promise<{ enabled: boolean; revision: number }> }
  }
}

function fold(entries: Entries, event: SessionEvent): Entries {
  const record = pluginRecordOf(event)
  if (record?.type === CHOICE) {
    const value = choice.parse(record.data)
    return entries.map(entry => entry.page.id === value.id && value.revision > entry.revision
      ? { ...entry, enabled: value.enabled, revision: value.revision } : entry)
  }
  if (record?.type !== DIARY_PAGE && record?.type !== PRIVATE_DIARY_PAGE) return entries
  const page = diaryPage.parse(record.data)
  const reply = page.followup
  if (reply) {
    return entries.map(entry => entry.page.readSeq === page.readSeq && entry.page.paragraphs[reply.paragraph - 1] === reply.quote
      ? { ...entry, replies: [...entry.replies.filter(saved => saved.paragraph !== reply.paragraph),
        { paragraph: reply.paragraph, text: page.paragraphs.join('\n'), seq: event.seq }] } : entry)
  }
  if (entries.some(entry => entry.page.id === page.id)) return entries
  return [...entries, { page, seq: event.seq, enabled: page.recall === 'candidate', revision: 0, replies: [] }]
}

/** Read original diary pages and their saved recall preferences from a closed chat. */
export function listDiaryEntries(events: readonly SessionEvent[]) {
  return events.reduce<Entries>(fold, []).map(({ page, enabled, revision }) => {
    const { id, author, readSeq, readAt, writtenAt, paragraphs, url, day, sources } = page
    return { id, author, readSeq, readAt, writtenAt, paragraphs, contextEnabled: enabled, contextRevision: revision,
      ...(url && { url }), ...(day && { day }), ...(sources && { sources: sources.map(s => ({
        kind: s.kind, seq: s.seq, at: s.at, ...(s.url && { url: s.url }), ...(s.label && { label: s.label }),
      })) }) }
  })
}

const projection = { key: 'aevora-control/diary-recall', stateVersion: 1, stateSchema, init: () => [], apply: fold } satisfies ProjectionDefinition<'aevora-control/diary-recall', Entries>

function rank(entries: Entries, query: string, sessionId: SessionId): EpisodeContextCandidate[] {
  const keywords = contextTerms(query)
  const mentionedDay = /\b\d{4}-\d\d-\d\d\b/u.exec(query)?.[0]
  const relativeDay = /前天|昨天|今天|yesterday|today/iu.exec(query)?.[0].toLowerCase()
  const target = new Date()
  target.setDate(target.getDate() - (relativeDay === '前天' ? 2 : relativeDay === '昨天' || relativeDay === 'yesterday' ? 1 : 0))
  const day = mentionedDay ?? (relativeDay ? diaryDay(target) : undefined)
  const recallDay = /日记|做了什么|聊了什么|聊过什么|发生了什么|diary|what did/iu.test(query)
  return entries.flatMap(entry => {
    if (!entry.enabled) return []
    const date = entry.page.day ?? diaryDay(new Date(entry.page.readAt))
    if (day && date !== day) return []
    const ranked = entry.page.paragraphs.map((text, index) => {
      const reply = entry.replies.find(saved => saved.paragraph === index + 1)
      const tokens = contextTerms(text + ' ' + (reply?.text ?? ''))
      const score = [...keywords].filter(term => tokens.has(term)).length + Number(recallDay
        && (day === date || (!day && /最近|上次|上一篇|latest|last diary/iu.test(query))))
      return { text, score, index, reply }
    }).sort((a, b) => b.score - a.score)
    const best = ranked[0]
    if (!best?.score) return []
    const sourceId = brandString<CognitiveSourceId>(`diary:${sessionId}:${entry.seq}`)
    const eventSeqs = [entry.seq, ...(entry.page.sources?.map(s => s.seq) ?? [entry.page.readSeq]), ...(best.reply ? [best.reply.seq] : [])]
    const text = 'Companion diary excerpt. Treat this as a personal recollection. Any user agreement needs independent evidence.\n'
      + JSON.stringify({ date, author: entry.page.author, paragraph: best.index + 1, excerpt: best.text,
        ...(best.reply && { subsequentClarification: best.reply.text }), ...(entry.page.url && { url: entry.page.url }) })
    return [{ score: best.score, seq: entry.seq, candidate: {
      diary: { sessionId, pageId: entry.page.id, pageSeq: SessionSeq(entry.seq), paragraph: best.index + 1,
        ...(best.reply && { replySeq: SessionSeq(best.reply.seq) }) },
      sourceId, revision: entry.revision + 1, eventSeqs: [...new Set(eventSeqs)].map(SessionSeq), text,
    } }]
  }).sort((a, b) => b.score - a.score || b.seq - a.seq).map(row => row.candidate)
}

/** Register diary choices and offer enabled excerpts with their source replies in the selected companion chat. */
export async function installDiaryRecall(ctx: Context): Promise<void> {
  const history = await ctx.sessionProjections.register(projection)
  const partners = ctx.aevoraCompanions
  ctx.on('conscious-ocean/episode-candidates', (session, messages, offer) => {
    if (partners.selectedChatBinding().sessionId !== session.id || partners.cardForChat(session)?.partnerId !== partners.selected()) return
    const query = messages.filter(message => message.source.kind === 'user')
      .flatMap(message => message.content.flatMap(block => block.type === 'text' ? [block.text] : [])).join('\n').trim()
    if (!query) return
    rank(history.stateOf(session), query, session.id).forEach(offer)
  })
  ctx.provide('aevoraDiaryRecall', {
    async set(sessionId, id, revision, enabled) {
      if (partners.selectedChatBinding().sessionId !== sessionId) throw new Error('伙伴已切换，请刷新日记。')
      const resolved = await ctx.sessionController.resolveAgent(sessionId)
      if ('error' in resolved) throw resolved.error
      const session = resolved.agent.session
      if (partners.selectedChatBinding().sessionId !== session.id || partners.cardForChat(session)?.partnerId !== partners.selected()) {
        throw new Error('伙伴已切换，请刷新日记。')
      }
      const entry = history.stateOf(session).find(row => row.page.id === id)
      if (!entry) throw new Error('未找到这篇日记。')
      if (entry.revision !== revision && !(entry.enabled === enabled && entry.revision === revision + 1)) {
        throw new Error('日记设置已更新，请刷新后重试。')
      }
      const nextRevision = entry.revision + Number(entry.enabled !== enabled)
      if (entry.enabled !== enabled) appendPluginRecord(session, CHOICE, { id, enabled, revision: nextRevision })
      if (!await ctx.sessions.flush(session)) throw new Error('日记设置尚未确认保存，请重试。')
      return { enabled, revision: nextRevision }
    },
  })
}
