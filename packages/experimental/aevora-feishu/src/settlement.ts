/** Classify one Feishu create-message response without retaining raw provider content. @module */

import { z } from 'zod'
import { outcomeSchema, type FeishuOutboundOutcome } from './receipt.ts'

/** Response from one Feishu create attempt, before trusting its payload. */
export interface FeishuDispatchResponse {
  readonly status: number
  readonly body: unknown
}

const codeSchema = z.object({ code: z.number().int(), data: z.unknown().optional() })
const dataSchema = z.object({ data: z.object({
  message_id: z.string(), chat_id: z.string(), create_time: z.string().regex(/^\d{1,16}$/),
  msg_type: z.literal('text').optional(),
  sender: z.object({ id: z.string(), id_type: z.literal('app_id'), tenant_key: z.string().optional() }).optional(),
}) })
const emptyData = z.strictObject({})
// Documented create-message validation or permission failures before creation.
const rejectedCodes = new Set([230001, 230006, 230013, 230027, 230034, 230035])

/**
 * Require a documented terminal refusal or a matching creation receipt.
 * @param response - HTTP status and decoded body from the original attempt.
 * @param target - approved app, tenant and private chat.
 * @param observedAt - local time the response was observed.
 * @returns the safe outcome recorded in the Session.
 */
export function settleResponse(
  response: FeishuDispatchResponse, target: { appId: string; tenantKey: string; chatId: string }, observedAt: number,
): FeishuOutboundOutcome {
  const envelope = codeSchema.safeParse(response.body).data
  if (response.status === 400 && envelope !== undefined && rejectedCodes.has(envelope.code)
    && (envelope.data == null || emptyData.safeParse(envelope.data).success)) {
    return { status: 'rejected', code: envelope.code, observedAt }
  }
  if (response.status === 200 && envelope?.code === 0) {
    const data = dataSchema.safeParse(response.body).data?.data
    const sender = data?.sender
    if (data?.chat_id === target.chatId && (sender === undefined || (sender.id === target.appId
      && (sender.tenant_key === undefined || sender.tenant_key === target.tenantKey)))) {
      const created = outcomeSchema.safeParse({ status: 'created', messageId: data.message_id, createdAt: Number(data.create_time), observedAt })
      if (created.success) return created.data
    }
  }
  return { status: 'unknown', reason: 'unverified-response', observedAt }
}
