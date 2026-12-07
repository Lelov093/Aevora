/** Official QQ Bot gateway for direct and group events. */
import { ApiError, MediaFileType, QQBot, type InboundMessage, type ReplyTarget } from '@tencent-connect/qqbot-nodejs'
import { getNextMsgSeq } from '@tencent-connect/qqbot-nodejs/protocol'
import { qqInboundAttachments, type QqInboundAttachment } from './qq-inbound-media.ts'
import type { QqOwnerImageResult } from './qq-owner-image-record.ts'

/** Stable identities and message addressing supplied by the authenticated gateway. */
export interface QqIncoming {
  kind: 'private' | 'group'
  peer: string
  sender: string
  id: string
  at: number
  text: string
  addressed: boolean
  addressedElsewhere: boolean
  index?: string
  quote: string
  /** Text on this inbound quote element. An empty string denotes a quote without readable text. */
  quoteText?: string
  /** Deferred private media access. Only a confirmed owner binding may open these attachments. */
  attachments?: readonly QqInboundAttachment[]
}

/** Read only the original carried by this group reply, never a different element or global cache entry.
 * @param msg - Normalized official gateway event.
 * @returns Fields to persist with this incoming message.
 */
export function groupQuoteFields(msg: Pick<InboundMessage, 'kind' | 'msgType' | 'refMsgIdx' | 'msgElements'>) {
  const quote = msg.refMsgIdx ?? ''
  if (msg.kind !== 'group' || (!quote && msg.msgType !== 103)) return { quote }
  const elements = msg.msgElements ?? []
  const matching = elements.filter(el => quote && el.msg_idx === quote)
  const element = matching.length === 1 ? matching[0] :
    elements.length === 1 && !elements[0]?.msg_idx ? elements[0] : undefined
  return { quote, quoteText: element?.content?.trim() ?? '' }
}

/** @param msg - Event normalized by the official QQ SDK.
 * @param target - Passive reply route supplied by the SDK.
 * @param token - Access token provider for the event's media endpoint.
 * @returns A message and its deferred media reader when the event can be processed.
 */
export function qqIncoming(msg: InboundMessage, target: ReplyTarget, token: () => Promise<string>): QqIncoming | undefined {
  const group = msg.kind === 'group'
  if ((!group && msg.kind !== 'c2c') || msg.author.isBot) return
  const peer = group ? msg.groupOpenid : msg.author.id
  if (!peer || !msg.messageId || !msg.author.id || target.targetId !== peer || target.msgId !== msg.messageId
    || target.scope !== (group ? 'group' : 'c2c')) return
  const text = typeof msg.content === 'string' ? msg.content.trim() : ''
  const attachments = group ? [] : qqInboundAttachments(msg.attachments, token)
  if (!text && !attachments.length) return
  const addressed = !group || msg.rawEventType === 'GROUP_AT_MESSAGE_CREATE' || !!msg.mentions?.some(m => m.is_you)
  return { kind: group ? 'group' : 'private', peer, sender: msg.author.id, id: msg.messageId, at: Date.parse(msg.timestamp),
    text, addressed, addressedElsewhere: !addressed && !!msg.mentions?.length,
    ...groupQuoteFields(msg), ...(msg.msgIdx && { index: msg.msgIdx }), ...(attachments.length > 0 && { attachments }) }
}

/** Internal group reply transport. The Host obtains the original target and message ID from a checked Session receipt. */
export type QqGroupReply = (peer: string, messageId: string, text: string) => Promise<{ id: string; index?: string }>

/** Media routing supplied by the Host after it resolves the owner and attachment. */
export interface QqMediaAddress {
  fileType: MediaFileType
  fileName?: string
  replyTo?: string
}

/** Prepare a private upload and defer message creation until the Host rechecks the grant. */
export type QqOwnerMediaUpload = (peer: string, bytes: Uint8Array, media?: QqMediaAddress) => Promise<{
  fileId?: string
  dispatch(beforeDispatch: () => void): Promise<QqOwnerImageResult>
}>

/** Use the installed QQ SDK for byte upload and a single private message creation.
 * @param bot - QQ client captured from this Profile's running connection.
 * @param signal - Lifetime of that connection.
 * @returns The owner-private upload route.
 */
export function qqOwnerMediaUpload(bot: Pick<QQBot, 'uploadMedia' | 'api' | 'apiClient'>, signal: AbortSignal): QqOwnerMediaUpload {
  return async (peer, bytes, media) => {
    signal.throwIfAborted()
    const upload = await bot.uploadMedia({ target: { scope: 'c2c', targetId: peer }, fileType: media?.fileType ?? MediaFileType.IMAGE,
      buffer: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), srvSendMsg: false,
      ...(media?.fileName && { fileName: media.fileName }) })
    const fileInfo = upload.file_info
    if (typeof fileInfo !== 'string' || !fileInfo) throw Error('QQ_IMAGE_UPLOAD_NO_MEDIA')
    return {
      ...(upload.file_uuid && { fileId: upload.file_uuid }),
      async dispatch(beforeDispatch) {
        const token = await bot.api.getToken()
        signal.throwIfAborted()
        beforeDispatch()
        try {
          const replyTo = media?.replyTo
          const reply = await bot.apiClient.request<{ id?: string }>(token, 'POST', '/v2/users/' + encodeURIComponent(peer) + '/messages',
            { msg_type: 7, msg_seq: replyTo ? getNextMsgSeq(replyTo) : 1, media: { file_info: fileInfo },
              ...(replyTo && { msg_id: replyTo }) })
          return typeof reply?.id === 'string' && reply.id.trim() ? { status: 'sent', receipt: reply.id } : { status: 'unknown' }
        } catch (error) {
          if (error instanceof ApiError && error.httpStatus >= 400 && error.httpStatus < 500 && error.httpStatus !== 408) {
            return { status: 'failed' }
          }
          throw error
        }
      },
    }
  }
}

/** Start an outbound gateway connection. Only the triggering conversation can receive its reply. */
export function connectQq(appId: string, secret: string, signal: AbortSignal,
  state: (ready: boolean, replyGroup?: QqGroupReply, uploadOwnerMedia?: QqOwnerMediaUpload) => void,
  receive: (message: QqIncoming, send: (text: string) => Promise<{ id: string; index?: string }>) => Promise<void>) {
  const bot = new QQBot({ appId, appSecret: secret, tokenBaseUrl: 'https://api.bot.qq.com', intents: 1 << 25 })
  const uploadOwnerMedia = qqOwnerMediaUpload(bot, signal)
  const replyGroup: QqGroupReply = async (peer, messageId, text) => {
    signal.throwIfAborted()
    const ack = await bot.sendText({ scope: 'group', targetId: peer, msgId: messageId }, text)
    return { id: ack.id, ...(ack.ext_info?.ref_idx && { index: ack.ext_info.ref_idx }) }
  }
  bot.on('ready', () => state(true, replyGroup, uploadOwnerMedia))
  bot.on('resumed', () => state(true, replyGroup, uploadOwnerMedia))
  bot.on('disconnected', () => state(false))
  bot.on('message', async (ctx, msg) => {
    const target = ctx.replyTarget
    const incoming = qqIncoming(msg, target, () => bot.api.getToken())
    if (!incoming) return
    await receive(incoming, async text => {
      const reply = await bot.sendText(target, text)
      return { id: reply.id, ...(reply.ext_info?.ref_idx && { index: reply.ext_info.ref_idx }) }
    })
  })
  return bot.start(signal)
}
