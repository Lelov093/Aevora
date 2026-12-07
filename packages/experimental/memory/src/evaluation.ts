/** Keyless evaluation schemas and metrics for advanced Memory candidates. */

import { z } from 'zod'
import { memoryEmotionRepresentationSchema, memoryScopeSchema, type MemoryEmotionRepresentation, type MemoryScope } from './types.ts'

const evaluationIdSchema = z.string().min(1)
const finiteNumberSchema = z.number().finite()
const dimensionValuesSchema = z.record(z.string().min(1), finiteNumberSchema).refine(
  values => Object.keys(values).length > 0,
  'Evaluation dimension values must contain at least one named value',
)

/** Age buckets used by the reviewed natural-semantic corpus. */
export const memoryNaturalAgeBucketSchema = z.enum(['fresh', 'short', 'medium', 'long'])
/** Age bucket for one reviewed natural-semantic case. */
export type MemoryNaturalAgeBucket = z.infer<typeof memoryNaturalAgeBucketSchema>

/** Semantic outcome label assigned during corpus review. */
export const memoryNaturalOutcomeSchema = z.enum(['positive', 'negative', 'correction', 'revision'])
/** Semantic outcome represented by one reviewed corpus case. */
export type MemoryNaturalOutcome = z.infer<typeof memoryNaturalOutcomeSchema>

/** Action expected from a Memory consumer for one reviewed case. */
export const memoryNaturalExpectedActionSchema = z.enum(['recall', 'exclude', 'supersede', 'retain-revision'])
/** Expected Memory action for one reviewed corpus case. */
export type MemoryNaturalExpectedAction = z.infer<typeof memoryNaturalExpectedActionSchema>

/** Review decision for one natural-semantic case. */
export const memoryNaturalReviewDecisionSchema = z.enum(['accepted', 'rejected', 'uncertain'])
/** Reviewed decision for one natural-semantic case. */
export type MemoryNaturalReviewDecision = z.infer<typeof memoryNaturalReviewDecisionSchema>

/** One manually reviewed natural-semantic Memory case. */
export const memoryNaturalEvaluationCaseSchema = z.object({
  caseId: evaluationIdSchema,
  sourceRef: z.string().min(1),
  sourceDate: z.string().regex(/^2026-\d{2}-\d{2}$/),
  ageDays: z.number().int().nonnegative(),
  ageBucket: memoryNaturalAgeBucketSchema,
  query: z.string().min(1),
  memoryId: evaluationIdSchema,
  revision: z.number().int().positive(),
  memoryKind: z.enum(['fact', 'preference', 'constraint']),
  memoryContent: z.string().min(1),
  semanticOutcome: memoryNaturalOutcomeSchema,
  expectedAction: memoryNaturalExpectedActionSchema,
  expectedRecall: z.boolean(),
  priorRevision: z.number().int().positive().optional(),
  review: z.object({
    reviewerId: z.string().min(1),
    decision: memoryNaturalReviewDecisionSchema,
    rationale: z.string().min(1),
    reviewedAt: z.string().regex(/^2026-\d{2}-\d{2}$/),
  }).strict(),
}).strict().superRefine((evaluationCase, context) => {
  const expectedBucket = evaluationCase.ageDays === 0
    ? 'fresh'
    : evaluationCase.ageDays <= 7
      ? 'short'
      : evaluationCase.ageDays <= 30
        ? 'medium'
        : 'long'
  if (evaluationCase.ageBucket !== expectedBucket) {
    context.addIssue({ code: 'custom', path: ['ageBucket'], message: `Age bucket must be '${expectedBucket}' for ${evaluationCase.ageDays} days` })
  }
  if (evaluationCase.semanticOutcome === 'positive' && (!evaluationCase.expectedRecall || evaluationCase.expectedAction !== 'recall')) {
    context.addIssue({ code: 'custom', path: ['expectedAction'], message: 'Positive cases must recall the reviewed Memory' })
  }
  if (evaluationCase.semanticOutcome === 'negative' && (evaluationCase.expectedRecall || evaluationCase.expectedAction !== 'exclude')) {
    context.addIssue({ code: 'custom', path: ['expectedAction'], message: 'Negative cases must exclude the reviewed Memory' })
  }
  if (evaluationCase.semanticOutcome === 'correction' && (evaluationCase.expectedRecall || evaluationCase.expectedAction !== 'supersede' || evaluationCase.priorRevision === undefined)) {
    context.addIssue({ code: 'custom', path: ['priorRevision'], message: 'Correction cases must supersede a prior revision' })
  }
  if (evaluationCase.semanticOutcome === 'revision' && (!evaluationCase.expectedRecall || evaluationCase.expectedAction !== 'retain-revision')) {
    context.addIssue({ code: 'custom', path: ['expectedAction'], message: 'Revision cases must retain the reviewed revision' })
  }
}).describe('Aevora natural-semantic Memory review case')
/** Parsed independent natural-semantic corpus for C1-MEM-09. */
export const memoryNaturalEvaluationFixtureSchema = z.object({
  fixtureVersion: z.literal('memory-natural-review-v0.1'),
  status: z.literal('reviewed-natural-corpus'),
  sourceCorpus: z.string().min(1),
  syntheticFixtureRefs: z.array(z.string()).max(0),
  reviewProtocol: z.object({
    reviewerCount: z.number().int().positive(),
    reviewerMode: z.enum(['single-maintainer', 'independent-double-review']),
    labelSet: z.array(memoryNaturalOutcomeSchema).min(4),
  }).strict(),
  cases: z.array(memoryNaturalEvaluationCaseSchema).min(1),
}).strict()
/** Independent natural-semantic Memory review corpus. */
export type MemoryNaturalEvaluationFixture = z.infer<typeof memoryNaturalEvaluationFixtureSchema>

