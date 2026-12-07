/** Prepare bounded native QQ media from Session attachments, presented files or configured speech. */
import { basename, extname } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type AttachmentService from '@deepseek-ai/dsh-attachment'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-text-to-speech'
import type {} from '@deepseek-ai/dsh-working-directory'
import { MediaFileType } from '@tencent-connect/qqbot-nodejs'
import { getMaxUploadSize } from '@tencent-connect/qqbot-nodejs/protocol'
import { encode, isSilk } from 'silk-wasm'
import type { QqMediaBytes, QqMediaChoice, QqMediaRejection, QqMediaType, QqPreparedMedia } from './qq-owner-media-record.ts'

const platformType = {
  image: MediaFileType.IMAGE, sticker: MediaFileType.IMAGE, voice: MediaFileType.VOICE,
  video: MediaFileType.VIDEO, file: MediaFileType.FILE,
} satisfies Record<QqMediaType, MediaFileType>

/** A refusal before QQ accepts a message, with a safe reason for the conversation. */
export class QqMediaRefusal extends Error {
  constructor(readonly reason: QqMediaRejection, options?: ErrorOptions) { super(reason, options) }
}

/** @param type - Verified media category. @returns The SDK upload category. */
export function qqMediaFileType(type: QqMediaType): MediaFileType { return platformType[type] }

/** @param bytes - File or native image reference. @returns Its Session display name. */
export function qqMediaName(bytes: QqMediaBytes): string {
  if (bytes.ref.name) return bytes.ref.name
  if (bytes.storage === 'file') return 'attachment'
  return 'image.' + bytes.ref.mediaType.replace('image/', '')
}

function typeOf(name: string): QqMediaType {
  switch (extname(name).toLowerCase()) {
    case '.png': case '.jpg': case '.jpeg': return 'image'
    case '.gif': return 'sticker'
    case '.silk': case '.wav': return 'voice'
    case '.mp4': return 'video'
    default: return 'file'
  }
}

function maxBytes(type: QqMediaType) { return getMaxUploadSize(platformType[type]) }

function validate(type: QqMediaType, name: string, data: Uint8Array) {
  if (data.byteLength > maxBytes(type)) throw new QqMediaRefusal('limit')
  if (data.byteLength === 0) throw new QqMediaRefusal('media-invalid')
  const head = Buffer.from(data.buffer, data.byteOffset, Math.min(12, data.byteLength))
  let valid: boolean
  switch (type) {
    case 'image':
      valid = extname(name).toLowerCase() === '.png' ? head.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
        : head.subarray(0, 3).toString('hex') === 'ffd8ff'
      break
    case 'sticker':
      valid = ['GIF87a', 'GIF89a'].includes(head.toString('ascii', 0, 6)) && data.at(-1) === 0x3b
      break
    case 'voice': valid = isSilk(data); break
    case 'video': valid = head.toString('ascii', 4, 8) === 'ftyp'; break
    case 'file': valid = true; break
  }
  if (!valid) throw new QqMediaRefusal('media-invalid')
}

/** @param store - Session attachment service. @param media - Bound version. @param signal - Delivery lifetime.
 * @returns The exact checked bytes to upload to QQ.
 */
export async function readQqMedia(store: AttachmentService, media: QqPreparedMedia, signal: AbortSignal): Promise<Uint8Array> {
  const data = await readStoredQqMedia(store, media.bytes, maxBytes(media.type), signal)
  validate(media.type, media.name, data)
  return data
}

/** @param store - Session attachment service. @param bytes - Resolved attachment reference. @param limit - Byte limit.
 * @param signal - Read lifetime. @returns The complete stored attachment.
 */
export async function readStoredQqMedia(store: AttachmentService, bytes: QqMediaBytes, limit: number, signal: AbortSignal): Promise<Uint8Array> {
  if (bytes.ref.bytes > limit) throw new QqMediaRefusal('limit')
  if (bytes.storage === 'image') return (await store.readImage(bytes.ref, signal)).data
  const data = new Uint8Array(bytes.ref.bytes)
  let offset = 0
  for await (const chunk of store.readFileStream(bytes.ref, signal)) {
    if (offset + chunk.byteLength > data.byteLength) throw new QqMediaRefusal('source-unavailable')
    data.set(chunk, offset)
    offset += chunk.byteLength
  }
  if (offset !== data.byteLength) throw new QqMediaRefusal('source-unavailable')
  return data
}

async function storeMedia(store: AttachmentService, name: string, type: QqMediaType, original: Uint8Array,
  signal: AbortSignal): Promise<QqPreparedMedia> {
  let data = original
  if (type === 'voice' && extname(name).toLowerCase() === '.wav') {
    try { data = (await encode(data, 0)).data }
    catch (error) { throw new QqMediaRefusal('media-invalid', { cause: error }) }
    name = name.slice(0, -4) + '.silk'
  }
  validate(type, name, data)
  signal.throwIfAborted()
  const ref = await store.saveFile({ name, data })
  return { name: ref.name, type, bytes: { storage: 'file', ref } }
}

/** @param store - Session attachment store. @param choice - Occurrence chosen from the active Session.
 * @param signal - Delivery lifetime. @returns The immutable media selected or encoded from that occurrence.
 */
