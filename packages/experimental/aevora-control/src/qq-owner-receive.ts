/** Prepare confirmed owner media as ordinary Session input and preserve its original file. */
import type { AttachmentStore, SaveImageAttachment } from '@deepseek-ai/dsh-attachment'
import type SpeechToText from '@deepseek-ai/dsh-experimental-speech-to-text'
import { freezeMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import { QqAttachmentError, QqImageError, type QqInboundAttachment, type QqInboundKind } from './qq-inbound-media.ts'
import { gifFrames, ownerVideoParts, ownerVoiceWave } from './qq-inbound-av.ts'
import { ownerDocumentText } from './qq-inbound-document.ts'
import type { QqOwnerReceivedFile } from './qq-owner-record.ts'

/** Per-message limits configured by the running Profile. */
export interface QqReceiveLimits {
  imageDownloadTimeoutMs: number
  mediaTimeoutMs: number
  mediaBytes: number
  mediaItems: number
  mediaSeconds: number
  mediaTextChars: number
}

const kindLabel: Record<QqInboundKind, string> = { image: '图片', sticker: '表情包', voice: '语音', video: '视频', file: '文件' }
const defaultName: Record<QqInboundKind, string> = { image: 'QQ 图片', sticker: 'QQ 表情包.gif', voice: 'QQ 语音', video: 'QQ 视频.mp4', file: 'QQ 文件' }

function isGif(data: Uint8Array) {
  const signature = Buffer.from(data.subarray(0, 6)).toString('ascii')
  return signature === 'GIF89a' || signature === 'GIF87a'
}

/** @param attachments - Current message's authorized gateway attachments. @returns A compact receipt for a pending owner message. */
export function ownerAttachmentLabel(attachments: readonly QqInboundAttachment[] | undefined): string {
  return attachments?.length ? `[QQ ${[...new Set(attachments.map(item => kindLabel[item.kind]))].join('、')}]` : ''
}

/** @param input - Native message containing the owner's unmodified caption.
 * @param attachments - Media carried on this owner message. @param store - Profile attachment storage.
 * @param speech - Selected Profile speech service when installed. @param limits - Inbound quotas.
 * @param signal - Lifetime of the confirmed owner binding. @returns Prepared input and an explicit reply when no content could be read.
 */
export async function prepareOwnerAttachments(input: UserMessage, attachments: readonly QqInboundAttachment[], store: AttachmentStore,
  speech: SpeechToText | undefined, limits: QqReceiveLimits, signal: AbortSignal): Promise<{ input: UserMessage; unavailable?: string }> {
  const legacyImages = attachments.every(item => item.kind === 'image')
  if (legacyImages && attachments.length > store.imageLimits.maxImagesPerMessage) throw new QqImageError('unavailable')
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(legacyImages ? limits.imageDownloadTimeoutMs : limits.mediaTimeoutMs)])
  const parts = [...input.content]
  const files: QqOwnerReceivedFile[] = []
  const issues: string[] = []
  let remainingBytes = legacyImages ? store.imageLimits.maxMessageImageBytes : limits.mediaBytes
  let imageBytes = store.imageLimits.maxMessageImageBytes
  let imageCount = store.imageLimits.maxImagesPerMessage
  let textChars = limits.mediaTextChars
  const batch = legacyImages ? attachments : attachments.slice(0, limits.mediaItems)

  function evidence(title: string, text: string, partial = false) {
    const trimmed = text.slice(0, textChars)
    textChars -= trimmed.length
    const tag = `${title}${partial || trimmed.length < text.length ? '（片段）' : ''}`
    if (trimmed) parts.push({ type: 'text', text: `[${tag}]\n${trimmed}` })
    else issues.push(`${title}可用内容为空。`)
  }

  async function includeImage(image: SaveImageAttachment, title?: string) {
    if (!imageCount || image.data.byteLength > Math.min(imageBytes, store.imageLimits.maxImageBytes)) throw new QqAttachmentError('limit')
    const [ref] = await store.saveImages([image], deadline)
    if (!ref || ref.bytes > imageBytes) throw new QqAttachmentError('limit')
    imageBytes -= ref.bytes
    imageCount--
    if (title) parts.push({ type: 'text', text: `[${title}]` })
    parts.push({ type: 'image', attachment: ref })
  }

  async function transcribe(wave: Uint8Array): Promise<string> {
    if (!speech) return ''
    const spec = speech.resolve({ audio: wave })
    return (await speech.transcribe(spec, deadline)).text.trim()
  }

  for (const [position, item] of batch.entries()) {
    const label = kindLabel[item.kind]
    let saved = false
    try {
      const byteLimit = item.kind === 'image' ? Math.min(remainingBytes, imageBytes, store.imageLimits.maxImageBytes) : remainingBytes
      const received = await item.download(byteLimit, deadline)
      remainingBytes -= received.data.byteLength
      deadline.throwIfAborted()
      const gif = isGif(received.data)
      const name = item.name ?? (gif ? defaultName.sticker : received.mediaType === 'audio/wav' ? 'QQ 语音.wav' : defaultName[item.kind])
      if (!gif && (item.kind === 'image' || (item.kind === 'sticker' && received.mediaType.startsWith('image/')))) {
        const type = store.imageLimits.mediaTypes.find(type => type === received.mediaType)
        if (!type) throw new QqAttachmentError('unavailable')
        await includeImage({ data: received.data, mediaType: type, name })
        continue
      }
      if (item.kind === 'sticker' && !gif) throw new QqAttachmentError('unavailable')
      const ref = await store.saveFile({ name, data: received.data })
      const entry: QqOwnerReceivedFile = { original: ref }
      saved = true
      files.push(entry)
      parts.push({ type: 'file', attachment: ref })
      const visual = batch.slice(position).filter(candidate => candidate.kind === 'sticker' || candidate.kind === 'image' || candidate.kind === 'video').length
      const frames = Math.min(imageCount, Math.max(1, Math.floor(imageCount / Math.max(1, visual))), 4)
      if (gif) {
        entry.playback = { type: 'image/gif', file: ref }
        const decoded = await gifFrames(received.data, frames, store.imageLimits.maxImagePixels, deadline)
        if (!decoded.length) issues.push('表情包已保存，当前没有可供识图的帧。')
        for (const [i, image] of decoded.entries()) await includeImage(image, `QQ 表情包画面 ${i + 1}/${decoded.length}`)
      } else if (item.kind === 'voice') {
        let transcript = item.transcript ?? ''
        try {
          const wave = await ownerVoiceWave(received.data, limits.mediaSeconds, deadline)
          const playback = wave === received.data ? ref : await store.saveFile({ name: 'QQ 语音.wav', data: wave })
          entry.playback = { type: 'audio/wav', file: playback }
          if (!transcript) transcript = await transcribe(wave)
        } catch (error) {
          signal.throwIfAborted()
          if (!entry.playback) issues.push('QQ 语音原件已保存，暂时无法播放。')
        }
        if (transcript) evidence(item.transcript ? 'QQ 语音转写' : 'Aevora 语音转写', transcript)
        else issues.push('这条语音没有可用转写，请考虑补发文字。')
      } else if (item.kind === 'video') {
        if (Buffer.from(received.data.subarray(4, 8)).toString('ascii') !== 'ftyp') throw new QqAttachmentError('unavailable')
        entry.playback = { type: 'video/mp4', file: ref }
        const decoded = await ownerVideoParts(received.data, frames, limits.mediaSeconds, deadline)
        if (!decoded.frames.length) issues.push('视频原件已保留，当前没有读到画面。')
        for (const { image, time } of decoded.frames) await includeImage(image, `QQ 视频 ${ref.name} · 约 ${time} 秒`)
        if (decoded.wave) {
          const transcript = await transcribe(decoded.wave).catch(() => { signal.throwIfAborted(); return '' })
          if (transcript) evidence('QQ 视频对白转写', transcript)
          else issues.push('视频音轨已取得，暂未得到可用对白转写。')
        }
      } else {
        const { text, partial } = await ownerDocumentText(ref.name, received.data, textChars, deadline)
        if (text) evidence(`QQ 文件内容 · ${ref.name}（引用材料）`, text, partial)
        else issues.push(`已收到 ${ref.name}，暂时读不到文件正文。`)
      }
    } catch (error) {
      signal.throwIfAborted()
      if (legacyImages && !files.length) throw new QqImageError('unavailable')
      if (item.kind === 'voice' && item.transcript) {
        evidence('QQ 语音转写', item.transcript)
        issues.push('QQ 提供了语音转写，原音频没有下载成功。')
      } else if (item.stickerLabel && !saved) {
        parts.push({ type: 'text', text: `[${item.stickerLabel}]` })
      } else if (error instanceof QqAttachmentError && error.code === 'limit') {
        issues.push(`${label}超出本次可接收大小或处理数量，请试较小的附件。`)
      } else {
        issues.push(saved ? `${label}原件已保存，暂时没能读出内容。` : `这次没能取到 QQ ${label}原件，请尝试重发。`)
      }
    }
  }
  if (batch.length < attachments.length) issues.push(`一条消息最多接收 ${limits.mediaItems} 个附件，其余附件可以分开发。`)
  if (issues.length && !parts.length) return { input, unavailable: issues.join('\n') }
  if (issues.length) parts.push({ type: 'text', text: `[QQ 附件读取情况]\n${issues.join('\n')}` })
  return { input: freezeMessage({ ...input, content: parts,
    source: { ...input.source, ...(files.length > 0 && { aevoraQqFiles: files }) } }) }
}
