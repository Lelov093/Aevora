/** Deterministic, keyless Context Activation baseline for confirmed Memory. */

import {
  CONVERSATION_PREFERENCE_POLICY,
  TASK_CONTINUATION_POLICY,
  exponentialRetentionScore,
  memoryRecallabilityAt, memoryValidityAt,
  type MemoryItem, type MemoryKind, type MemoryProvider, type MemoryScope,
} from '@deepseek-ai/dsh-experimental-memory'
import type { SessionId, SessionSeqCursor } from '@deepseek-ai/dsh-session/types'
import {
  ActivationRequestId,
  ActivationTraceId,
  CognitiveSourceId,
  ContextManifestId,
  type ActivationRequestKind,
  type ActivationTrace,
  type ActivationTraceEvent,
  type ContextManifest,
} from './types.ts'
import { activationTraceSchema, contextManifestSchema } from './schema.ts'
import { memoryRelationId } from './memory-world.ts'
import { compileContextManifest } from './context-compiler.ts'
import { TASK_CONTINUATION_GUIDANCE, recallLimitsSchema, requestMatcher, walkMemoryRelations, type RecallLimits, type RecallQueryMessage } from './associative-recall.ts'
import { recallKey, type EpisodeContextCandidate } from './episode-context.ts'

/** Input frame for deterministic confirmed-Memory candidate selection. */
export interface DeterministicMemoryActivationRequest {
  readonly sessionId: SessionId
  readonly requestId: string
  readonly agentScope: string
  readonly turn: number
  readonly step: number
  readonly attempt: number
  readonly requestKind?: ActivationRequestKind
  readonly sessionWatermark: SessionSeqCursor
  readonly scope: MemoryScope
  readonly budgetTokens: number
  /** Omit only for explicit whole-snapshot evaluations. An empty observed query admits pinned Memory only. */
  readonly queryMessages?: readonly RecallQueryMessage[]
  readonly recallLimits?: RecallLimits
  readonly eligibleItems?: readonly MemoryItem[]
  /** Current, revision-checked feedback on matching scene preferences. */
  readonly preferenceFeedback?: ReadonlyMap<MemoryItem['memoryId'], PreferenceFeedbackCount>
  readonly maxCandidates?: number
  readonly allowedKinds?: readonly MemoryKind[]
  /** Minimum read-time recall accessibility for a candidate. */
  readonly minimumRecallability?: number
  readonly policyVersion?: string
  readonly compilerVersion?: string
  readonly now?: number
  /** Optional explicit accessibility recipe used only when an Aevora policy opts in. */
  readonly accessibilityPolicy?: MemoryAccessibilityPolicy
  readonly traceId?: string
  readonly estimateTokens?: (item: MemoryItem) => number
  readonly episodes?: readonly EpisodeContextCandidate[]
}

/** Independent explained ratings of replies that used a standing preference. */
export interface PreferenceFeedbackCount {
  readonly support: number
  readonly concerns: number
}

/** Explicit Context Activation accessibility recipe. */
export type MemoryAccessibilityPolicy =
  | { readonly kind: 'deterministic-v0.1' }
  | { readonly kind: 'exponential-v1'; readonly timeConstantMs: number; readonly calibrationRef?: string }

/** Result of one deterministic Memory-only activation preparation. */
export interface DeterministicMemoryActivationResult {
  readonly trace: ActivationTrace
  readonly manifest: ContextManifest
  /** Selected records retained in-process for an optional model-visible attachment; never persisted in cognition events. */
  readonly selectedItems: readonly MemoryItem[]
  readonly selectedEpisodes?: readonly EpisodeContextCandidate[]
}

interface Candidate {
  readonly item: MemoryItem
  readonly sourceId: ReturnType<typeof CognitiveSourceId>
  readonly estimatedTokens: number
  readonly recallability: number
  readonly accessibilityScore?: number
  readonly feedbackBalance: number
}

