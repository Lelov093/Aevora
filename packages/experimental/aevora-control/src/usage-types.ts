/** Owner-only usage details. Each row belongs to exactly one Session. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** Client observations exclude microphone content and generated text. */
export interface VoiceReceipt {
  kind: 'asr' | 'tts'
  operation: string
  provider: string | null
  tasks: number
  userSeq: number | null
  status: 'completed' | 'failed' | 'cancelled'
  reason: string | null
  durationMs: number | null
  input: number | null
  output: number | null
  audioSeconds: number | null
  characters: number | null
}

/** Each unit has its own denominator. Image-bearing calls count only once. */
export type UsageKind = 'model' | 'vision' | 'search' | 'asr' | 'tts'

/** One observed attempt or one physical playback batch with its reported task count. */
export interface UsageAttempt {
  seq: number
  resultSeq: number | null
  at: number
  turn: number | null
  step: number | null
  attempt: number
  operation: string
  kind: UsageKind
  purpose: string
  provider: string | null
  model: string | null
  status: 'completed' | 'failed' | 'cancelled' | 'unknown'
  reason: string | null
  firstMs: number | null
  durationMs: number | null
  count: number | null
  input: number | null
  output: number | null
  tokens: number | null
  images: number | null
  credits: number | null
  audioSeconds: number | null
  characters: number | null
  fee: { amount: number; currency: string; source: string; since: number; unit: string; rate: number } | null
}

/** One row group per Session. Parents exclude all child rows. */
export interface UsageGroup {
  id: SessionId
  parent: SessionId | null
  label: string | null
  status: 'available' | 'unavailable' | 'external'
  attempts: UsageAttempt[]
  localSteps: number
  unverifiedSearches: number
  nativeTokens: number | null
  incomplete: boolean
}

/** A snapshot of one workspace chat or the selected companion and its verified children. */
export interface UsageReport {
  chats: SessionId[]
  companion: SessionId | null
  groups: UsageGroup[]
}