/** Corpus distribution and review metrics for C1-MEM-09. */
export interface MemoryNaturalCorpusMetrics {
  /** Number of reviewed natural-semantic cases. */
  readonly caseCount: number
  /** Counts by semantic outcome. */
  readonly outcomeCounts: Readonly<Record<MemoryNaturalOutcome, number>>
  /** Counts by age bucket. */
  readonly ageBucketCounts: Readonly<Record<MemoryNaturalAgeBucket, number>>
  /** Counts by review decision. */
  readonly reviewDecisionCounts: Readonly<Record<MemoryNaturalReviewDecision, number>>
  /** Whether the corpus uses unequal age-bucket counts. */
  readonly hasUnequalAgeBucketCounts: boolean
  /** Number of cases accepted by the review. */
  readonly acceptedCaseCount: number
}

/**
 * Summarize the independent natural-semantic corpus without fitting a model.
 * @param cases - reviewed natural-semantic cases.
 * @returns outcome, age-bucket, and review distributions.
 */
export function evaluateNaturalMemoryCorpus(
  cases: readonly z.infer<typeof memoryNaturalEvaluationCaseSchema>[],
): MemoryNaturalCorpusMetrics {
  if (cases.length === 0) throw new RangeError('Natural Memory corpus requires at least one case')
  const ids = new Set<string>()
  const outcomeCounts: Record<MemoryNaturalOutcome, number> = { positive: 0, negative: 0, correction: 0, revision: 0 }
  const ageBucketCounts: Record<MemoryNaturalAgeBucket, number> = { fresh: 0, short: 0, medium: 0, long: 0 }
  const reviewDecisionCounts: Record<MemoryNaturalReviewDecision, number> = { accepted: 0, rejected: 0, uncertain: 0 }
  for (const evaluationCase of cases) {
    if (ids.has(evaluationCase.caseId)) throw new RangeError(`Duplicate natural Memory case '${evaluationCase.caseId}'`)
    ids.add(evaluationCase.caseId)
    outcomeCounts[evaluationCase.semanticOutcome] += 1
    ageBucketCounts[evaluationCase.ageBucket] += 1
    reviewDecisionCounts[evaluationCase.review.decision] += 1
  }
  const bucketCounts = Object.values(ageBucketCounts)
  return {
    caseCount: cases.length,
    outcomeCounts,
    ageBucketCounts,
    reviewDecisionCounts,
    hasUnequalAgeBucketCounts: new Set(bucketCounts).size > 1,
    acceptedCaseCount: reviewDecisionCounts.accepted,
  }
}