/** Default version of the deterministic memory activation policy. */
export const DEFAULT_POLICY_VERSION = 'memory-activation-deterministic-v0.1'
/** Default version of the context manifest compiler. */
export const DEFAULT_COMPILER_VERSION = 'memory-context-manifest-v0.1'

/** Convert a confirmed Memory identity into a stable cognitive source identity. */
export function memorySourceId(memoryId: MemoryItem['memoryId']): ReturnType<typeof CognitiveSourceId> {
  return CognitiveSourceId(`memory:${String(memoryId)}`)
}

function estimateMemoryTokens(item: MemoryItem): number {
  const text = `${item.content}\n${item.applicability ?? ''}`
  const guidanceLength = item.policyVersion === TASK_CONTINUATION_POLICY ? TASK_CONTINUATION_GUIDANCE.length + 1 : 0
  return Math.max(1, Math.ceil((text.length + guidanceLength) / 4))
}

function scopeMatches(item: MemoryItem, scope: MemoryScope): boolean {
  if (item.scope.kind === 'user' || scope.kind === 'user') return item.scope.kind === scope.kind
  return item.scope.id === scope.id
}

/**
 * @param item - Current record from the complete Memory snapshot.
 * @param scope - Owner of the request.
 * @param time - Evaluation time in milliseconds.
 * @param minimum - Minimum recall accessibility, when configured.
 * @returns The reason a record is unavailable to selection and automatic history, if any.
 */
export function memoryUnavailable(item: MemoryItem, scope: MemoryScope, time: number, minimum?: number) {
  if (item.admissionState !== 'accepted') return 'memory-not-accepted'
  if (item.recallState !== 'enabled') return 'memory-forgotten'
  if (item.deletionState !== 'active') return 'memory-not-active'
  const validity = memoryValidityAt(item, time)
  if (validity !== 'current') return `memory-${validity}`
  if (!scopeMatches(item, scope)) return 'scope-mismatch'
  if (minimum !== undefined && memoryRecallabilityAt(item, time) < minimum) return 'memory-faded'
  return undefined
}

function latestBySource<T extends { readonly revision: number }>(items: readonly T[], key: (item: T) => string) {
  const latest = new Map<string, T>()
  for (const item of items) {
    const id = key(item)
    const previous = latest.get(id)
    if (!previous || previous.revision < item.revision) latest.set(id, item)
  }
  return latest
}

function compareCandidates(left: Candidate, right: Candidate, policy: MemoryAccessibilityPolicy): number {
  const accessibility = policy.kind === 'exponential-v1'
    ? (right.accessibilityScore ?? 0) - (left.accessibilityScore ?? 0)
    : 0
  return accessibility
    || Number(right.item.pinned) - Number(left.item.pinned)
    || (right.item.importance ?? 0.5) - (left.item.importance ?? 0.5)
    || right.feedbackBalance - left.feedbackBalance
    || right.recallability - left.recallability
    || right.item.updatedAt - left.item.updatedAt
    || String(left.item.memoryId).localeCompare(String(right.item.memoryId))
}

function accessibilityScore(item: MemoryItem, time: number, policy: MemoryAccessibilityPolicy): number | undefined {
  if (policy.kind === 'deterministic-v0.1') return undefined
  const elapsedMs = Math.max(0, time - item.updatedAt)
  return exponentialRetentionScore({ elapsedMs }, policy.timeConstantMs)
}

function policyData(policy: MemoryAccessibilityPolicy): Record<string, string | number> {
  return policy.kind === 'deterministic-v0.1'
    ? { accessibilityModel: policy.kind }
    : {
      accessibilityModel: policy.kind,
      timeConstantMs: policy.timeConstantMs,
      ...(policy.calibrationRef === undefined ? {} : { calibrationRef: policy.calibrationRef }),
    }
}

