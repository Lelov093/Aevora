/** Durable Session events for request-level Context Activation observation. */

import type { SessionId, SessionSeq, SessionSeqCursor } from '@deepseek-ai/dsh-session/types'
import type { AdapterInputProjection } from '@deepseek-ai/dsh-llm'
import type {
  ActivationRequestId,
  ActivationRequestKind,
  ActivationTrace,
  ActivationTraceEvent,
  ActivationTraceId,
  ContextManifest,
} from './types.ts'

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /** Starts one logical request-level Activation Trace; log-only. */
    'cognition/trace-start': CognitionTraceStartEvent
    /** Carries one bounded batch of redacted activation decisions; log-only. */
    'cognition/activation-batch': CognitionActivationBatchEvent
    /** Records local dispatch of one AgentLoop attempt, including zero recall; log-only. */
    'cognition/request-submitted': CognitionRequestSubmittedEvent
    /** Closes one Activation Trace and optionally records its prepared Manifest; log-only. */
    'cognition/trace-end': CognitionTraceEndEvent
  }
  interface PluginRecordMap {
    /** One independently admitted stream. Signal and provider transport state are excluded. */
    'plugin:conscious-ocean/call': { purpose: string; ownerSeq: number; input: Omit<import('@deepseek-ai/dsh-llm').GenerateOptions, 'signal'> }
    /** Resolved adapter fields which differ from the admitted input. */
    'plugin:conscious-ocean/call-adapter': { callSeq: SessionSeq; changes: Partial<Omit<import('@deepseek-ai/dsh-llm').GenerateOptions, 'signal'>> }
    /** End of the observed stream, independent of subsequent business validation or external delivery. */
    'plugin:conscious-ocean/call-result': { callSeq: SessionSeq; finish: string; output: import('@deepseek-ai/dsh-llm').ContentBlock[]; usage?: import('@deepseek-ai/dsh-llm').TokenUsage; firstTextAt?: number; failureCode?: string }
    /** Source offsets refer to the committed message's original text block. */
    'plugin:conscious-ocean/recall-sources': { eventSeq: SessionSeq; locations: readonly import('./types.ts').RecallLocation[] }
    /** The original automatic recall and the replacement used by later requests. */
    'plugin:conscious-ocean/history-exclusion': {
      originalSeq: SessionSeq
      replacementSeq: SessionSeq
      forgottenSources: readonly import('./types.ts').CognitiveSourceId[]
      wholeMessage: boolean
    }
    /** Named contributions to the exact committed system message. */
    'plugin:conscious-ocean/system-sections': { eventSeq: SessionSeq; sections: readonly { name: string; length: number }[] }
    /** Immutable Session prefix captured before entering LLM middleware. */
    'plugin:conscious-ocean/frozen-input': { submissionEventSeq: SessionSeq; inputThroughSeq: SessionSeq }
    /** Route choices for reproducing the arguments at the local adapter entry. */
    'plugin:conscious-ocean/adapter-input': { submissionEventSeq: SessionSeq; projection: AdapterInputProjection; images?: number }
  }
}

/** Durable request identity and route-independent trace start facts. */
export interface CognitionTraceStartEvent {
  readonly traceId: ActivationTraceId
  readonly requestId: ActivationRequestId
  readonly sessionId: SessionId
  readonly agentScope: string
  readonly turn: number
  readonly step: number
  readonly attempt: number
  readonly requestKind: ActivationRequestKind
  readonly policyVersion: string
  readonly compilerVersion: string
  readonly sessionWatermark: SessionSeqCursor
}

/** One bounded batch of activation events, preserving local event order. */
export interface CognitionActivationBatchEvent {
  readonly traceId: ActivationTraceId
  readonly requestId: ActivationRequestId
  readonly batchSeq: number
  readonly sessionWatermark: SessionSeqCursor
  readonly events: readonly ActivationTraceEvent[]
}

/** Explicit request-owner signal emitted when AgentLoop dispatches a marked request. */
export interface CognitionRequestSubmittedEvent {
  readonly traceId: ActivationTraceId
  readonly requestId: ActivationRequestId
  readonly sessionId: SessionId
  readonly agentScope: string
  readonly turn: number
  readonly step: number
  /** Dense request-attempt number within this logical Trace. */
  readonly requestAttempt: number
  readonly requestKind: ActivationRequestKind
  readonly requestOwner: 'dsh-agent-loop'
  readonly requestHeaderSeq?: SessionSeq
  readonly contextEventSeqs: readonly SessionSeq[]
}

/** One submitted request attempt and its durable Session settlement, when available. */
export interface CognitionRequestAttempt {
  readonly requestAttempt: number
  readonly submissionEventSeq: SessionSeq
  readonly settlementEventSeq?: SessionSeq
  readonly settlementType?: 'assistant/message' | 'assistant/attempt'
}

/** Durable trace completion facts and the prepared Context Manifest, when available. */
export interface CognitionTraceEndEvent {
  readonly traceId: ActivationTraceId
  readonly requestId: ActivationRequestId
  readonly status: ActivationTrace['status']
  readonly sessionWatermark: SessionSeqCursor
  readonly coverage: ActivationTrace['coverage']
  readonly manifest?: ContextManifest
  readonly requestHeaderSeq?: SessionSeq
  readonly contextEventSeqs?: readonly SessionSeq[]
  readonly requestAttempts?: readonly CognitionRequestAttempt[]
  readonly assistantEventSeq?: SessionSeq
  /** The last failed attempt settlement, retained for the single-attempt view. */
  readonly attemptEventSeq?: SessionSeq
  /** Every failed attempt settlement for this logical request, in append order. */
  readonly attemptEventSeqs?: readonly SessionSeq[]
  /** Number of settled adapter attempts, including a final assistant message. */
  readonly attemptCount?: number
}