/** One observed retention outcome used by a replayable ranking fixture. */
export const memoryRetentionEvaluationCaseSchema = z.object({
  caseId: evaluationIdSchema,
  groupId: evaluationIdSchema,
  elapsedMs: z.number().int().nonnegative(),
  observedRecall: z.boolean(),
}).strict()
/** One retention outcome in the keyless evaluation corpus. */
export type MemoryRetentionEvaluationCase = z.infer<typeof memoryRetentionEvaluationCaseSchema>

/** One returned record used to measure recall safety. */
export const memoryRecallSafetyReturnSchema = z.object({
  memoryId: evaluationIdSchema,
  scope: memoryScopeSchema,
  recallState: z.enum(['enabled', 'forgotten']),
  deletionState: z.enum(['active', 'delete_pending', 'deleted']),
}).strict()
/** One observed returned record in a recall-safety case. */
export type MemoryRecallSafetyReturn = z.infer<typeof memoryRecallSafetyReturnSchema>

/** One recall-safety outcome with explicit expected and returned records. */
export const memoryRecallSafetyEvaluationCaseSchema = z.object({
  caseId: evaluationIdSchema,
  requestedScope: memoryScopeSchema,
  expectedMemoryIds: z.array(evaluationIdSchema),
  returned: z.array(memoryRecallSafetyReturnSchema),
}).strict()
/** One recall-safety case in the keyless evaluation corpus. */
export type MemoryRecallSafetyEvaluationCase = z.infer<typeof memoryRecallSafetyEvaluationCaseSchema>

/** One emotion representation prediction and its observed comparison value. */
export const memoryEmotionEvaluationCaseSchema = z.object({
  caseId: evaluationIdSchema,
  representation: memoryEmotionRepresentationSchema,
  predicted: dimensionValuesSchema,
  observed: dimensionValuesSchema,
}).strict()
/** One emotion representation comparison case. */
export type MemoryEmotionEvaluationCase = z.infer<typeof memoryEmotionEvaluationCaseSchema>

/** Explicit relation target outcome used by a keyless interference fixture. */
export const memoryInterferenceEvaluationCaseSchema = z.object({
  caseId: evaluationIdSchema,
  groupId: evaluationIdSchema,
  relationKind: z.enum(['same_entity', 'contradicts']),
  candidateId: evaluationIdSchema,
  targetId: evaluationIdSchema,
  expectedOutcome: z.enum(['co-visible-duplicate', 'target-wins', 'candidate-wins']),
  observedOutcome: z.enum(['co-visible-duplicate', 'target-wins', 'candidate-wins', 'unresolved']),
  relationExpanded: z.boolean(),
  candidateFiltered: z.boolean(),
  candidateSelected: z.boolean(),
  targetSelected: z.boolean(),
}).strict()
/** One explicit relation target outcome in the keyless interference corpus. */
export type MemoryInterferenceEvaluationCase = z.infer<typeof memoryInterferenceEvaluationCaseSchema>

/** Versioned keyless corpus for explicit Memory interference targets. */
export const memoryInterferenceEvaluationFixtureSchema = z.object({
  fixtureVersion: z.literal('memory-interference-evaluation-v0.1'),
  status: z.literal('recorded-keyless-evaluation'),
  cases: z.array(memoryInterferenceEvaluationCaseSchema).min(1),
}).strict()
/** Parsed keyless interference target corpus. */
export type MemoryInterferenceEvaluationFixture = z.infer<typeof memoryInterferenceEvaluationFixtureSchema>