function event(
  traceId: ReturnType<typeof ActivationTraceId>,
  eventSeq: number,
  time: number,
  stage: ActivationTraceEvent['stage'],
  policyVersion: string,
  sourceRefs: readonly ReturnType<typeof CognitiveSourceId>[] = [],
  extra: Partial<Pick<ActivationTraceEvent, 'candidateState' | 'reasonCode' | 'sessionSeq' | 'data'>> = {},
): ActivationTraceEvent {
  return {
    traceId, eventSeq, time, stage, sourceRefs, policyVersion,
    ...(extra.candidateState === undefined ? {} : { candidateState: extra.candidateState }),
    ...(extra.reasonCode === undefined ? {} : { reasonCode: extra.reasonCode }),
    ...(extra.sessionSeq === undefined ? {} : { sessionSeq: extra.sessionSeq }),
    ...(extra.data === undefined ? {} : { data: extra.data }),
  }
}

/**
 * Select confirmed Memory records with stable scope, state, ordering, and budget rules.
 *
 * This function prepares a Manifest only. It does not inject model-visible content,
 * call an LLM, append Session events, or claim provider submission.
 *
 * @param provider - confirmed Memory provider supplying the candidate snapshot.
 * @param request - deterministic request frame and budget.
 * @returns a validated prepared trace and manifest.
 */
