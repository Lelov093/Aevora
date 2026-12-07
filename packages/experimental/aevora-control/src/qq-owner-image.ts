/** Recent owner-visible PNGs and delivery receipts available without opening unrelated history. */
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { pluginRecordOf } from '@deepseek-ai/dsh-session'
import { z } from 'zod'
import { QQ_OWNER_IMAGE_DELIVERY, qqOwnerImageChoice, qqOwnerImageDelivery } from './qq-owner-image-record.ts'
import { qqMediaChoice } from './qq-owner-media-record.ts'

const schema = z.object({ choices: z.array(qqOwnerImageChoice), deliveries: z.array(qqOwnerImageDelivery), media: z.array(qqMediaChoice) })
/** Reconstructed owner-image selection and acknowledgement state. */
export type QqOwnerImages = z.infer<typeof schema>
const recentLimit = 30

/** Keep the recent chooser and idempotency receipts in the Session that owns them. */
export const qqOwnerImages = {
  key: 'aevora-control/qq-owner-images', stateVersion: 2, stateSchema: schema,
  init: () => ({ choices: [], deliveries: [], media: [] }),
  apply(state, event) {
    const record = pluginRecordOf(event)
    if (record?.type === QQ_OWNER_IMAGE_DELIVERY) {
      const delivery = qqOwnerImageDelivery.safeParse(record.data).data
      return delivery ? { ...state, deliveries: [...state.deliveries.filter(item => item.id !== delivery.id), delivery].slice(-recentLimit) } : state
    }
    let { choices, media } = state
    if ('surfaceOp' in event && event.surfaceOp && event.surfaceOp !== 'append') {
      const { startSeq, endSeq } = event.surfaceOp
      if (choices.some(row => row.seq >= startSeq && row.seq <= endSeq)) {
        choices = choices.filter(row => row.seq < startSeq || row.seq > endSeq)
      }
      if (media.some(row => row.seq >= startSeq && row.seq <= endSeq)) {
        media = media.filter(row => row.seq < startSeq || row.seq > endSeq)
      }
    }
    const content = event.type === 'user/message' && event.data.source.kind === 'user' ? event.data.content
      : event.type === 'assistant/message' && !event.data.interrupted ? event.data.message.content : []
    const added = content.flatMap((block, index) => {
      if (block.type !== 'image' || block.attachment.mediaType !== 'image/png') return []
      const source = qqOwnerImageChoice.safeParse({ seq: event.seq, index, time: event.time, attachment: block.attachment }).data
      return source ? [source] : []
    })
    if (added.length) choices = [...choices, ...added].slice(-recentLimit)
    const remoteUser = event.type === 'user/message' && ('principal' in event.data.source || 'audienceWake' in event.data.source)
    const mediaAdded = remoteUser ? [] : content.flatMap((block, index) => {
      if (block.type !== 'image' && block.type !== 'file') return []
      const choice = qqMediaChoice.safeParse({ seq: event.seq, index, bytes: { storage: block.type, ref: block.attachment } }).data
      return choice ? [choice] : []
    })
    if (mediaAdded.length) media = [...media, ...mediaAdded].slice(-recentLimit)
    return choices === state.choices && media === state.media ? state : { ...state, choices, media }
  },
} satisfies ProjectionDefinition<'aevora-control/qq-owner-images', QqOwnerImages>
