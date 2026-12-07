/** Session records for media queued by the companion and settled against the owner's private QQ. */
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import type { FileAttachmentRef } from '@deepseek-ai/dsh-attachment/types'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session/types'
import { z } from 'zod'
import { qqRasterAttachment } from './qq-owner-image-record.ts'

/** Stable operation identity within one Profile. */
export type QqMediaActionId = Branded<'aevora-qq-media-action'>

/** Ignorable event for one media operation and its observed outcome. */
export const QQ_OWNER_MEDIA_DELIVERY = 'plugin:aevora-control/qq-owner-media-delivery' as const

/** A verbatim file reference shared by QQ receipts and the original-message player. */
export const qqFileAttachment = z.object({
  attachmentId: z.string().min(1).transform(brandString<FileAttachmentRef['attachmentId']>),
  name: z.string().min(1), bytes: z.int().nonnegative(),
})
const type = z.enum(['image', 'sticker', 'voice', 'video', 'file'])
export type QqMediaType = z.infer<typeof type>

/** Immutable bytes selected from a native message or put into verbatim storage by the Host. */
export const qqMediaBytes = z.discriminatedUnion('storage', [
  z.object({ storage: z.literal('image'), ref: qqRasterAttachment }),
  z.object({ storage: z.literal('file'), ref: qqFileAttachment }),
])
export type QqMediaBytes = z.infer<typeof qqMediaBytes>

/** Source coordinate and immutable content owned by one live Session. */
export const qqMediaChoice = z.object({ seq: z.int().nonnegative().transform(SessionSeq), index: z.int().nonnegative(), bytes: qqMediaBytes })
export type QqMediaChoice = z.infer<typeof qqMediaChoice>

const usage = z.object({ inputTokens: z.number().nullable(), outputTokens: z.number().nullable(), characters: z.number().nullable() })
/** The file version sent to QQ, with its source occurrence when it came from the chat or a final deliverable. */
export const qqPreparedMedia = z.object({
  type, bytes: qqMediaBytes, name: z.string().min(1),
  source: z.object({ seq: z.int().nonnegative().transform(SessionSeq), index: z.int().nonnegative() }).exactOptional(),
  speech: z.object({ provider: z.string(), usage }).exactOptional(),
})
export type QqPreparedMedia = z.infer<typeof qqPreparedMedia>

/** Owner, Bot, private recipient and exact binding revisions captured with a request. */
export const qqMediaBinding = z.object({
  partner: z.string(), appId: z.string(), peer: z.string(), accountRevision: z.int(), revision: z.int(),
  ownerSession: z.string().min(1).transform(SessionId),
})
export type QqMediaBinding = z.infer<typeof qqMediaBinding>

const rejection = z.enum(['turn-incomplete', 'no-result', 'source-unavailable', 'media-invalid', 'limit', 'voice-unavailable',
  'binding-changed', 'connection-unavailable', 'platform-rejected', 'file-unavailable'])
export type QqMediaRejection = z.infer<typeof rejection>

/** Distinguish pre-dispatch or platform rejection from a message whose result could not be established. */
export const qqMediaOutcome = z.discriminatedUnion('status', [
  z.object({ status: z.literal('pending') }),
  z.object({ status: z.literal('sent'), receipt: z.string().min(1) }),
  z.object({ status: z.literal('failed'), reason: rejection }),
  z.object({ status: z.literal('unknown') }),
])
export type QqMediaOutcome = z.infer<typeof qqMediaOutcome>

/** Media operation facts retained with the originating task or chat. */
export const qqOwnerMediaDelivery = z.object({
  id: z.string().min(1).transform(brandString<QqMediaActionId>), sessionId: z.string().min(1).transform(SessionId),
  turn: z.int().positive(), request: z.string().min(1), binding: qqMediaBinding, media: qqPreparedMedia.exactOptional(),
  fileName: z.string().min(1).exactOptional(), uploadReceipt: z.string().min(1).exactOptional(), outcome: qqMediaOutcome,
})
export type QqOwnerMediaDelivery = z.infer<typeof qqOwnerMediaDelivery>

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    /** One proposed owner-private delivery and its final result, including the immutable media reference if prepared. */
    'plugin:aevora-control/qq-owner-media-delivery': QqOwnerMediaDelivery
  }
}
