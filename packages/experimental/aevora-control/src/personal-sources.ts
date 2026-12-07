/** Eligibility of Session evidence for the companion's diary, personal memory, packing and learning. */
import type { Context } from '@deepseek-ai/cordis'
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import { z } from 'zod'

const diary = z.object({ sources: z.array(z.object({ seq: z.number().int() })).optional(), readSeq: z.number().int().optional() })
const sourceList = z.object({ sources: z.array(z.object({ seq: z.number().int(), sessionId: z.string().optional() })) })
const feedback = z.object({ sessionId: z.string(), item: z.object({ messageId: z.string(), version: z.string() }) })
const deleted = z.object({ sessionId: z.string(), messageId: z.string() })

function currentFeedback(sessionId: string, events: readonly SessionEvent[]) {
  const current = new Map<string, number>()
  for (const event of events) {
    const type: string = event.type
    if (type === 'feedback/message-put') {
      const data = feedback.safeParse(event.data).data
      if (data?.sessionId === sessionId) current.set(data.item.messageId, event.seq)
    } else if (type === 'feedback/message-delete') {
      const data = deleted.safeParse(event.data).data
      if (data?.sessionId === sessionId) current.delete(data.messageId)
    }
  }
  return current
}

/** Resolve the source chain once per Session read, including copied surface messages and feedback on them. */
export function personalSources(sessionId: string, events: readonly SessionEvent[]) {
  const ratings = currentFeedback(sessionId, events)
  const allowed = new Map<number, boolean>(), assistant = new Map<string, number>()
  let personalTurn = true
  for (const event of events) {
    const type: string = event.type
    let eligible = true
    if (type.startsWith('plugin:aevora-control/qq-')) {
      eligible = type === 'plugin:aevora-control/qq-owner-message'
        || (type === 'plugin:aevora-control/qq-audience-message' && z.object({ access: z.literal('owner'), sessionId: z.literal(sessionId) }).safeParse(event.data).success)
    } else if (type === 'plugin:conscious-ocean/call' || type === 'plugin:conscious-ocean/call-result' || type === 'plugin:conscious-ocean/call-adapter') {
      const data = z.object({ ownerSeq: z.int().optional(), callSeq: z.int().optional() }).safeParse(event.data).data
      const seq = data?.ownerSeq ?? data?.callSeq
      eligible = seq !== undefined && allowed.get(seq) === true
    } else if (type === 'feedback/message-put') {
      const data = feedback.safeParse(event.data).data
      const seq = data && assistant.get(data.item.messageId)
      eligible = !!data && ratings.get(data.item.messageId) === event.seq && seq !== undefined && allowed.get(seq) === true
    } else if (type === 'plugin:aevora-control/diary-page' || type === 'plugin:aevora-control/private-diary') {
      const data = diary.safeParse(event.data).data
      eligible = !!data && (data.sources?.every(s => allowed.get(s.seq)) ?? (data.readSeq === undefined || allowed.get(data.readSeq) === true))
    } else if (event.data && typeof event.data === 'object' && 'sources' in event.data) {
      const parsed = sourceList.safeParse(event.data).data
      eligible = !!parsed && parsed.sources.length > 0 && parsed.sources.every(s => (!s.sessionId || s.sessionId === sessionId) && allowed.get(s.seq))
    }
    if (event.sourceEventSeqs) eligible &&= event.sourceEventSeqs.every(seq => allowed.get(seq))
    if (event.type === 'turn/start') personalTurn = true
    if (event.type === 'user/message' || event.type === 'tool/result') personalTurn &&= eligible
    if (event.type === 'assistant/message') eligible &&= personalTurn
    allowed.set(event.seq, eligible)
    if (event.type === 'assistant/message') assistant.set(event.data.message.id, event.seq)
  }
  return (seq: number) => allowed.get(seq) === true
}

/** Return current feedback references admissible as inputs to personal learning in this Session. */
export function learningFeedbackSources(sessionId: string, events: readonly SessionEvent[]) {
  const eligible = personalSources(sessionId, events)
  return events.flatMap(event => {
    if (String(event.type) !== 'feedback/message-put' || !eligible(event.seq)) return []
    const { item } = feedback.parse(event.data)
    return [{ sessionId, eventSeq: Number(event.seq), messageId: item.messageId, version: item.version }]
  })
}

/** Check exact source Sessions at consumption time. The policy stays active when the QQ gateway is disabled. */
export function installPersonalSourcePolicy(ctx: Context) {
  ctx.on('memory/check-personal-sources', async (sources, exclude) => {
    const grouped = new Map<string, typeof sources[number][]>()
    for (const source of sources) {
      if (source.eventSeq === undefined) continue
      if (!source.sessionId) { exclude(source); continue }
      const group = grouped.get(source.sessionId) ?? []
      group.push(source)
      grouped.set(source.sessionId, group)
    }
    for (const [id, refs] of grouped) {
      const sid = SessionId(id), live = ctx.sessions.get(sid)
      let events: readonly SessionEvent[] = []
      if (live) events = live.snapshotEvents()
      else if (await ctx.sessionPersistence.stat(sid)) {
        await using reader = await ctx.sessionPersistence.open(sid, 'read')
        events = (await reader.read(0)).events
      }
      const eligible = personalSources(id, events)
      for (const ref of refs) if (!eligible(ref.eventSeq!)) exclude(ref)
    }
  })
}