/** Metrics for relation expansion and explicit target outcomes. */
export interface MemoryInterferenceMetrics {
  /** Number of target cases consumed. */
  readonly caseCount: number
  /** Number of relations observed in Activation Trace. */
  readonly relationExpandedCount: number
  /** Number of cases whose observed outcome matches the expected outcome. */
  readonly expectedOutcomeCount: number
  /** Fraction of target outcomes matching the frozen expectation. */
  readonly outcomeAccuracy: number
  /** Number of same-entity duplicates kept visible with their target. */
  readonly coVisibleDuplicateCount: number
  /** Number of contradiction candidates filtered in favor of their target. */
  readonly targetWinsCount: number
  /** Number of candidate-wins outcomes. */
  readonly candidateWinsCount: number
  /** Number of unresolved relation outcomes. */
  readonly unresolvedCount: number
}

/**
 * Evaluate explicit relation targets without deriving a numeric interference penalty.
 * @param cases - frozen relation target outcomes from Activation Trace.
 * @returns relation expansion and expected-outcome metrics.
 */
export function evaluateInterferenceTargets(
  cases: readonly MemoryInterferenceEvaluationCase[],
): MemoryInterferenceMetrics {
  if (cases.length === 0) throw new RangeError('Interference evaluation requires at least one case')
  const ids = new Set<string>()
  let relationExpandedCount = 0
  let expectedOutcomeCount = 0
  let coVisibleDuplicateCount = 0
  let targetWinsCount = 0
  let candidateWinsCount = 0
  let unresolvedCount = 0
  for (const evaluationCase of cases) {
    if (ids.has(evaluationCase.caseId)) throw new RangeError(`Duplicate interference evaluation case '${evaluationCase.caseId}'`)
    ids.add(evaluationCase.caseId)
    if (evaluationCase.relationExpanded) relationExpandedCount += 1
    if (evaluationCase.observedOutcome === evaluationCase.expectedOutcome) expectedOutcomeCount += 1
    if (evaluationCase.observedOutcome === 'co-visible-duplicate') coVisibleDuplicateCount += 1
    if (evaluationCase.observedOutcome === 'target-wins') targetWinsCount += 1
    if (evaluationCase.observedOutcome === 'candidate-wins') candidateWinsCount += 1
    if (evaluationCase.observedOutcome === 'unresolved') unresolvedCount += 1
  }
  return {
    caseCount: cases.length,
    relationExpandedCount,
    expectedOutcomeCount,
    outcomeAccuracy: expectedOutcomeCount / cases.length,
    coVisibleDuplicateCount,
    targetWinsCount,
    candidateWinsCount,
    unresolvedCount,
  }
}

/** Versioned keyless corpus for retention, safety, and affect evaluation. */
export const memoryEvaluationFixtureSchema = z.object({
  fixtureVersion: z.literal('memory-evaluation-v0.1'),
  status: z.literal('recorded-keyless-evaluation'),
  retention: z.array(memoryRetentionEvaluationCaseSchema).min(1),
  recallSafety: z.array(memoryRecallSafetyEvaluationCaseSchema).min(1),
  emotion: z.array(memoryEmotionEvaluationCaseSchema).min(1),
}).strict()
/** Parsed keyless evaluation corpus. */
export type MemoryEvaluationFixture = z.infer<typeof memoryEvaluationFixtureSchema>

/** Candidate score paired with one observed retention outcome. */
export interface MemoryRetentionRankingPrediction {
  /** Case identity from the evaluation corpus. */
  readonly caseId: string
  /** Query or comparison group identity. */
  readonly groupId: string
  /** Candidate model output in its native ranking scale. */
  readonly score: number
  /** Observed outcome used as the ranking label. */
  readonly observedRecall: boolean
}

