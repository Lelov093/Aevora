/** Wire projection of the one outbound Feishu operation in a test Session. @module */

import type { Branded } from '@deepseek-ai/dsh-brand'
import type { SessionProjectionSummaryExcluded } from '@deepseek-ai/dsh-session-projection/types'
import { z } from 'zod'

const timestamp = z.number().int().nonnegative().max(8_640_000_000_000_000)

/** Stable identity of one locally approved Feishu creation attempt. */
export type FeishuOperationId = Branded<'FeishuOperationId'>

/** Feishu's external identity of one created message. */
export type FeishuSentMessageId = Branded<'FeishuSentMessageId'>

/** Accept an operation UUID at a persisted record or projection boundary. */
export const operationIdSchema = z.uuid().transform(value => value as FeishuOperationId)
const sentMessageId = z.string().regex(/^om_[a-zA-Z0-9_-]{1,252}$/).transform(value => value as FeishuSentMessageId)

/** Retained provider evidence or the reason no reliable outcome is available. */
export const outcomeSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('created'), messageId: sentMessageId, createdAt: timestamp, observedAt: timestamp }),
  z.object({ status: z.literal('rejected'), code: z.number().int(), observedAt: timestamp }),
  z.object({ status: z.literal('undispatched'), observedAt: timestamp }),
  z.object({ status: z.literal('unknown'), reason: z.enum(['interrupted', 'cancelled', 'no-response', 'unverified-response']), observedAt: timestamp }),
])

/** Validated result retained for one dispatch. */
export type FeishuOutboundOutcome = z.infer<typeof outcomeSchema>

/** The Client view contains the operation facts needed to verify the original direct chat. */
export const outboundReceiptSchema = z.object({
  operationId: operationIdSchema, turn: z.number().int().positive(), recipient: z.string().min(1).max(256),
  testCode: z.string().regex(/^C204-[0-9A-F]{8}$/), outcome: outcomeSchema,
})

/** Redacted receipt for the initiating Session and turn. */
export type FeishuOutboundReceipt = z.infer<typeof outboundReceiptSchema>

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** One test receipt visible only within its Session. */
    'aevora-feishu/outbound': SessionProjectionSummaryExcluded<FeishuOutboundReceipt> | null
  }
}
