/** A Session-owned recollection offered by its author for a particular request. */
import type { Session, SessionSeq } from '@deepseek-ai/dsh-session'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import type { CognitiveSourceId, DiaryRecallReference } from './types.ts'
export type { CognitiveSourceId } from './types.ts'

/** Relevance-ranked, permission-checked excerpt and its durable evidence. */
export interface EpisodeContextCandidate {
  readonly sourceId: CognitiveSourceId
  readonly revision: number
  readonly eventSeqs: readonly SessionSeq[]
  readonly diary?: DiaryRecallReference
  readonly text: string
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Collect relevant recollections in the current Session from their owners.
     * @param session - Session preparing an AgentLoop request.
     * @param messages - New messages claimed by this step.
     * @param offer - Accept a candidate for the shared Manifest budget.
     * @mode emit
     */
    'conscious-ocean/episode-candidates'(session: Session, messages: readonly UserMessage[], offer: (candidate: EpisodeContextCandidate) => void): void
  }
}
