/** Save a local clarification against the existing frame from the same reply turn. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CommandResult } from '@deepseek-ai/dsh-commands'
import { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session'
import { z } from 'zod'
import {
  DOUYIN_SHARE_CORRECTION, douyinFrameAttachment, douyinShareCorrectionInput, douyinShareCorrectionSchema,
} from './douyin-share-record.ts'

const videoReport = z.object({
  kind: z.literal('video'),
  work: z.object({ kind: z.literal('video'), ref: z.string(), url: z.string() }),
})
const frameCall = z.object({ action: z.literal('video') })

function decode(text: string): unknown {
  try { return JSON.parse(text) } catch (_error) { return undefined }
}

/**
 * Persist a single authorized correction with the attachment and source identity checked against the log.
 * @param ctx - Host services for the active Profile.
 * @param agent - The current companion Agent.
 * @param input - JSON with source event numbers, observation and inference.
 * @param signal - The command cancellation signal.
 * @param isCurrent - Recheck that the idle Agent still owns the approved companion chat.
 * @returns The settled command and the durable correction event on success.
 */
export async function correctDouyinShare(ctx: Context, agent: Agent, input: string, signal: AbortSignal,
  isCurrent: () => boolean): Promise<CommandResult> {
  const invalid = { kind: 'error', text: 'Choose a reply and its saved Douyin video frame from the same turn.' } as const
  const parsed = input.length <= 4_096 ? douyinShareCorrectionInput.safeParse(decode(input)).data : undefined
  if (parsed === undefined || parsed.frameSeq >= parsed.replySeq) return invalid
  if (!isCurrent()) return { kind: 'error', text: 'Wait for the companion chat and Douyin browser to finish their current activity.' }
  const events = agent.session.snapshotEvents()
  const reply = events.find(event => event.seq === parsed.replySeq)
  const frame = events.find(event => event.seq === parsed.frameSeq)
  if (reply?.type !== 'assistant/message' || reply.data.interrupted === true
    || frame?.type !== 'tool/result' || frame.data.message.isError === true
    || frame.data.turn !== reply.data.turn) return invalid
  const call = events.find(event => event.type === 'tool/call' && event.seq < frame.seq
    && event.data.turn === frame.data.turn && event.data.step === frame.data.step
    && event.data.callId === frame.data.message.toolCallId)
  if (call?.type !== 'tool/call' || call.data.name !== 'aevora_douyin_read'
    || !frameCall.safeParse(decode(call.data.arguments)).success) return invalid
  const [text, image, extra] = frame.data.message.content
  if (text?.type !== 'text' || image?.type !== 'image' || extra !== undefined) return invalid
  const report = videoReport.safeParse(decode(text.text)).data
  const videoId = /^video\/(\d{8,30})$/u.exec(report?.work.ref ?? '')?.[1]
  const attachment = douyinFrameAttachment.safeParse(image.attachment).data
  if (videoId === undefined || report?.work.url !== 'https://www.douyin.com/video/' + videoId || attachment === undefined) return invalid

  try {
    await ctx.attachments.readImage(attachment, signal)
  } catch (_error) {
    return { kind: 'error', text: 'Aevora could not read the saved frame for this reply.' }
  }
  signal.throwIfAborted()
  if (!isCurrent()) return { kind: 'error', text: 'The companion chat changed before the correction could be saved.' }
  const correction = { ...parsed, videoId, attachment }
  const existing = agent.session.snapshotEvents().find(event => {
    const record = pluginRecordOf(event)
    return record?.type === DOUYIN_SHARE_CORRECTION
      && douyinShareCorrectionSchema.safeParse(record.data).data?.replySeq === correction.replySeq
  })
  if (existing !== undefined && JSON.stringify(douyinShareCorrectionSchema.parse(existing.data)) !== JSON.stringify(correction)) {
    return { kind: 'error', text: 'This reply already has a saved correction.' }
  }
  const sourceEventSeq = existing?.seq ?? appendPluginRecord(agent.session, DOUYIN_SHARE_CORRECTION, correction)
  if (!await ctx.sessions.flush(agent.session)) {
    return { kind: 'error', text: 'Saving could not be confirmed. Check this chat before resubmitting the correction.' }
  }
  return { kind: 'success', sourceEventSeq }
}
