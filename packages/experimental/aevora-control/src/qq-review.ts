/** Desktop-only lookup of an explicitly selected QQ recipient and Session range. */
import { pluginRecordOf, type SessionEvent } from '@deepseek-ai/dsh-session'
import type { LlmCallConfig, Message } from '@deepseek-ai/dsh-llm'
import { z } from 'zod'
import { qqAudienceMessageOf, type QqAudience, type QqSourceRef } from './qq-audience.ts'
import type { QqReviewAnswer, QqReviewRow } from './qq-social-types.ts'

export const QQ_REVIEW_REQUEST = 'plugin:aevora-control/qq-review-request' as const
export const QQ_REVIEW_RESULT = 'plugin:aevora-control/qq-review-result' as const
const ref = z.object({ sessionId: z.string(), seq: z.int(), revision: z.int() })
const delivery = z.object({ replyTo: z.string(), status: z.enum(['pending', 'unknown', 'sent']), receipt: z.string().exactOptional() })
const answer = z.object({ question: z.string(), text: z.string(), sources: z.array(ref), at: z.number() })
export const citedAnswer = z.object({ answer: z.string().trim().min(1), citations: z.array(z.int()).min(1) })
declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    'plugin:aevora-control/qq-desktop-delivery': QqAudience & { requestSeq: number; replyTo: string; status: 'pending' | 'unknown' | 'sent'; receipt?: string }
    'plugin:aevora-control/qq-review-request': QqAudience & { destination: 'desktop' | 'qq'; question: string; messages: Message[]; config: LlmCallConfig; sources: QqSourceRef[] }
    'plugin:aevora-control/qq-review-result': QqAudience & QqReviewAnswer & { destination: 'desktop' | 'qq'; requestSeq: number }
  }
}

function matches(a: QqAudience, data: Record<string, unknown>) {
  return data.access === 'external' && data.profile === a.profile && data.partner === a.partner && data.appId === a.appId
    && data.kind === a.kind && data.peer === a.peer && data.sessionId === a.sessionId && data.accountRevision === a.accountRevision && data.generation === a.generation
}

/** Return only this grant's own committed originals, shared text and prior desktop answers. */
export function reviewHistory(events: readonly SessionEvent[], audience: QqAudience) {
  const rows: QqReviewRow[] = [], answers: QqReviewAnswer[] = []
  let lastDelivery: z.infer<typeof delivery> | undefined
  const received = new Map<number, string>(), delivered = new Set<string>()
  for (const event of events) {
    const data = qqAudienceMessageOf(event)
    if (data && matches(audience, data)) {
      rows.push({ sessionId: audience.sessionId, seq: event.seq, revision: data.revision, at: data.at, sender: data.sender, text: data.text,
        direction: data.delivery.kind, own: data.delivery.kind === 'sent' || (data.delivery.kind === 'legacy' && !!data.delivery.own) })
      if (data.delivery.kind === 'received') received.set(event.seq, data.delivery.messageId)
      if (data.delivery.kind === 'sent') delivered.add(data.delivery.replyTo)
      continue
    }
    const record = pluginRecordOf(event)
    if ((record?.type !== QQ_REVIEW_RESULT && record?.type !== 'plugin:aevora-control/qq-desktop-delivery') || !record.data || typeof record.data !== 'object') continue
    const value = z.record(z.string(), z.unknown()).safeParse(record.data).data
    if (!value || !matches(audience, value)) continue
    if (record.type === 'plugin:aevora-control/qq-desktop-delivery') { lastDelivery = delivery.safeParse(value).data; continue }
    if (value.destination !== 'desktop') continue
    const result = answer.safeParse(value).data
    if (result?.sources.length) answers.push(result)
  }
  return { rows, answers, received, delivered, lastDelivery }
}
