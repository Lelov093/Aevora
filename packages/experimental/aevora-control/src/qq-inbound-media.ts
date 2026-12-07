/** Deferred attachment access scoped to an authenticated QQ private message. */
import type { InboundMessage } from '@tencent-connect/qqbot-nodejs'

type Source = NonNullable<InboundMessage['attachments']>[number]
export type QqInboundKind = 'image' | 'sticker' | 'voice' | 'video' | 'file'

/** One item from the gateway. Only the confirmed owner route can open it. */
export interface QqInboundAttachment {
  kind: QqInboundKind
  name?: string
  transcript?: string
  stickerLabel?: string
  download(maxBytes: number, signal: AbortSignal): Promise<{ data: Uint8Array; mediaType: string }>
}

/** An image could not be admitted to the selected conversation. */
export class QqImageError extends Error {
  constructor(readonly code: 'unavailable' | 'model-unsupported') { super(code) }
}

/** The attachment was absent, rejected, or exceeded an inbound limit. */
export class QqAttachmentError extends Error {
  constructor(readonly code: 'unavailable' | 'limit') { super(code) }
}

const privateMediaHost = 'multimedia.nt.qq.com.cn'
const publicMediaHosts = new Set(['c2cpicdw.qpic.cn', 'gchat.qpic.cn', 'p.qpic.cn', 'qqbot.ugcimg.cn', 'grouptalk.c2c.qq.com'])
// Names of common QQ system faces from the official Emoji object table.
const faces = new Map([[9, '大哭'], [14, '微笑'], [21, '可爱'], [49, '拥抱'], [66, '爱心'], [76, '赞'], [99, '鼓掌'],
  [182, '笑哭'], [264, '捂脸'], [271, '吃瓜'], [319, '比心'], [320, '庆祝']])

function faceLabel(value: unknown): string | undefined {
  if ((typeof value !== 'string' && typeof value !== 'number') || !/^\d{1,7}$/u.test(String(value))) return
  const id = Number(value), name = faces.get(id)
  return name ? `QQ 表情 ${name}` : `QQ 表情，编号 ${id}，没有取得表情画面`
}

/** @param text - The owner's incoming caption. @returns Captions with recognized QQ face markers made readable. */
export function qqOwnerFaceText(text: string): string {
  return text.replace(/<emoji:(\d{1,7})>/gu, (_token, id: string) => `[${faceLabel(id)}]`)
}

function mediaType(value: string | null | undefined) {
  const type = value?.split(';', 1)[0]?.trim().toLowerCase()
  return type === 'image/jpg' ? 'image/jpeg' : type
}

function route(raw: string): URL {
  const url = URL.parse(raw.startsWith('//') ? 'https:' + raw : raw)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port
      || (url.hostname !== privateMediaHost && !publicMediaHosts.has(url.hostname))) {
    throw new QqAttachmentError('unavailable')
  }
  return url
}

async function download(raw: string, declaredType: string | undefined, declaredSize: number | undefined, maxBytes: number,
  token: () => Promise<string>, signal: AbortSignal) {
  signal.throwIfAborted()
  if (maxBytes <= 0 || (declaredSize !== undefined && declaredSize > maxBytes)) throw new QqAttachmentError('limit')
  const url = route(raw)
  const headers = url.hostname === privateMediaHost ? { Authorization: 'QQBot ' + await token() } : undefined
  signal.throwIfAborted()
  const response = await fetch(url, { ...(headers && { headers }), redirect: 'error', signal })
  const responseType = mediaType(response.headers.get('content-type'))
  const tooLarge = Number(response.headers.get('content-length')) > maxBytes
  if (!response.ok || !response.body || tooLarge || responseType === 'text/html') {
    await response.body?.cancel()
    throw new QqAttachmentError(tooLarge ? 'limit' : 'unavailable')
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const part = await reader.read()
      signal.throwIfAborted()
      if (part.done) break
      size += part.value.byteLength
      if (size > maxBytes) throw new QqAttachmentError('limit')
      chunks.push(part.value)
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    throw error
  } finally {
    reader.releaseLock()
  }
  if (!size) throw new QqAttachmentError('unavailable')
  return { data: Buffer.concat(chunks, size), mediaType: responseType && responseType !== 'application/octet-stream'
    ? responseType : declaredType ?? 'application/octet-stream' }
}

function kindOf(type: string | undefined, name: string | undefined, source: Source): QqInboundKind {
  if (source.voice_wav_url || source.asr_refer_text || type === 'voice' || type === 'record' || type?.startsWith('audio/')) return 'voice'
  if (type === 'gif' || type === 'image/gif' || type === 'emoji' || type === 'sticker' || type === 'face' || /\.gif$/iu.test(name ?? '')) return 'sticker'
  if (type === 'image' || type?.startsWith('image/')) return 'image'
  if (type === 'video' || type?.startsWith('video/') || /\.mp4$/iu.test(name ?? '')) return 'video'
  return 'file'
}

/** @param attachments - Metadata on the current message, from the official gateway.
 * @param token - Access token provider for the private QQ media endpoint.
 * @returns Individual attachment readers in the order in which QQ supplied them.
 */
export function qqInboundAttachments(attachments: InboundMessage['attachments'], token: () => Promise<string>): QqInboundAttachment[] {
  if (!Array.isArray(attachments)) return []
  return attachments.flatMap(source => {
    if (!source || typeof source !== 'object') return []
    const type = mediaType(typeof source.content_type === 'string' ? source.content_type : undefined)
    const name = typeof source.filename === 'string' ? source.filename : undefined
    const kind = kindOf(type, name, source)
    const transcript = typeof source.asr_refer_text === 'string' ? source.asr_refer_text.trim() : undefined
    const stickerLabel = kind === 'sticker' ? faceLabel(source.emoji_id ?? source.face_id) : undefined
    const raw = typeof source.url === 'string' ? source.url : ''
    const wav = kind === 'voice' && typeof source.voice_wav_url === 'string' ? source.voice_wav_url : undefined
    const size = typeof source.size === 'number' ? source.size : undefined
    return [{ kind, ...(name && { name }), ...(transcript && { transcript }), ...(stickerLabel && { stickerLabel }), async download(maxBytes, signal) {
      if (wav && wav !== raw) {
        try { return await download(wav, 'audio/wav', undefined, maxBytes, token, signal) }
        catch (error) { if (!raw) throw error; signal.throwIfAborted() }
      }
      return download(raw, type, size, maxBytes, token, signal)
    } } satisfies QqInboundAttachment]
  })
}
