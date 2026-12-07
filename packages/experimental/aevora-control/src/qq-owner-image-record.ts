/** Durable picture delivery facts and the exact source selected in the Desktop. */
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment/types'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session/types'
import { z } from 'zod'

/** An idempotency key for one explicit send action. */
export type QqOwnerImageActionId = Branded<'aevora-qq-owner-image-action'>
/** Log event for a selected image and its QQ outcome. */
export const QQ_OWNER_IMAGE_DELIVERY = 'plugin:aevora-control/qq-owner-image-delivery' as const

const attachmentId = z.string().min(1).transform(brandString<ImageAttachmentRef['attachmentId']>)

/** Native raster reference for a previewable attachment already owned by the Session. */
export const qqRasterAttachment = z.object({
  attachmentId, mediaType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']), bytes: z.int().positive(),
  width: z.int().positive(), height: z.int().positive(), name: z.string().exactOptional(),
  originalDimensions: z.object({ width: z.int().positive(), height: z.int().positive() }).exactOptional(),
})
const pngAttachment = qqRasterAttachment.extend({ mediaType: z.literal('image/png') })

/** A PNG held by a committed native message in the bound Session. */
export const qqOwnerImageChoice = z.object({
  seq: z.int().nonnegative().transform(SessionSeq), index: z.int().nonnegative(), time: z.number(), attachment: pngAttachment,
})

/** The client identifies the visible occurrence and the previewed attachment. */
export const qqOwnerImageRequest = z.object({
  id: z.uuid().transform(brandString<QqOwnerImageActionId>),
  seq: z.int().nonnegative().transform(SessionSeq), index: z.int().nonnegative(), attachmentId,
})

/** An upload result is separate from the acknowledgement that a QQ message was created. */
export const qqOwnerImageResult = z.discriminatedUnion('status', [
  z.object({ status: z.literal('sent'), receipt: z.string().min(1) }),
  z.object({ status: z.enum(['failed', 'unknown']) }),
])

/** Durable audit record in the Session that supplied the image. */
export const qqOwnerImageDelivery = qqOwnerImageRequest.omit({ attachmentId: true }).extend({
  sessionId: z.string().min(1).transform(SessionId), appId: z.string(), peer: z.string(),
  accountRevision: z.int(), revision: z.int(), attachment: pngAttachment,
  uploadReceipt: z.string().min(1).exactOptional(),
  outcome: z.union([z.object({ status: z.literal('pending') }), qqOwnerImageResult]),
})
/** Image and its source event for the chooser. */
export type QqOwnerImageChoice = z.infer<typeof qqOwnerImageChoice>
/** Coordinates and operation id for a Desktop send action. */
export type QqOwnerImageRequest = z.infer<typeof qqOwnerImageRequest>
/** Final platform outcome returned to the chooser. */
export type QqOwnerImageResult = z.infer<typeof qqOwnerImageResult>
/** Owner-only delivery data rendered in the source Session. */
export type QqOwnerImageDelivery = z.infer<typeof qqOwnerImageDelivery>

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    /** One explicit owner-only delivery and its outcome, with no retained upload token. */
    'plugin:aevora-control/qq-owner-image-delivery': QqOwnerImageDelivery
  }
}
