/** Explicitly requested, workspace-owned goals. Only sources and the two instructions leave the local task card. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** One isolated pass over the numbered material, with independent limits. */
export interface MissionBrief {
  instruction: string
  tokens: number
  seconds: number
}

/** Owner-maintained handoff for the next visit. */
export interface MissionNotes {
  progress: string
  dependencies: string
  next: string
}

/** Creation never authorizes a model call. */
export interface MissionPlan extends MissionNotes {
  title: string
  criteria: string
  sources: string[]
  organize: MissionBrief
  review: MissionBrief
}

/** A cited deliverable from a single run. */
export interface MissionFinding {
  source: number
  text: string
}

/** The manager run and the local request are distinct identifiers. */
export interface MissionStep {
  role: 'organize' | 'review'
  id: string
  state: 'ready' | 'running' | 'done' | 'cancelled' | 'failed' | 'timeout' | 'limit' | 'invalid' | 'unknown'
  requestSeq: number | null
  findings: MissionFinding[]
}

/** A task has one original chat, including after a restart. */
export interface Mission {
  sessionId: SessionId
  id: string
  revision: number
  phase: 'open' | 'paused' | 'cancelled' | 'completed'
  plan: MissionPlan
  steps: MissionStep[]
}

/** Task identifiers, never a lookup by title. */
export interface MissionDirectory {
  workspaces: { id: string; title: string }[]
  tasks: { sessionId: SessionId; id: string; title: string; phase: Mission['phase'] }[]
}

/** Every write to an existing task requires the revision presented to its owner. */
export type MissionChange =
  | { action: 'create'; workspace: string; plan: MissionPlan }
  | { action: 'notes'; sessionId: SessionId; revision: number; id: string; notes: MissionNotes }
  | { action: 'start' | 'stop' | 'pause' | 'resume' | 'cancel' | 'complete'; sessionId: SessionId; revision: number; id: string; step: 'organize' | 'review' | 'both' }

/** A failed or stale write must be reconciled before another dispatch. */
export interface MissionReply {
  kind: 'ok' | 'conflict' | 'invalid' | 'unavailable' | 'uncertain'
  task: Mission | null
}
