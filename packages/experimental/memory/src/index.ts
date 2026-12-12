/** Experimental confirmed Memory domain owner and provider. */

import { MemoryService } from './host.ts'

export type * from './types.ts'
export type * from './advanced.ts'
export type * from './evaluation.ts'
export type * from './provider.ts'
export {
  MemoryEvidenceId, MemoryFeedbackEventId, MemoryId, MemoryRelationId, memoryRecallabilityAt, memoryValidityAt,
} from './types.ts'
export {
  actrBaseLevelActivation, applyInterferencePenalty, combineRetentionScores, exponentialRetentionScore,
  memoryAccessibilityOutputSchema, memoryRetentionCombinationSchema, memoryRetentionModelIdSchema,
  memoryRetentionSelectionSchema, powerLawRetentionScore,
} from './advanced.ts'
export {
  evaluateEmotionRepresentations, evaluateInterferenceTargets, evaluateProbabilityCalibration, evaluateRecallSafety,
  evaluateNaturalMemoryCorpus, evaluateRetentionRanking, memoryEmotionEvaluationCaseSchema, memoryEvaluationFixtureSchema,
  memoryInterferenceEvaluationCaseSchema, memoryInterferenceEvaluationFixtureSchema,
  memoryNaturalAgeBucketSchema, memoryNaturalEvaluationCaseSchema, memoryNaturalEvaluationFixtureSchema,
  memoryNaturalExpectedActionSchema, memoryNaturalOutcomeSchema, memoryNaturalReviewDecisionSchema,
  memoryRecallSafetyEvaluationCaseSchema, memoryRecallSafetyReturnSchema, memoryRetentionEvaluationCaseSchema,
} from './evaluation.ts'
export { memoryDomainSpec, MEMORY_DOMAIN_VERSION } from './storage.ts'
export {
  MemoryCandidateRejectedError, MemoryDeletionNotAllowedError, MemoryError, MemoryNotFoundError, MemoryRevisionConflictError,
  createKeylessMemoryProvider, createMemoryProvider, filterMemoryItems,
} from './provider.ts'
export { MemoryService, createDomainMemoryStore } from './host.ts'

export { personalMaterialFilter, type PersonalMaterial, type PersonalSource } from './personal-evidence.ts'
export { CONVERSATION_PREFERENCE_POLICY, conversationPreferences, matchesConversationScene } from './conversation-preference.ts'

/** Confirmed task facts whose applicability names a task for on-demand owner recall. */
export const TASK_CONTINUATION_POLICY = 'aevora-task-continuation-v1'

export default MemoryService