/** Pairwise ranking metrics for one candidate model or explicit combination. */
export interface MemoryRetentionRankingMetrics {
  /** Number of predictions consumed. */
  readonly caseCount: number
  /** Number of comparison groups consumed. */
  readonly groupCount: number
  /** Number of relevant-versus-irrelevant pairs compared. */
  readonly pairCount: number
  /** Fraction of pairs in which the relevant item ranked higher, with ties worth one half. */
  readonly pairwiseAccuracy: number | null
}

/**
 * Evaluate ranking quality without interpreting a native score as a probability.
 * @param predictions - scored cases paired with observed outcomes.
 * @returns pairwise ranking metrics.
 */
export function evaluateRetentionRanking(predictions: readonly MemoryRetentionRankingPrediction[]): MemoryRetentionRankingMetrics {
  if (predictions.length === 0) throw new RangeError('Retention ranking evaluation requires at least one prediction')
  const ids = new Set<string>()
  const groups = new Map<string, MemoryRetentionRankingPrediction[]>()
  for (const prediction of predictions) {
    if (ids.has(prediction.caseId)) throw new RangeError(`Duplicate retention evaluation case '${prediction.caseId}'`)
    if (!Number.isFinite(prediction.score)) throw new RangeError('Retention ranking scores must be finite')
    ids.add(prediction.caseId)
    const group = groups.get(prediction.groupId)
    if (group === undefined) groups.set(prediction.groupId, [prediction])
    else group.push(prediction)
  }
  let pairCount = 0
  let correctPairs = 0
  for (const group of groups.values()) {
    for (let leftIndex = 0; leftIndex < group.length; leftIndex += 1) {
      for (let rightIndex = leftIndex + 1; rightIndex < group.length; rightIndex += 1) {
        const left = group[leftIndex]!
        const right = group[rightIndex]!
        if (left.observedRecall === right.observedRecall) continue
        pairCount += 1
        const relevant = left.observedRecall ? left : right
        const irrelevant = left.observedRecall ? right : left
        if (relevant.score > irrelevant.score) correctPairs += 1
        else if (relevant.score === irrelevant.score) correctPairs += 0.5
      }
    }
  }
  return {
    caseCount: predictions.length,
    groupCount: groups.size,
    pairCount,
    pairwiseAccuracy: pairCount === 0 ? null : correctPairs / pairCount,
  }
}

/** Probability prediction paired with a held-out binary outcome. */
export interface MemoryCalibrationPrediction {
  /** Probability emitted by a calibrated candidate. */
  readonly probability: number
  /** Held-out observed recall outcome. */
  readonly observedRecall: boolean
}

/** One deterministic probability calibration bin. */
export interface MemoryCalibrationBin {
  /** Zero-based bin index. */
  readonly index: number
  /** Inclusive lower probability boundary. */
  readonly lowerBound: number
  /** Exclusive upper boundary except for the final bin. */
  readonly upperBound: number
  /** Number of observations in the bin. */
  readonly count: number
  /** Mean predicted probability, or null for an empty bin. */
  readonly meanProbability: number | null
  /** Observed positive rate, or null for an empty bin. */
  readonly observedRate: number | null
  /** Absolute calibration gap, or null for an empty bin. */
  readonly absoluteGap: number | null
}

/** Calibration metrics for a held-out probability output. */
export interface MemoryCalibrationMetrics {
  /** Number of predictions consumed. */
  readonly caseCount: number
  /** Mean squared probability error. */
  readonly brierScore: number
  /** Mean logarithmic loss, possibly positive infinity for an impossible prediction. */
  readonly logLoss: number
  /** Expected calibration error over the requested bins. */
  readonly expectedCalibrationError: number
  /** Deterministic bin summaries. */
  readonly bins: readonly MemoryCalibrationBin[]
}

/**
 * Evaluate calibrated probabilities against held-out binary outcomes.
 * @param predictions - probability predictions paired with observations.
 * @param binCount - positive number of deterministic calibration bins.
 * @returns Brier, log-loss, calibration-error, and bin metrics.
 */