export async function prepareQqAttachment(store: AttachmentService, choice: QqMediaChoice, signal: AbortSignal): Promise<QqPreparedMedia> {
  const { seq, index, bytes } = choice
  const name = qqMediaName(bytes)
  const type = bytes.storage === 'image' ? typeOf('image.' + bytes.ref.mediaType.slice(6)) : typeOf(name)
  if (bytes.storage === 'image' && type === 'file') throw new QqMediaRefusal('media-invalid')
  if (type === 'voice' && extname(name).toLowerCase() === '.wav') {
    return { ...await storeMedia(store, name, type, await readStoredQqMedia(store, bytes, maxBytes(type), signal), signal), source: { seq, index } }
  }
  const consistentName = bytes.storage === 'image' && typeOf(name) !== type
    ? name + '.' + bytes.ref.mediaType.slice(6) : name
  return { type, bytes, name: consistentName, source: { seq, index } }
}

/** @param ctx - Host services. @param agent - Agent that presented the file.
 * @param path - File selected by the final deliverables tool. @param signal - Turn lifetime.
 * @returns Immutable media bytes from the Session's working directory.
 */
export async function captureQqResult(ctx: Context, agent: Agent, path: string, signal: AbortSignal): Promise<QqPreparedMedia> {
  const fs = ctx.get('fs'), workingDirectory = ctx.get('workingDirectory'), store = ctx.get('attachments')
  if (!fs || !workingDirectory || !store) throw new QqMediaRefusal('source-unavailable')
  return ctx.agents.withInitiator(agent, async () => {
    const cwd = await workingDirectory.ensure(agent, signal)
    const root = await fs.resolve(cwd, { signal })
    const target = await fs.resolve(path, { cwd, signal })
    if (!fs.contains(root, target)) throw new QqMediaRefusal('source-unavailable')
    const info = await fs.stat(target, signal)
    if (info?.type !== 'file') throw new QqMediaRefusal('source-unavailable')
    const name = basename(path), type = typeOf(name)
    if (info.size !== undefined && info.size > maxBytes(type)) throw new QqMediaRefusal('limit')
    const data = await fs.readBytes(target, signal, maxBytes(type))
    if ((await fs.stat(target, signal))?.version !== info.version) throw new QqMediaRefusal('source-unavailable')
    return storeMedia(store, name, type, data, signal)
  })
}

/** @param ctx - Host configured speech and storage. @param text - Text for the owner's voice reply.
 * @param signal - Delivery lifetime. @returns A QQ SILK voice message with observed synthesis usage.
 */
export async function synthesizeQqVoice(ctx: Context, text: string, signal: AbortSignal): Promise<QqPreparedMedia> {
  const speech = ctx.get('textToSpeech'), store = ctx.get('attachments')
  if (!speech || !store) throw new QqMediaRefusal('voice-unavailable')
  try {
    const spec = speech.resolve({ text })
    const audio = await speech.synthesize(spec, signal)
    signal.throwIfAborted()
    const { data } = await encode(audio.pcm, audio.sampleRate)
    const media = await storeMedia(store, '语音回复.silk', 'voice', data, signal)
    return { ...media, speech: { provider: spec.provider.id, usage: audio.usage } }
  } catch (error) { throw new QqMediaRefusal('voice-unavailable', { cause: error }) }
}

const celebrate = 'R0lGODlhMAAwAIIAAExpcf/HU/ju++9ukk0xPQAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQFEgAAACwAAAAAMAAwAAADiii63P4wykmrvTjrzbv/YCgMIjecZXauGAmusMW+cQW730zdqBTYrZovtdBFAkiiAudLKivI6JMSdU4hVen1kbVuBd0wMUwu/z7mtNcTJmTd3VQXHqVr5VV7QD9V359+X4Fbg1eFgH5niFlgcX1VDYyPig5/Y5RcmCWaR1+en6ChoqOkpaanqKkSCQAh+QQFEgAAACwGAAYAJwAhAAADhwi63P5MwEmpuDXnyx//IBeE5NeU5YiG5woGsNtF8gerrlcLN6zpsl7gB0QJfcTkcZj8LZHNypMZbUyvzqt2Otl6e9LvVgONlsPV2GeAVuIug3hYrObE7/Mv6M7Pa0l8bH5XJXiDf4BkdFULdFRpSzxLjAqRF5OMRyRHmTcuYJBvRmdEokEVCQAh+QQFJgAAACwJAAkAJAAeAAADcgi63NIwyvmmvUuEijvUnCdqwSaepHl2aRmuUqvCcWm7dH3jOSD8v90N+LsQZcKk7fhROp+vzHM6tERXV0fvWIxkjdxukzoMA2PIpJmrm66JPfA3rXxbyTwsfoYSAv1xCmGBKW+FehuGJF9oikwojo8TCQA7'

/** @param store - Attachment service. @param signal - Delivery lifetime. @returns The built-in animated greeting. */
export function prepareQqSticker(store: AttachmentService, signal: AbortSignal): Promise<QqPreparedMedia> {
  return storeMedia(store, '庆祝小星星.gif', 'sticker', Buffer.from(celebrate, 'base64'), signal)
}
