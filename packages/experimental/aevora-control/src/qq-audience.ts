/** QQ records with an immutable recipient, independent of the Session used for storage. */
import { z } from 'zod'
import { pluginRecordOf, type Session, type SessionEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { qqHistoryLine } from './qq-context.ts'

export const QQ_AUDIENCE_MESSAGE = 'plugin:aevora-control/qq-audience-message' as const
export const QQ_AUDIENCE_MATERIAL = 'plugin:aevora-control/qq-audience-material' as const
/** Original QQ recipient and grant recorded in the Session and the Profile's incoming receipt. */
export const qqAudienceAddress = z.object({ profile: z.string().min(1), partner: z.string().min(1), appId: z.string().min(1),
  kind: z.enum(['private', 'group']), peer: z.string().min(1), sessionId: z.string().min(1),
  accountRevision: z.int(), generation: z.int(), revision: z.int(), access: z.enum(['owner', 'external']) })
export type QqAudience = z.infer<typeof qqAudienceAddress>
const reference = z.object({ sessionId: z.string(), seq: z.int().nonnegative(), revision: z.int() })
export type QqSourceRef = z.infer<typeof reference>
const message = qqAudienceAddress.extend({ sender: z.string().min(1), text: z.string(), at: z.number(),
  index: z.string().optional(), quote: z.string().optional(), quoteText: z.string().optional(), addressedElsewhere: z.boolean().optional(),
  delivery: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('received'), messageId: z.string().min(1) }),
    z.object({ kind: z.literal('sent'), messageId: z.string().min(1), replyTo: z.string().min(1) }),
    z.object({ kind: z.literal('shared') }), z.object({ kind: z.literal('legacy'), position: z.int().nonnegative(), own: z.boolean().optional() }),
  ]) })
const material = qqAudienceAddress.extend({ kindOfMaterial: z.enum(['summary', 'retrieval', 'memory']), text: z.string().min(1),
  sources: z.array(reference).min(1) })
declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    'plugin:aevora-control/qq-audience-message': z.infer<typeof message>
    'plugin:aevora-control/qq-audience-material': z.infer<typeof material>
  }
}

const evidence = qqHistoryLine.extend({ ref: reference, sources: z.array(reference).optional() })
export type QqEvidence = z.infer<typeof evidence>
const stateSchema = z.object({ sessionId: z.string(), byAudience: z.record(z.string(), z.array(evidence)) })
export type QqEvidenceState = z.infer<typeof stateSchema>
function key(a: QqAudience) {
  return JSON.stringify([a.profile, a.partner, a.appId, a.kind, a.peer, a.accountRevision, a.generation])
}
/** Decode a stored QQ message and its delivery fields. Historical and unrelated records may have other payloads. */
export function qqAudienceMessageOf(event: SessionEvent) {
  const record = pluginRecordOf(event)
  return record?.type === QQ_AUDIENCE_MESSAGE ? message.safeParse(record.data).data : undefined
}

/** Only the target Session's rows for this exact grant lifetime participate in recall. */
export function audienceEvidence(state: QqEvidenceState, a: QqAudience): readonly QqEvidence[] {
  return a.access === 'external' && a.sessionId === state.sessionId ? state.byAudience[key(a)] ?? [] : []
}

/** Build the bounded, replayable index. Originals and confirmed receipts remain in the Session. */
export function audienceProjection(limit: number): ProjectionDefinition<'aevora-control/qq-audience', QqEvidenceState> {
  return {
    key: 'aevora-control/qq-audience', stateVersion: 1, stateSchema,
    init: header => ({ sessionId: header.id, byAudience: {} }),
    apply(state, event) {
      const record = pluginRecordOf(event)
      if (record?.type !== QQ_AUDIENCE_MESSAGE && record?.type !== QQ_AUDIENCE_MATERIAL) return state
      const data = record.type === QQ_AUDIENCE_MESSAGE ? message.safeParse(record.data).data : material.safeParse(record.data).data
      if (!data || data.sessionId !== state.sessionId || data.access !== 'external') return state
      const id = key(data), rows = state.byAudience[id] ?? []
      const ref = { sessionId: data.sessionId, seq: Number(event.seq), revision: data.revision }
      let next: QqEvidence
      if ('delivery' in data) {
        next = { sender: data.sender, text: data.text, ref, own: data.delivery.kind === 'sent' || (data.delivery.kind === 'legacy' && data.delivery.own === true),
          ...(data.index && { index: data.index }), ...(data.addressedElsewhere && { addressedElsewhere: true }) }
      } else {
        // Records are immutable. An absent, foreign or stale dependency cannot authorize a derived text.
        const sources = new Map<number, QqSourceRef>()
        for (const source of data.sources) {
          const basis = rows.find(row => row.ref.seq === source.seq && row.ref.revision === source.revision && row.ref.sessionId === source.sessionId)
          if (!basis) return state
          for (const root of basis.sources ?? [basis.ref]) sources.set(root.seq, root)
        }
        next = { sender: data.kindOfMaterial, text: data.text, ref, sources: [...sources.values()] }
      }
      return { ...state, byAudience: { ...state.byAudience, [id]: [...rows, next].slice(-limit) } }
    },
  }
}

export function sourceRef(session: Session, seq: number, revision: number): QqSourceRef {
  return { sessionId: session.id, seq, revision }
}