export function evaluateProbabilityCalibration(
  predictions: readonly MemoryCalibrationPrediction[],
  binCount: number,
): MemoryCalibrationMetrics {
  if (predictions.length === 0) throw new RangeError('Probability calibration requires at least one prediction')
  if (!Number.isSafeInteger(binCount) || binCount <= 0) throw new RangeError('Calibration binCount must be a positive integer')
  const bins = Array.from({ length: binCount }, (_, index): MutableCalibrationBin => ({ index, probabilities: [], outcomes: [] }))
  let brierTotal = 0
  let logLossTotal = 0
  for (const prediction of predictions) {
    if (!Number.isFinite(prediction.probability) || prediction.probability < 0 || prediction.probability > 1) {
      throw new RangeError('Calibration probabilities must be between zero and one')
    }
    const outcome = prediction.observedRecall ? 1 : 0
    brierTotal += (prediction.probability - outcome) ** 2
    if (prediction.probability === 0 || prediction.probability === 1) {
      if (prediction.probability !== outcome) logLossTotal = Number.POSITIVE_INFINITY
    } else if (Number.isFinite(logLossTotal)) {
      logLossTotal += prediction.observedRecall ? -Math.log(prediction.probability) : -Math.log1p(-prediction.probability)
    }
    const binIndex = Math.min(binCount - 1, Math.floor(prediction.probability * binCount))
    const bin = bins[binIndex]!
    bin.probabilities.push(prediction.probability)
    bin.outcomes.push(outcome)
  }
  const materializedBins = bins.map((bin): MemoryCalibrationBin => {
    if (bin.probabilities.length === 0) {
      return {
        index: bin.index,
        lowerBound: bin.index / binCount,
        upperBound: (bin.index + 1) / binCount,
        count: 0,
        meanProbability: null,
        observedRate: null,
        absoluteGap: null,
      }
    }
    const meanProbability = average(bin.probabilities)
    const observedRate = average(bin.outcomes)
    return {
      index: bin.index,
      lowerBound: bin.index / binCount,
      upperBound: (bin.index + 1) / binCount,
      count: bin.probabilities.length,
      meanProbability,
      observedRate,
      absoluteGap: Math.abs(meanProbability - observedRate),
    }
  })
  const expectedCalibrationError = materializedBins.reduce((sum, bin) => {
    return sum + (bin.count / predictions.length) * (bin.absoluteGap ?? 0)
  }, 0)
  return {
    caseCount: predictions.length,
    brierScore: brierTotal / predictions.length,
    logLoss: logLossTotal / predictions.length,
    expectedCalibrationError,
    bins: materializedBins,
  }
}

/** Recall-safety metrics for false, deleted, forgotten, and cross-scope returns. */
export interface MemoryRecallSafetyMetrics {
  /** Number of safety cases consumed. */
  readonly caseCount: number
  /** Number of returned records consumed. */
  readonly returnedCount: number
  /** Returned records absent from the case's expected set. */
  readonly falseRecallCount: number
  /** Returned records that were forgotten or physically deleted. */
  readonly deletionLeakageCount: number
  /** Returned records outside the requested scope. */
  readonly scopeLeakageCount: number
  /** False recalls divided by returned records, or null when no records were returned. */
  readonly falseRecallRate: number | null
  /** Deletion leaks divided by returned records, or null when no records were returned. */
  readonly deletionLeakageRate: number | null
  /** Scope leaks divided by returned records, or null when no records were returned. */
  readonly scopeLeakageRate: number | null
}

/**
 * Evaluate recall safety without mutating or querying Memory state.
 * @param cases - explicit returned and expected record cases.
 * @returns false-recall, deletion-leakage, and scope-leakage metrics.
 */
