/** Dialogue actually received from, or delivered to, the owner's confirmed QQ private chat. */
import { z } from 'zod'
import type {} from '@deepseek-ai/dsh-session/types'
import { qqFileAttachment } from './qq-owner-media-record.ts'

export const QQ_OWNER_MESSAGE = 'plugin:aevora-control/qq-owner-message' as const

export const qqOwnerMessage = z.object({
  sessionId: z.string(), partner: z.string(), appId: z.string(), peer: z.string(), messageId: z.string(),
  nativeMessageId: z.string().optional(),
  revision: z.int(), text: z.string(), index: z.string().optional(),
  delivery: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('received') }),
    z.object({ kind: z.literal('sent'), receipt: z.string().min(1) }),
  ]),
})
export type QqOwnerMessage = z.infer<typeof qqOwnerMessage>

const sourceFiles = z.object({ kind: z.literal('user'), aevoraOwnerQq: z.literal(true), aevoraQqFiles: z.array(z.object({
  original: qqFileAttachment,
  playback: z.object({ file: qqFileAttachment, type: z.enum(['image/gif', 'audio/wav', 'video/mp4']) }).optional(),
})) })
export type QqOwnerReceivedFile = z.infer<typeof sourceFiles>['aevoraQqFiles'][number]

/** @param source - Persisted message source. @returns QQ file occurrences tied to the native user message. */
export function qqOwnerReceivedFiles(source: unknown): readonly QqOwnerReceivedFile[] {
  return sourceFiles.safeParse(source).data?.aevoraQqFiles ?? []
}

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    /** An owner QQ utterance and its original channel address in the selected Session. */
    'plugin:aevora-control/qq-owner-message': QqOwnerMessage
  }
}
