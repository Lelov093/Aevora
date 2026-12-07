/** Local source and receipt for the synthetic read-only activity. */
import { z } from 'zod'
import type { CompanionExplorationScope } from './companion-grants.ts'

/** Native Schedule receiver for this local reading activity. */
export const SYNTHETIC_EXPLORATION_RECEIVER = 'aevora.companion.synthetic-exploration'

/** Native receiver for one anonymous fixed-page read. */
export const PAGE_EXPLORATION_RECEIVER = 'aevora.companion.fixed-page'

/** Source identity used in both the approved activity and its observation. */
export const SYNTHETIC_EXPLORATION_SOURCE = 'fixture:aevora/companion-exploration'

/** A bounded observation from the one fixture source. */
export const syntheticExplorationObservation = z.object({
  source: z.literal(SYNTHETIC_EXPLORATION_SOURCE),
  excerpt: z.string().trim().min(1).max(512),
}).strict()

/** Durable allowance reservation and the best-known outcome of the read. */
export const explorationRead = z.object({
  reservedAt: z.int().nonnegative(),
  outcome: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('reserved') }),
    z.object({ kind: z.literal('undispatched') }),
    z.object({ kind: z.literal('failed'), at: z.int().nonnegative(), reason: z.enum(['timeout', 'cancelled', 'redirect', 'source-error', 'authorization-changed']).optional() }),
    z.object({ kind: z.literal('observed'), at: z.int().nonnegative(), observation: syntheticExplorationObservation.extend({ source: z.string().min(1) }) }),
  ]),
})

/** Receipt retained alongside the activity's approval in Storage Domain. */
export type ExplorationRead = z.infer<typeof explorationRead>

/** One synchronous read of the local fixture, with no browser or model invocation. */
export type SyntheticExplorationReader = (scope: CompanionExplorationScope) => z.infer<typeof syntheticExplorationObservation>

/**
 * Read one observation from the local fixture.
 * @param scope - Approved companion, chat and topic.
 * @returns The bounded observation and its source identity.
 */
export const readSyntheticExploration: SyntheticExplorationReader = scope => ({
  source: SYNTHETIC_EXPLORATION_SOURCE,
  excerpt: `合成资料的探索主题为「${scope.topic.slice(0, 128)}」。`,
})