export function evaluateRecallSafety(cases: readonly MemoryRecallSafetyEvaluationCase[]): MemoryRecallSafetyMetrics {
  if (cases.length === 0) throw new RangeError('Recall safety evaluation requires at least one case')
  let returnedCount = 0
  let falseRecallCount = 0
  let deletionLeakageCount = 0
  let scopeLeakageCount = 0
  for (const evaluationCase of cases) {
    const expected = new Set(evaluationCase.expectedMemoryIds)
    returnedCount += evaluationCase.returned.length
    for (const returned of evaluationCase.returned) {
      if (!expected.has(returned.memoryId)) falseRecallCount += 1
      if (returned.recallState === 'forgotten' || returned.deletionState !== 'active') deletionLeakageCount += 1
      if (!sameScope(evaluationCase.requestedScope, returned.scope)) scopeLeakageCount += 1
    }
  }
  return {
    caseCount: cases.length,
    returnedCount,
    falseRecallCount,
    deletionLeakageCount,
    scopeLeakageCount,
    falseRecallRate: returnedCount === 0 ? null : falseRecallCount / returnedCount,
    deletionLeakageRate: returnedCount === 0 ? null : deletionLeakageCount / returnedCount,
    scopeLeakageRate: returnedCount === 0 ? null : scopeLeakageCount / returnedCount,
  }
}

/** Aggregate mean absolute error by affective representation. */
export interface MemoryEmotionRepresentationMetrics {
  /** Representation identifier. */
  readonly representation: MemoryEmotionRepresentation
  /** Number of cases consumed for this representation. */
  readonly caseCount: number
  /** Number of compared dimension values. */
  readonly comparedDimensionCount: number
  /** Number of observed values missing from predictions. */
  readonly missingPredictionCount: number
  /** Number of predicted values missing from observations. */
  readonly missingObservationCount: number
  /** Mean absolute error, or null when no dimensions overlap. */
  readonly meanAbsoluteError: number | null
}

/**
 * Evaluate valence-arousal and richer dimensional predictions separately.
 * @param cases - named-dimension predictions paired with observations.
 * @returns one mean-absolute-error summary per representation.
 */
export function evaluateEmotionRepresentations(
  cases: readonly MemoryEmotionEvaluationCase[],
): readonly MemoryEmotionRepresentationMetrics[] {
  if (cases.length === 0) throw new RangeError('Emotion evaluation requires at least one case')
  const groups = new Map<MemoryEmotionRepresentation, MemoryEmotionEvaluationCase[]>()
  for (const evaluationCase of cases) {
    const group = groups.get(evaluationCase.representation)
    if (group === undefined) groups.set(evaluationCase.representation, [evaluationCase])
    else group.push(evaluationCase)
  }
  return [...groups.entries()].map(([representation, group]) => {
    let comparedDimensionCount = 0
    let missingPredictionCount = 0
    let missingObservationCount = 0
    let absoluteError = 0
    for (const evaluationCase of group) {
      for (const [dimension, observed] of Object.entries(evaluationCase.observed)) {
        const predicted = evaluationCase.predicted[dimension]
        if (predicted === undefined) missingPredictionCount += 1
        else {
          comparedDimensionCount += 1
          absoluteError += Math.abs(predicted - observed)
        }
      }
      for (const dimension of Object.keys(evaluationCase.predicted)) {
        if (evaluationCase.observed[dimension] === undefined) missingObservationCount += 1
      }
    }
    return {
      representation,
      caseCount: group.length,
      comparedDimensionCount,
      missingPredictionCount,
      missingObservationCount,
      meanAbsoluteError: comparedDimensionCount === 0 ? null : absoluteError / comparedDimensionCount,
    }
  })
}

interface MutableCalibrationBin {
  readonly index: number
  readonly probabilities: number[]
  readonly outcomes: number[]
}

function average(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

function sameScope(left: MemoryScope, right: MemoryScope): boolean {
  if (left.kind !== right.kind) return false
  if (left.kind === 'user') return true
  return right.kind === 'workspace' && left.id === right.id
}