export function prepareDeterministicMemoryActivation(
  provider: MemoryProvider,
  request: DeterministicMemoryActivationRequest,
): DeterministicMemoryActivationResult {
  if (!Number.isInteger(request.budgetTokens) || request.budgetTokens < 0) {
    throw new RangeError('Memory activation budgetTokens must be a non-negative integer')
  }
  if (!Number.isInteger(request.maxCandidates ?? 0) && request.maxCandidates !== undefined) {
    throw new RangeError('Memory activation maxCandidates must be an integer')
  }
  if (request.maxCandidates !== undefined && request.maxCandidates < 0) {
    throw new RangeError('Memory activation maxCandidates must be non-negative')
  }
  if (request.minimumRecallability !== undefined
    && (!Number.isFinite(request.minimumRecallability) || request.minimumRecallability < 0 || request.minimumRecallability > 1)) {
    throw new RangeError('Memory activation minimumRecallability must be between 0 and 1')
  }
  const traceId = ActivationTraceId(request.traceId ?? `trace:${request.requestId}`)
  const requestId = ActivationRequestId(request.requestId)
  const policyVersion = request.policyVersion ?? DEFAULT_POLICY_VERSION
  const compilerVersion = request.compilerVersion ?? DEFAULT_COMPILER_VERSION
  const time = request.now ?? 0
  const accessibilityPolicy = request.accessibilityPolicy ?? { kind: 'deterministic-v0.1' as const }
  const requestKind = request.requestKind ?? 'main'
  const estimate = request.estimateTokens ?? estimateMemoryTokens
  const allowedKinds = request.allowedKinds === undefined ? undefined : new Set(request.allowedKinds)
  const byId = latestBySource(request.eligibleItems ?? provider.list({ includeForgotten: true }), item => item.memoryId)
  const all = [...byId.values()]
  const episodes = [...latestBySource(request.episodes ?? [], episode => recallKey(episode.sourceId, episode.diary)).values()]
  const limits = recallLimitsSchema.parse(request.recallLimits ?? {})
  const query = request.queryMessages
  const match = requestMatcher(query ?? [], all, time)
  const events: ActivationTraceEvent[] = [
    event(traceId, 1, time, 'activation.started', policyVersion, [], {
      data: { requestKind, budgetTokens: request.budgetTokens, ...policyData(accessibilityPolicy) },
    }),
    event(traceId, 2, time, 'activation.frame_ready', policyVersion, [], {
      data: { scope: request.scope.kind, ...(query !== undefined && { retrieval: 'lexical-directed-v1', queryMessageIds: query.map(m => m.id), ...limits }) },
    }),
  ]
  const eligible: Candidate[] = []
  let sequence = events.length
  function denial(item: MemoryItem) {
    const unavailable = memoryUnavailable(item, request.scope, time, request.minimumRecallability)
    if (unavailable) return unavailable
    if ((item.policyVersion === CONVERSATION_PREFERENCE_POLICY || item.policyVersion === TASK_CONTINUATION_POLICY)
      && match(item).length === 0) return 'applicability-mismatch'
    return allowedKinds !== undefined && !allowedKinds.has(item.kind) ? 'kind-not-allowed' : undefined
  }
  function assess(item: MemoryItem) {
    const sourceId = memorySourceId(item.memoryId)
    const deniedReason = denial(item)
    sequence += 1
    if (deniedReason !== undefined) {
      events.push(event(traceId, sequence, time, 'activation.candidate_assessed', policyVersion, [sourceId], {
        candidateState: 'denied', reasonCode: deniedReason,
      }))
      return
    }
    const recallability = memoryRecallabilityAt(item, time)
    const estimatedTokens = estimate(item)
    if (!Number.isInteger(estimatedTokens) || estimatedTokens < 0) {
      throw new RangeError(`Memory activation estimate for '${String(item.memoryId)}' must be a non-negative integer`)
    }
    const score = accessibilityScore(item, time, accessibilityPolicy)
    const feedback = item.policyVersion === CONVERSATION_PREFERENCE_POLICY ? request.preferenceFeedback?.get(item.memoryId) : undefined
    const feedbackBalance = feedback ? feedback.support - feedback.concerns : 0
    events.push(event(traceId, sequence, time, 'activation.candidate_assessed', policyVersion, [sourceId], {
      candidateState: 'assessed', reasonCode: 'scope-and-state-match', data: {
        estimatedTokens, importance: item.importance ?? 0.5, recallability,
        ...(score === undefined ? {} : { accessibilityScore: score, ...policyData(accessibilityPolicy) }),
        ...(feedback === undefined ? {} : { sceneFeedback: { support: feedback.support, concerns: feedback.concerns, balance: feedbackBalance } }),
      },
    }))
    eligible.push({ item, sourceId, estimatedTokens, recallability, feedbackBalance,
      ...(score === undefined ? {} : { accessibilityScore: score }) })
  }
  const offered = episodes.map(episode => episode.sourceId)
  if (query === undefined || offered.length) {
    const refs = query === undefined ? [...all.map(i => memorySourceId(i.memoryId)), ...offered] : offered
    events.push(event(traceId, ++sequence, time, 'activation.candidates_found', policyVersion, refs, {
      candidateState:'discovered', data:{count:refs.length, source:query === undefined
        ? episodes.length ? 'confirmed-memory-and-session-episodes' : 'confirmed-memory-snapshot' : 'session-episodes'},
    }))
  }
  if (query === undefined) {
    for (const item of all) assess(item)
  } else {
    const relevance = new Map<string, number>()
    for (const item of all) {
      if (denial(item)) continue
      const hits = match(item)
      if (!hits.length && !item.pinned) continue
      const score = hits.reduce((n, hit) => n + hit.contentMatches + hit.applicabilityMatches, 0)
      if (score) relevance.set(item.memoryId, score)
      events.push(event(traceId, ++sequence, time, 'activation.candidates_found', policyVersion, [memorySourceId(item.memoryId)], {
        candidateState:'discovered', reasonCode:score ? 'request-direct-hit' : 'pinned-memory',
        data:{sourceRevision:item.revision, hits, matchCount:score,
          ...(item.policyVersion === CONVERSATION_PREFERENCE_POLICY && { matchKind: 'conversation-scene' }),
          ...(item.policyVersion === TASK_CONTINUATION_POLICY && { matchKind: 'task-name' })},
      }))
      assess(item)
    }
    const seeds = eligible.filter(c => relevance.has(c.item.memoryId)).sort((a,b) =>
      relevance.get(b.item.memoryId)! - relevance.get(a.item.memoryId)! || compareCandidates(a,b,accessibilityPolicy))
    const known = new Set(eligible.map(c => String(c.item.memoryId)))
    for (const reached of walkMemoryRelations(seeds.map(c => c.item), known, byId, item => !denial(item), limits)) {
      const {from, visit, reason} = reached
      const fromId = memorySourceId(from.item.memoryId)
      const path = {rootId:memorySourceId(from.root.memoryId), rootRank:from.rootRank, fromRevision:from.item.revision, depth:from.depth + 1, visit}
      if (!('target' in reached)) {
        events.push(event(traceId, ++sequence, time, 'activation.candidate_filtered', policyVersion, [fromId], {
          reasonCode:reason, data:{...path, ...limits},
        }))
        continue
      }
      const {target, relation} = reached
      events.push(event(traceId, ++sequence, time, 'activation.relation_expanded', policyVersion, [fromId, memorySourceId(target.memoryId)], {
        reasonCode:reason, ...(reason === 'relation-discovery' && {candidateState:'discovered'}),
        data:{...path, relationId:memoryRelationId(from.item.memoryId, relation.relationId), relationKind:relation.kind,
          targetRevision:target.revision, evidenceIds:relation.sourceEvidence.filter(e => e.sourceKind !== 'unknown').map(e => e.evidenceId)},
      }))
      if (reason === 'relation-discovery') assess(target)
    }
    if (!eligible.length && !offered.length) events.push(event(traceId, ++sequence, time, 'activation.candidates_found', policyVersion, [], {
      reasonCode:'no-recall-match', data:{count:0},
    }))
  }
  eligible.sort((left, right) => compareCandidates(left, right, accessibilityPolicy))
  const activeById = new Map(eligible.map(candidate => [candidate.item.memoryId, candidate]))
  const blockedByConflict = new Set<string>()
  for (const candidate of eligible) {
    for (const relation of candidate.item.relations ?? []) {
      if (query !== undefined && relation.kind !== 'contradicts') continue
      const targetCandidate = activeById.get(relation.targetMemoryId)
      if (!targetCandidate) continue
      const target = targetCandidate.item
      const targetSourceId = targetCandidate.sourceId
      if (query === undefined) {
        events.push(event(traceId, ++sequence, time, 'activation.relation_expanded', policyVersion, [candidate.sourceId, targetSourceId], {
          data: { relationId: memoryRelationId(candidate.item.memoryId, relation.relationId), relationKind: relation.kind, targetMemoryId: String(target.memoryId) },
        }))
      }
      if (relation.kind !== 'contradicts') continue
      if (compareCandidates(candidate, targetCandidate, accessibilityPolicy) <= 0) continue
      blockedByConflict.add(String(candidate.item.memoryId))
      sequence += 1
      events.push(event(traceId, sequence, time, 'activation.candidate_filtered', policyVersion, [candidate.sourceId, targetSourceId], {
        candidateState: 'denied', reasonCode: `conflict-with:${String(target.memoryId)}`,
      }))
    }
  }
  const activated = eligible.filter(candidate => !blockedByConflict.has(String(candidate.item.memoryId)))
  for (const candidate of activated) {
    sequence += 1
    events.push(event(traceId, sequence, time, 'activation.candidate_assessed', policyVersion, [candidate.sourceId], {
      candidateState: 'activated', reasonCode: 'activation-policy-passed',
    }))
  }
  const selected: Candidate[] = []
  const selectedEpisodes: (EpisodeContextCandidate & { estimatedTokens: number })[] = []
  const omitted: { sourceId: CognitiveSourceId; reasonCode: string; estimatedTokens: number }[] = []
  let usedTokens = 0
  let budgetOrder = 0
  function admit(sourceId: CognitiveSourceId, estimatedTokens: number, pool: 'memory' | 'diary' | 'episode', estimateMethod: string) {
    const selectedBefore = selected.length + selectedEpisodes.length
    const usedBefore = usedTokens
    const reasonCode = request.maxCandidates !== undefined && selectedBefore >= request.maxCandidates
      ? 'candidate-limit' : usedBefore + estimatedTokens > request.budgetTokens ? 'budget-exceeded' : undefined
    if (reasonCode) omitted.push({ sourceId, estimatedTokens, reasonCode })
    else usedTokens += estimatedTokens
    events.push(event(traceId, ++sequence, time, reasonCode ? 'activation.candidate_filtered' : 'activation.budget_selected', policyVersion, [sourceId], {
      candidateState: reasonCode ? 'omitted' : 'selected', ...(reasonCode && { reasonCode }),
      data: { budgetOrder: ++budgetOrder, pool, estimateMethod, estimatedTokens, budgetTokens: request.budgetTokens, usedBefore,
        usedAfter: usedTokens, selectedBefore, ...(request.maxCandidates !== undefined && { maxCandidates: request.maxCandidates }) },
    }))
    return reasonCode === undefined
  }
  for (const candidate of activated) {
    if (admit(candidate.sourceId, candidate.estimatedTokens, 'memory', request.estimateTokens ? 'custom' : 'utf16-quarter')) selected.push(candidate)
  }
  for (const episode of episodes) {
    const estimatedTokens = Math.ceil(new TextEncoder().encode(episode.text).byteLength / 2) + 16
    events.push(event(traceId, ++sequence, time, 'activation.candidate_assessed', policyVersion, [episode.sourceId], {
      candidateState: 'activated', reasonCode: 'relevant-session-episode',
    }))
    if (admit(episode.sourceId, estimatedTokens, episode.diary ? 'diary' : 'episode', 'utf8-half-plus-16')) {
      selectedEpisodes.push({ ...episode, estimatedTokens })
    }
  }
  const selectedRefs = [...selected, ...selectedEpisodes].map(candidate => candidate.sourceId)
  sequence += 1
  events.push(event(traceId, sequence, time, 'activation.budget_selected', policyVersion, selectedRefs, {
    candidateState: 'selected',
    data: { estimatedTokens: usedTokens, budgetTokens: request.budgetTokens },
  }))
  const manifestId = ContextManifestId(`manifest:${request.requestId}`)
  sequence += 1
  const manifest = compileContextManifest({
    manifestId,
    traceId,
    sessionId: request.sessionId,
    sessionWatermark: request.sessionWatermark,
    policyVersion,
    compilerVersion,
    budgetTokens: request.budgetTokens,
    selected,
    episodes: selectedEpisodes,
    omitted,
  })
  events.push(event(traceId, sequence, time, 'activation.compiled', policyVersion, selectedRefs, {
    candidateState: 'compiled', data: { manifestId: String(manifestId), fragmentCount: manifest.fragments.length,
      fragmentIds: manifest.fragments.map(fragment => fragment.fragmentId), omissionCount: manifest.omissions?.length ?? 0 },
  }))
  sequence += 1
  events.push(event(traceId, sequence, time, 'activation.validated', policyVersion, selectedRefs, {
    data: { permission: 'passed', budget: 'passed', sessionWatermark: request.sessionWatermark },
  }))
  const trace: ActivationTrace = {
    traceId,
    schemaVersion: 1,
    requestId,
    sessionId: request.sessionId,
    agentScope: request.agentScope,
    turn: request.turn,
    step: request.step,
    attempt: request.attempt,
    requestKind,
    policyVersion,
    compilerVersion,
    sessionWatermark: request.sessionWatermark,
    status: 'prepared',
    coverage: { sourceSnapshot: 'complete', candidateDecisions: 'complete', finalContext: 'partial' },
    events,
    manifest,
  }
  activationTraceSchema.parse(trace)
  contextManifestSchema.parse(manifest)
  return { trace, manifest, selectedItems: selected.map(candidate => candidate.item), ...(selectedEpisodes.length ? { selectedEpisodes } : {}) }
}
