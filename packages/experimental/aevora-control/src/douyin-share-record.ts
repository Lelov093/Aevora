/** Local clarification of one public Douyin video reply. */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment/types'
import { z } from 'zod'

/** Log-only correction referring to the previous reply and its saved frame. */
export const DOUYIN_SHARE_CORRECTION = 'plugin:aevora-control/douyin-share-correction' as const

/** Explicitly supplied text and source events for a correction in the current Session. */
export const douyinShareCorrectionInput = z.strictObject({
  replySeq: z.number().int().nonnegative(),
  frameSeq: z.number().int().nonnegative(),
  observation: z.string().trim().min(1).max(640),
  inference: z.string().trim().min(1).max(640),
})

/** A native attachment reference matching the image block recorded with the source frame. */
export const douyinFrameAttachment = z.strictObject({
  attachmentId: z.string().regex(/^sha256:[0-9a-f]{64}$/u).transform(brandString<ImageAttachmentRef['attachmentId']>),
  mediaType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/gif']),
  bytes: z.number().int().positive(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
})

/** The shared Host and Chat record schema. Only a canonical Douyin video ID identifies the source. */
export const douyinShareCorrectionSchema = douyinShareCorrectionInput.extend({
  videoId: z.string().regex(/^\d{8,30}$/u),
  attachment: douyinFrameAttachment,
})

/** The correction row and its existing source attachment. */
export type DouyinShareCorrection = z.infer<typeof douyinShareCorrectionSchema>

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    /** Local correction with no provider message or new media. */
    'plugin:aevora-control/douyin-share-correction': DouyinShareCorrection
  }
}
