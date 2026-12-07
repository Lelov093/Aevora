/** Companion-authored text retained in its own Session and offered to the desktop pet. */
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { z } from 'zod'

/** Stored companion text used for Chat replay and request admission. */
export const COMPANION_MESSAGE_RECORD = 'plugin:aevora-control/companion-message' as const

/** Public reading evidence embedded in the chat that received the discovery. */
const readingEvidence = z.strictObject({
  partnerId: z.string().min(1),
  topic: z.string().min(1).max(512),
  source: z.url({ protocol: /^https?$/ }),
  excerpt: z.string().trim().min(1).max(512),
  readAt: z.iso.datetime(),
})

/** One committed message shared by the Chat and Desktop presentation paths. */
export const companionMessageSchema = z.object({
  id: z.uuid(),
  sessionId: z.string().min(1).max(256).transform(SessionId),
  speaker: z.string().min(1).max(256),
  text: z.string().trim().min(1).max(256),
  reading: readingEvidence.optional(),
}).strict()

/** Value displayed in the exact Session named by the message. */
export type CompanionMessage = z.infer<typeof companionMessageSchema>

/**
 * @param message - The saved discovery shown in the current chat.
 * @returns The retained excerpt and its public address to quote in a follow-up.
 */
export function discoveryQuote(message: CompanionMessage): string {
  return message.reading ? [message.reading.topic, message.reading.excerpt, message.reading.source].join('\n') : message.text
}

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    /** Companion text committed under one local grant before desktop presentation. */
    'plugin:aevora-control/companion-message': CompanionMessage
  }
}
