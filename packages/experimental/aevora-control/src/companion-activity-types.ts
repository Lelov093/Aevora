/** Owner-only facts for the companion page. No feed record is persisted. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { DiarySource } from './diary-record.ts'

/** A saved entry, a successful read or a currently permitted preference revision. */
export type CompanionActivityItem =
  | { kind: 'diary'; at: string; id: string; author: string; paragraphs: string[]; sources: DiarySource[] }
  | { kind: 'reading'; at: string; seq: number; url: string; excerpt: string; review: boolean }
  | { kind: 'preference'; at: string; id: string; revision: number; content: string; applicability?: string }

/** A chat address is available only when the original chat exists and its owner was verified. */
export interface CompanionActivitySnapshot {
  partnerId: string
  partnerName: string
  sessionId: SessionId | null
  items: CompanionActivityItem[]
}
