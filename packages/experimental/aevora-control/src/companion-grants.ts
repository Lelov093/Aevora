/** Profile-owned grants for one local companion draft or scheduled read. */
import { createHash, randomUUID } from 'node:crypto'
import { FiberState, Service, type Context, type Fiber } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-app-boot'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import type { CompanionPartnerId } from '@deepseek-ai/dsh-experimental-aevora-identity'
import type {} from '@deepseek-ai/dsh-experimental-aevora-web-observation'
import type { HostScheduleDeferral, HostScheduleWake, HostScheduleWakeState } from '@deepseek-ai/dsh-schedule'
import { appendPluginRecord, SessionId, type SessionSeq } from '@deepseek-ai/dsh-session'
import { defineDomain, domainTable, type KvTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import {
  startDraftResource, syntheticExecutionSchema, syntheticStopSchema,
  type DraftExecution, type DraftOperationId, type DraftResourceReceipt, type LiveDraftResource, type SyntheticDraftPlan,
} from './companion-draft-execution.ts'
import {
  PAGE_EXPLORATION_RECEIVER, SYNTHETIC_EXPLORATION_RECEIVER, SYNTHETIC_EXPLORATION_SOURCE, syntheticExplorationObservation,
  explorationRead, type ExplorationRead, type SyntheticExplorationReader,
} from './companion-exploration.ts'
import { COMPANION_MESSAGE_RECORD, companionMessageSchema, type CompanionMessage } from './companion-message.ts'
import { offerToDesktop } from './companion-message-delivery.ts'

export type { CompanionPartnerId } from '@deepseek-ai/dsh-experimental-aevora-identity'

/** Identifier of a grant in the current Profile. */
export type CompanionDraftGrantId = Branded<'AevoraCompanionDraftGrantId'>

/** Identifier of an exploration grant in the current Profile. */
export type CompanionExplorationGrantId = Branded<'AevoraCompanionExplorationGrantId'>

type GrantId = CompanionDraftGrantId | CompanionExplorationGrantId
type ActivityId = Branded<'AevoraCompanionActivityId'>

const scopeIdentity = z.object({
  partnerId: z.string().min(1).transform(id => brandString<CompanionPartnerId>(id)),
  sessionId: z.string().min(1).transform(SessionId),
  topic: z.string().min(1),
})
const scopeSchema = scopeIdentity.extend({ action: z.literal('draft-bubble') }).readonly()
const explorationScopeSchema = z.discriminatedUnion('action', [
  scopeIdentity.extend({ action: z.literal('synthetic-read') }),
  scopeIdentity.extend({ action: z.literal('read-fixed-page'), url: z.url({ protocol: /^https?$/ }) }),
]).readonly()

const instantSchema = z.iso.datetime({ precision: 3 }).refine(value => !value.startsWith('0000-'))
const quietWindowSchema = z.object({
  startsAt: instantSchema,
  endsAt: instantSchema,
}).strict().refine(window => window.startsAt < window.endsAt, 'Quiet window end must be after its start')

type QuietWindow = Readonly<z.infer<typeof quietWindowSchema>>

const stateSchema = z.enum(['active', 'paused', 'revoked'])
const commonGrantSchema = z.object({
  scope: z.union([scopeSchema, explorationScopeSchema]),
  startsAt: z.int().nonnegative(),
  expiresAt: z.int().nonnegative(),
  state: stateSchema,
  revision: z.int().positive(),
  admitted: z.boolean(),
  wake: z.object({
    activityId: z.uuid().transform(id => brandString<ActivityId>(id)),
    scheduleId: z.string().min(1).transform(id => brandString<HostScheduleWake['scheduleId']>(id)),
    grantRevision: z.int().positive(),
    nextAllowedAt: instantSchema,
    occurrenceAt: instantSchema.optional(),
    quietWindow: quietWindowSchema.optional(),
    executionBudget: z.union([z.literal(0), z.literal(1)]).optional(),
  }).refine(wake => wake.occurrenceAt === undefined || wake.occurrenceAt < wake.nextAllowedAt, {
    message: 'The next allowed time must follow the deferred occurrence',
  }).optional(),
})
type CommonGrant = Readonly<z.infer<typeof commonGrantSchema>>
const validWindow = (grant: CommonGrant) => grant.startsAt < grant.expiresAt
const grantSchema = commonGrantSchema.extend({
  scope: scopeSchema,
  execution: syntheticExecutionSchema.optional(),
  stop: syntheticStopSchema.optional(),
}).refine(validWindow, 'Grant expiry must be after its start')
const explorationGrantSchema = commonGrantSchema.extend({
  scope: explorationScopeSchema,
  read: explorationRead.optional(),
}).refine(validWindow, 'Grant expiry must be after its start')
  .refine(grant => grant.read?.outcome.kind !== 'observed'
    || grant.read.outcome.observation.source === explorationSource(grant.scope), 'Observation must match the approved source')
  .refine(grant => grant.wake === undefined || grant.wake.executionBudget !== undefined, 'Exploration wakes require a read budget')
  .refine(grant => grant.admitted
    ? grant.read !== undefined && grant.wake?.executionBudget === 1
    : grant.read === undefined, 'A reserved exploration must have a read receipt within its budget')

/** Exact companion, chat, topic and action verified by the calling Host. */
export type CompanionDraftScope = z.infer<typeof scopeSchema>

/** Companion, chat, topic and source permission for a single scheduled read. */
export type CompanionExplorationScope = z.infer<typeof explorationScopeSchema>

function explorationSource(scope: CompanionExplorationScope): string {
  return scope.action === 'read-fixed-page' ? scope.url : SYNTHETIC_EXPLORATION_SOURCE
}

type GrantRef<Id extends GrantId> = { readonly id: Id; readonly revision: number }

/** Revision used to compare user edits and queued generation requests. */
export type CompanionDraftGrantRef = GrantRef<CompanionDraftGrantId>

/** Revision used to schedule or revoke an approved read. */
export type CompanionExplorationGrantRef = GrantRef<CompanionExplorationGrantId>

/** One-use credential for this Host instance after the allowance commits. */
export interface CompanionDraftTicket extends CompanionDraftGrantRef {
  readonly kind: 'companion-draft-ticket'
  readonly workSessionId?: SessionId
}

/** Candidate returned to the caller for review. */
export interface PendingCompanionDraft extends CompanionDraftScope {
  readonly state: 'pending'
  readonly text: string
}

/** Durable emergency stop report for one activity and its exact resources. */
export interface SyntheticDraftStopReceipt {
  readonly grantId: CompanionDraftGrantId
  readonly activityId: ActivityId
  readonly sessionId: SessionId
  readonly scheduleId: HostScheduleWake['scheduleId']
  readonly generation: number
  readonly pausedAt: number
  readonly scheduleCleanup: DraftResourceReceipt['cleanup']
  readonly dispatch: { readonly kind: 'undispatched' | 'unknown' } | { readonly kind: 'prepared'; readonly execution: DraftExecution }
  readonly remaining: readonly (
    { readonly kind: 'schedule'; readonly id: HostScheduleWake['scheduleId'] }
    | { readonly kind: 'work'; readonly id: DraftOperationId }
    | { readonly kind: 'delegation'; readonly id: SessionId }
  )[]
}

/** Evidence and charged allowance for one scheduled read. */
export interface SyntheticExplorationReceipt {
  readonly scope: CompanionExplorationScope
  readonly grantId: CompanionExplorationGrantId
  readonly revision: number
  readonly state: GrantState
  readonly wake: ActivityWake
  readonly source: string
  readonly budget: { readonly limit: 0 | 1; readonly used: 0 | 1 }
  readonly read?: ExplorationRead
}

/** Outcome of offering a committed message to the local shell. */
export interface CompanionMessageReceipt {
  readonly message: CompanionMessage
  readonly seq: SessionSeq
  readonly presentation: 'queued' | 'unavailable' | 'unknown'
}

/** A committed local message whose durability could not be confirmed. */
export class CompanionMessagePersistenceError extends Error {
  /** @param messageId - Lookup identity in the original companion Session. */
  constructor(readonly messageId: string) {
    super('The companion message may have been stored. Check its original Session before another send.')
    this.name = 'CompanionMessagePersistenceError'
  }
}

type StoredGrant = Readonly<z.infer<typeof grantSchema>>
type StoredExploration = Readonly<z.infer<typeof explorationGrantSchema>>
type DraftWakeBinding = NonNullable<CommonGrant['wake']>
type ActivityWake = HostScheduleWake & { readonly activityId: ActivityId }
type GrantState = z.infer<typeof stateSchema>
type GrantTable = KvTable<CompanionDraftGrantId, StoredGrant>
type ExplorationTable = KvTable<CompanionExplorationGrantId, StoredExploration>
type OwnedDraftRun = {
  readonly controller: AbortController
  readonly operationId: DraftOperationId
  work?: LiveDraftResource
  delegation?: LiveDraftResource
  cleaning?: Promise<void>
}
type DenialReason = 'unavailable' | 'not-found' | 'stale-revision' | 'stale-ticket'
  | 'not-started' | 'expired' | 'paused' | 'revoked' | 'scope-mismatch' | 'quota-used' | 'change-pending'
  | 'work-turn-active' | 'already-scheduled' | 'wake-mismatch' | 'quiet-window' | 'quiet-window-outlasts-grant'
  | 'budget-exhausted' | 'companion-turn-active' | 'resting' | 'wake-ended' | 'stopped'

const wakeDenials = {
  armed: undefined, suspended: 'resting', ended: 'wake-ended', missing: 'wake-mismatch', unavailable: 'unavailable',
} as const satisfies Record<HostScheduleWakeState, DenialReason | undefined>

type Denial = { kind: 'denied'; reason: DenialReason }
type GrantResult<T> = { kind: 'ok'; value: T } | Denial

class RefusedUpdate extends Error {
  constructor(readonly reason: DenialReason) {
    super(reason)
  }
}

function denied(reason: DenialReason): Denial {
  return { kind: 'denied', reason }
}

function occurrenceAtOf(wake: DraftWakeBinding): string {
  return wake.occurrenceAt ?? wake.nextAllowedAt
}

function hostWakeOf(id: GrantId, sessionId: SessionId, binding: DraftWakeBinding): HostScheduleWake {
  return { scheduleId: binding.scheduleId, sessionId, scheduledAt: occurrenceAtOf(binding), reference: id }
}

function receiverOf(scope: CommonGrant['scope']): string {
  if (scope.action === 'read-fixed-page') return PAGE_EXPLORATION_RECEIVER
  return scope.action === 'draft-bubble' ? SYNTHETIC_DRAFT_RECEIVER : SYNTHETIC_EXPLORATION_RECEIVER
}

function budgetDenial(grant: CommonGrant): DenialReason | undefined {
  if (grant.admitted) return 'quota-used'
  if (grant.wake?.executionBudget === 0) return 'budget-exhausted'
}

function draftHoldUntil(wake: DraftWakeBinding | undefined, now: number): string | undefined {
  if (wake === undefined) return
  if (now < Date.parse(wake.nextAllowedAt)) return wake.nextAllowedAt
  const quiet = wake.quietWindow
  if (quiet !== undefined && now >= Date.parse(quiet.startsAt) && now < Date.parse(quiet.endsAt)) return quiet.endsAt
}

function grantDenial(grant: CommonGrant, revision: number, scope: CommonGrant['scope'], now: number): DenialReason | undefined {
  if (grant.state !== 'active') return grant.state
  if (now < grant.startsAt || (grant.wake && now < Date.parse(occurrenceAtOf(grant.wake)))) return 'not-started'
  if (now >= grant.expiresAt) return 'expired'
  if (grant.revision !== revision) return 'stale-revision'
  const approved = grant.scope
  if (scope.partnerId !== approved.partnerId || scope.sessionId !== approved.sessionId || scope.topic !== approved.topic
    || scope.action !== approved.action || (scope.action === 'read-fixed-page' && approved.action === 'read-fixed-page' && scope.url !== approved.url)) {
    return 'scope-mismatch'
  }
}

function stopReceiptOf(id: CompanionDraftGrantId, grant: StoredGrant): SyntheticDraftStopReceipt | undefined {
  const { stop, wake, execution } = grant
  if (!stop || !wake) return
  const remaining: SyntheticDraftStopReceipt['remaining'][number][] = []
  if (stop.scheduleCleanup !== 'cleared') remaining.push({ kind: 'schedule', id: wake.scheduleId })
  if (execution?.work && execution.work.cleanup !== 'cleared') {
    remaining.push({ kind: 'work', id: execution.operationId })
  }
  if (execution?.delegation && execution.delegation.cleanup !== 'cleared') {
    remaining.push({ kind: 'delegation', id: execution.delegation.childId })
  }
  return {
    ...stop, grantId: id, activityId: wake.activityId, sessionId: grant.scope.sessionId, scheduleId: wake.scheduleId,
    dispatch: execution ? { kind: 'prepared', execution: structuredClone(execution) }
      : { kind: grant.admitted ? 'unknown' : 'undispatched' },
    remaining,
  }
}

function explorationReceiptOf(id: CompanionExplorationGrantId, grant: StoredExploration): SyntheticExplorationReceipt | undefined {
  const { scope, wake, read } = grant
  if (wake === undefined || wake.executionBudget === undefined) return
  return {
    scope, grantId: id, revision: grant.revision, state: grant.state,
    wake: { ...hostWakeOf(id, scope.sessionId, wake), activityId: wake.activityId },
    source: explorationSource(scope),
    budget: { limit: wake.executionBudget, used: grant.admitted ? 1 : 0 },
    ...read === undefined ? {} : { read: structuredClone(read) },
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Local companion draft grants for the loaded Aevora Profile. */
    aevoraCompanionGrants: CompanionDraftGrants
  }
}

/** Host receiver for the one-shot synthetic activity. */
export const SYNTHETIC_DRAFT_RECEIVER = 'aevora.companion.synthetic-draft'

/**
 * Prepare the local synthetic sample without sending or storing a companion message.
 * @param scope - Rechecked partner and topic.
 * @returns The unsent sample text.
 */
export function prepareSyntheticDraft(scope: CompanionDraftScope): string | SyntheticDraftPlan {
  return `合成待发草稿：${scope.topic}`
}

/** Stores user-approved grants and verifies each local companion activity before execution. */
export class CompanionDraftGrants extends Service {
  static inject = ['profileContext', 'storageDomain']

  private readonly owner: Fiber
  private readonly tickets = new WeakSet<CompanionDraftTicket>()
  private readonly changing = new Set<GrantId>()
  private readonly runs = new Map<CompanionDraftGrantId, OwnedDraftRun>()
  private table?: GrantTable
  private explorations?: ExplorationTable
  private readonly pageReads = new Map<CompanionExplorationGrantId, { controller: AbortController; done: Promise<void> }>()

  /**
   * @param ctx - Aevora plugin context owning the grant store.
   * @param presentation - Live Profile preferences for opening a pet bubble.
   */
  constructor(ctx: Context, private readonly presentation: { showBubble(): boolean }) {
    super(ctx, 'aevoraCompanionGrants')
    this.owner = ctx.fiber
  }

  protected async *[Service.init]() {
    const profileKey = createHash('sha256').update(this.ctx.profileContext.dir).digest('hex')
    const domain = await this.ctx.storageDomain.open(defineDomain({
      name: `aevora_companion_drafts_${profileKey}`,
      version: 1,
      tables: { grants: domainTable<CompanionDraftGrantId, StoredGrant>(grantSchema) },
    }))
    const table = domain.table('grants')
    yield async () => {
      delete this.table
      const outcomes = await Promise.allSettled([...this.runs].map(([id, run]) => this.clearOwnedRun(table, id, run)))
      for (const outcome of outcomes) {
        if (outcome.status === 'rejected') this.ctx.logger.warn('Synthetic draft teardown could not save its receipt', outcome.reason)
      }
      await domain.close()
    }
    this.table = table
    const explorationDomain = await this.ctx.storageDomain.open(defineDomain({
      name: `aevora_companion_explorations_${profileKey}`,
      version: 1,
      tables: { grants: domainTable<CompanionExplorationGrantId, StoredExploration>(explorationGrantSchema) },
    }))
    yield async () => {
      for (const run of this.pageReads.values()) run.controller.abort()
      await Promise.all([...this.pageReads.values()].map(run => run.done))
      delete this.explorations
      await explorationDomain.close()
    }
    this.explorations = explorationDomain.table('grants')
  }

  private get activeTable(): GrantTable | undefined {
    if (this.owner.state === FiberState.ACTIVE) return this.table
  }

  private get activeExplorations(): ExplorationTable | undefined {
    if (this.owner.state === FiberState.ACTIVE) return this.explorations
  }

  private ownsGrantTable(table: object): boolean {
    return this.activeTable === table || this.activeExplorations === table
  }

  /**
   * Save one grant after explicit user approval. Intended for trusted Host callers.
   * @param scope - Approved companion, chat, topic and action.
   * @param window - Inclusive start and exclusive expiry as epoch milliseconds.
   * @returns The saved grant revision. Validation and storage failures reject.
   */
  async create(
    scope: CompanionDraftScope,
    { startsAt, expiresAt }: { readonly startsAt: number; readonly expiresAt: number },
  ): Promise<GrantResult<CompanionDraftGrantRef>> {
    return this.createGrant(this.activeTable, grantSchema, scope, { startsAt, expiresAt })
  }

  /**
   * Record explicit approval for one fixture or configured fixed-page read in the companion's chat.
   * @param scope - Approved companion, chat, topic and read action.
   * @param window - Inclusive start and exclusive expiry as epoch milliseconds.
   * @returns The saved revision. Validation and storage failures reject.
   */
  async createExploration(
    scope: CompanionExplorationScope, window: { readonly startsAt: number; readonly expiresAt: number },
  ): Promise<GrantResult<CompanionExplorationGrantRef>> {
    if (scope.action === 'read-fixed-page') {
      const reader = this.ctx.get('aevoraFixedPage')
      if (!reader) return denied('unavailable')
      if (reader.url !== scope.url) return denied('scope-mismatch')
    }
    return this.createGrant(this.activeExplorations, explorationGrantSchema, scope, window)
  }

  private async createGrant<Id extends GrantId, Row extends CommonGrant>(
    table: KvTable<Id, Row> | undefined, schema: z.ZodType<Row>, scope: Row['scope'],
    { startsAt, expiresAt }: { readonly startsAt: number; readonly expiresAt: number },
  ): Promise<GrantResult<GrantRef<Id>>> {
    if (table === undefined) return denied('unavailable')
    const grant = schema.parse({ scope, startsAt, expiresAt, state: 'active', revision: 1, admitted: false })
    const id = brandString<Id>(randomUUID())
    await table.put(id, grant)
    return { kind: 'ok', value: { id, revision: grant.revision } }
  }

  /**
   * Bind one synthetic activity to this Profile's existing draft grant before arming its native task.
   * @param ref - Grant revision approved for the sample.
   * @param at - Absolute time for the single opportunity.
   * @param quietWindow - Optional inclusive start and exclusive end, as canonical UTC instants. Invalid intervals reject.
   * @param executionBudget - Available local draft attempts. Omission retains the grant's existing single allowance.
   * @returns Bound activity and task identities or a refusal. Revoke after a storage failure before replacing the grant.
   */
  async scheduleSynthetic(ref: CompanionDraftGrantRef, at: string, quietWindow?: QuietWindow, executionBudget?: 0 | 1):
  Promise<GrantResult<ActivityWake>> {
    return this.scheduleBound(this.activeTable, ref, at, '合成待发草稿', executionBudget, quietWindow)
  }

  /**
   * Bind the approved read to a native Schedule task and a usage limit.
   * @param ref - Approved exploration grant revision.
   * @param at - Absolute time of the single opportunity.
   * @param budget - Maximum reads for this activity.
   * @returns Bound activity and task identities or a refusal. Storage failures reject.
   */
  async scheduleExploration(ref: CompanionExplorationGrantRef, at: string, budget: 0 | 1): Promise<GrantResult<ActivityWake>> {
    const table = this.activeExplorations
    const title = table?.get(ref.id)?.scope.action === 'read-fixed-page' ? '单页只读探索' : '合成只读探索'
    return this.scheduleBound(table, ref, at, title, budget)
  }

  private async scheduleBound<Id extends GrantId, Row extends CommonGrant>(
    table: KvTable<Id, Row> | undefined, ref: GrantRef<Id>, at: string, title: string, executionBudget: 0 | 1 | undefined,
    quietWindow?: QuietWindow,
  ): Promise<GrantResult<ActivityWake>> {
    const schedule = this.ctx.get('schedule')
    if (!schedule || !table) return denied('unavailable')
    const grant = table.get(ref.id)
    if (!grant) return denied('not-found')
    const sessionId = grant.scope.sessionId
    const activityId = brandString<ActivityId>(randomUUID())
    const quiet = quietWindow === undefined ? undefined : quietWindowSchema.parse(quietWindow)
    try {
      const record = await schedule.createHostWake(sessionId, {
        receiver: receiverOf(grant.scope), reference: ref.id, title, at,
      }, async (wake) => {
        await table.update(ref.id, (current) => {
          if (!this.ownsGrantTable(table)) throw new RefusedUpdate('unavailable')
          if (this.changing.has(ref.id)) throw new RefusedUpdate('change-pending')
          if (current.state !== 'active') throw new RefusedUpdate(current.state)
          if (current.revision !== ref.revision) throw new RefusedUpdate('stale-revision')
          if (current.admitted) throw new RefusedUpdate('quota-used')
          if (current.wake) throw new RefusedUpdate('already-scheduled')
          return { ...current, wake: {
            activityId, scheduleId: wake.scheduleId,
            grantRevision: ref.revision, nextAllowedAt: wake.scheduledAt,
            ...quiet === undefined ? {} : { quietWindow: quiet },
            ...executionBudget === undefined ? {} : { executionBudget },
          } }
        })
      })
      return { kind: 'ok', value: { activityId, scheduleId: record.id, sessionId, scheduledAt: record.scheduledAt, reference: ref.id } }
    } catch (error) {
      if (error instanceof RefusedUpdate) return denied(error.reason)
      throw error
    }
  }

  /**
   * Defer within the approved quiet window before reserving the single allowance. Repeated wakes share that allowance.
   * @param wake - Identity supplied by native Schedule.
   * @param prepare - Synchronous local preparation, optionally describing exact resources for the Host to start.
   * @returns Pending draft after recording its launch, persisted deferral, or refusal. Storage and restoration failures reject.
   */
  async consumeScheduled(wake: HostScheduleWake, prepare: (scope: CompanionDraftScope) => string | SyntheticDraftPlan):
  Promise<GrantResult<PendingCompanionDraft> | HostScheduleDeferral> {
    const table = this.activeTable
    if (!table) return denied('unavailable')
    const id = brandString<CompanionDraftGrantId>(wake.reference)
    const eligible = this.checkWake(table, id, wake)
    if (eligible.kind === 'denied') return eligible
    const grant = eligible.value
    const binding = grant.wake
    const revision = binding.grantRevision
    const nextAllowedAt = draftHoldUntil(binding, Date.now())
    if (nextAllowedAt !== undefined) {
      if (nextAllowedAt === binding.nextAllowedAt) return { kind: 'deferred', nextAllowedAt }
      return this.deferScheduled(table, id, binding, nextAllowedAt)
    }
    const blocked = await this.prepareScheduledChat(wake.sessionId)
    if (blocked !== undefined) return blocked
    const ticket = await this.reserve({ id, revision }, grant.scope, undefined, wake.scheduleId)
    if (ticket.kind === 'ok') return this.dispatchScheduled(table, ticket.value, grant.scope, prepare)
    if (ticket.reason === 'quiet-window' && binding.quietWindow !== undefined) {
      return this.deferScheduled(table, id, binding, binding.quietWindow.endsAt)
    }
    return ticket
  }

  /**
   * Charge one authorized fixture read before accessing its source. A replay never spends the same allowance again.
   * @param wake - Identity supplied by native Schedule.
   * @param read - Synchronous fixture reader. A thrown or invalid result is saved as a failed read.
   * @returns A durable observation, failed read receipt or refusal. Storage failures reject.
   */
  async consumeExploration(wake: HostScheduleWake, read: SyntheticExplorationReader): Promise<GrantResult<SyntheticExplorationReceipt>> {
    const prepared = await this.reserveExploration(wake, 'synthetic-read')
    if (prepared.kind === 'denied') return prepared
    const { table, id, ref, scope, reservation } = prepared.value
    const approval = this.checkDispatch(table, ref, scope, undefined)
    if (approval.kind === 'denied') {
      if (this.ownsGrantTable(table)) await this.settleExploration(table, id, reservation, { kind: 'undispatched' })
      return approval
    }
    let outcome: ExplorationRead['outcome']
    try {
      const observation = syntheticExplorationObservation.parse(read(scope))
      outcome = { kind: 'observed', at: Date.now(), observation }
    } catch (error) {
      this.ctx.logger.warn(`Synthetic exploration ${id} could not read its source`, error)
      outcome = { kind: 'failed', at: Date.now() }
    }
    const saved = await this.settleExploration(table, id, reservation, outcome)
    const receipt = explorationReceiptOf(id, saved)
    if (!receipt) throw new Error(`Exploration ${id} has no bound wake for its receipt`)
    return { kind: 'ok', value: receipt }
  }

  private async reserveExploration(wake: HostScheduleWake, action: CompanionExplorationScope['action'], url?: string) {
    const table = this.activeExplorations
    if (table === undefined) return denied('unavailable')
    const id = brandString<CompanionExplorationGrantId>(wake.reference)
    const eligible = this.checkWake(table, id, wake)
    if (eligible.kind === 'denied') return eligible
    const { scope, wake: binding } = eligible.value
    if (scope.action !== action || (scope.action === 'read-fixed-page' && scope.url !== url)) return denied('scope-mismatch')
    const blocked = await this.prepareScheduledChat(wake.sessionId)
    if (blocked !== undefined) return blocked
    const ref = { id, revision: binding.grantRevision }
    const target = { workSessionId: undefined, scheduleId: wake.scheduleId }
    const reserved = await this.reserveAllowance(table, ref, scope, target, (grant, now): StoredExploration => ({
      ...grant, read: { reservedAt: now, outcome: { kind: 'reserved' } },
    }))
    if (reserved.kind === 'denied') return reserved
    const reservation = reserved.value.read
    if (!reservation) throw new Error(`Exploration ${id} has no durable reservation`)
    return { kind: 'ok' as const, value: { table, id, ref, scope, reservation } }
  }

  /**
   * Reserve a single GET and start the owned read. Schedule may deliver other tasks while the body is pending.
   * @param wake - Native task and original opportunity.
   * @returns A refusal or confirmation of dispatch. Read the activity receipt for the eventual outcome.
   */
  async startPageExploration(wake: HostScheduleWake): Promise<GrantResult<void>> {
    const reader = this.ctx.get('aevoraFixedPage')
    if (!reader) return denied('unavailable')
    if (reader.directGrantId !== undefined && reader.directGrantId !== wake.reference) return denied('scope-mismatch')
    const prepared = await this.reserveExploration(wake, 'read-fixed-page', reader.url)
    if (prepared.kind === 'denied') return prepared
    const { table, id, ref, scope, reservation } = prepared.value
    const approval = this.checkDispatch(table, ref, scope, undefined)
    if (approval.kind === 'denied' || this.ctx.get('aevoraFixedPage')?.url !== reader.url) {
      if (this.ownsGrantTable(table)) await this.settleExploration(table, id, reservation, { kind: 'undispatched' })
      return approval.kind === 'denied' ? approval : denied('unavailable')
    }

    const controller = new AbortController()
    const finish = async () => {
      let outcome: ExplorationRead['outcome']
      try {
        const observation = await reader.read(controller.signal, id)
        if (observation.source !== reader.url) throw new Error('Fixed document source mismatch')
        outcome = { kind: 'observed', at: Date.now(), observation }
      } catch (error) {
        const code = error instanceof Error && 'code' in error ? error.code : undefined
        const reason = controller.signal.aborted || code === 'WEB_ABORTED' ? 'cancelled'
          : code === 'WEB_FETCH_TIMEOUT' ? 'timeout' : code === 'WEB_REDIRECT_BLOCKED' ? 'redirect' : 'source-error'
        outcome = { kind: 'failed', at: Date.now(), reason }
      }
      await this.settleExploration(table, id, reservation, outcome, grant =>
        !controller.signal.aborted && this.ownsGrantTable(table) && !this.changing.has(id)
        && !grantDenial(grant, ref.revision, scope, Date.now()) && !this.liveTargetDenial(scope, undefined))
    }
    const done = finish().catch((error: unknown) => {
      this.ctx.logger.warn(`Fixed page read ${id} could not save its outcome; check its reservation`, error)
    }).finally(() => { this.pageReads.delete(id) })
    this.pageReads.set(id, { controller, done })
    return { kind: 'ok', value: undefined }
  }

  /**
   * Recover evidence for one exploration from the active Profile, including after reopening.
   * @param id - Original exploration grant identity.
   * @returns The bound activity and the best-known read outcome, when present.
   */
  readExploration(id: CompanionExplorationGrantId): SyntheticExplorationReceipt | undefined {
    const grant = this.activeExplorations?.get(id)
    if (grant !== undefined) return explorationReceiptOf(id, grant)
  }

  private async settleExploration(
    table: ExplorationTable, id: CompanionExplorationGrantId, reservation: ExplorationRead,
    outcome: ExplorationRead['outcome'], mayObserve?: (grant: StoredExploration) => boolean,
  ): Promise<StoredExploration> {
    return table.update(id, (grant) => {
      if (grant.read?.outcome.kind !== 'reserved' || grant.read.reservedAt !== reservation.reservedAt) {
        throw new Error(`Exploration ${id} has no pending read to settle`)
      }
      const result = outcome.kind === 'observed' && mayObserve && !mayObserve(grant)
        ? { kind: 'failed' as const, at: Date.now(), reason: 'authorization-changed' as const } : outcome
      return { ...grant, read: { reservedAt: reservation.reservedAt, outcome: result } }
    })
  }

  private checkWake<Id extends GrantId, Row extends CommonGrant>(
    table: KvTable<Id, Row>, id: Id, wake: HostScheduleWake,
  ): GrantResult<Row & { readonly wake: DraftWakeBinding }> {
    const grant = table.get(id)
    const binding = grant?.wake
    if (!grant || !binding || binding.scheduleId !== wake.scheduleId || grant.scope.sessionId !== wake.sessionId
      || occurrenceAtOf(binding) !== wake.scheduledAt) return denied('wake-mismatch')
    if (this.changing.has(id)) return denied('change-pending')
    const reason = grantDenial(grant, binding.grantRevision, grant.scope, Date.now()) ?? budgetDenial(grant)
      ?? this.hostWakeDenial(wake, receiverOf(grant.scope))
    return reason === undefined ? { kind: 'ok', value: { ...grant, wake: binding } } : denied(reason)
  }

  private async prepareScheduledChat(sessionId: SessionId): Promise<Denial | undefined> {
    const busy = this.companionTurnDenial(sessionId)
    if (busy !== undefined) return denied(busy)
    if (!this.ctx.get('sessions')?.get(sessionId)) {
      const controller = this.ctx.get('sessionController')
      if (!controller) return denied('unavailable')
      const resolved = await controller.resolveAgent(sessionId)
      if ('error' in resolved) throw resolved.error
    }
  }

  private async dispatchScheduled(
    table: GrantTable, ticket: CompanionDraftTicket, scope: CompanionDraftScope,
    prepare: (scope: CompanionDraftScope) => string | SyntheticDraftPlan,
  ): Promise<GrantResult<PendingCompanionDraft>> {
    let plan: SyntheticDraftPlan | undefined
    const prepared = this.dispatch(ticket, scope, (approved) => {
      const draft = prepare(approved)
      if (typeof draft === 'string') return draft
      plan = draft
      return draft.text
    })
    if (prepared.kind === 'denied') return prepared
    const { id } = ticket
    const operationId = brandString<DraftOperationId>(randomUUID())
    const pending: DraftResourceReceipt = { cleanup: 'pending', result: { kind: 'unknown' } }
    const execution: DraftExecution = {
      operationId, preparedAt: Date.now(),
      ...plan?.work ? { work: pending } : {},
      ...plan?.delegation ? { delegation: { ...pending, childId: plan.delegation.childId } } : {},
    }
    const check = () => this.checkDispatch(table, ticket, scope, ticket.workSessionId)
    const saved = await this.update(table, id, (grant) => {
      const decision = check()
      if (decision.kind === 'denied') throw new RefusedUpdate(decision.reason)
      return { ...grant, execution }
    })
    if (saved.kind === 'denied') return saved
    if (!plan?.work && !plan?.delegation) return prepared
    if (this.table !== table) return denied('unavailable')

    const run: OwnedDraftRun = { controller: new AbortController(), operationId }
    this.runs.set(id, run)
    const decision = check()
    const track = (kind: 'work' | 'delegation', start: Parameters<typeof startDraftResource>[0]) => startDraftResource(
      start, run.controller.signal, () => check().kind === 'ok',
      async (result) => {
        if (this.table !== table) return
        await this.updateExecution(table, id, operationId, (current) => {
          const resource = current[kind]
          return resource === undefined ? current : { ...current, [kind]: { ...resource, result } }
        })
      },
      (phase, error) => { this.ctx.logger.warn(`Synthetic draft ${operationId} ${kind} ${phase} failed`, error) },
    )
    if (plan.work) run.work = track('work', plan.work)
    const delegation = plan.delegation
    if (delegation) {
      run.delegation = track('delegation', async (signal) => {
        const child = await delegation.start(signal)
        if (child.childId !== delegation.childId) {
          void child.result.catch((error: unknown) => {
            this.ctx.logger.warn(`Unexpected synthetic delegation ${child.childId} result failed`, error)
          })
          throw new Error(`Synthetic delegation returned child ${child.childId} instead of ${delegation.childId}`)
        }
        return child
      })
    }
    if (decision.kind === 'denied') {
      await this.clearOwnedRun(table, id, run)
      return decision
    }
    return prepared
  }

  private async deferScheduled(
    table: GrantTable, id: CompanionDraftGrantId, binding: DraftWakeBinding, nextAllowedAt: string,
  ): Promise<HostScheduleDeferral | Denial> {
    const result = await this.update(table, id, (grant) => {
      if (this.activeTable !== table) throw new RefusedUpdate('unavailable')
      if (this.changing.has(id)) throw new RefusedUpdate('change-pending')
      const wake = grant.wake
      if (wake?.scheduleId !== binding.scheduleId) throw new RefusedUpdate('wake-mismatch')
      const reason = grantDenial(grant, binding.grantRevision, grant.scope, Date.now()) ?? budgetDenial(grant)
        ?? this.hostWakeDenial(hostWakeOf(id, grant.scope.sessionId, wake), receiverOf(grant.scope))
      if (reason !== undefined) throw new RefusedUpdate(reason)
      if (Date.parse(nextAllowedAt) >= grant.expiresAt) throw new RefusedUpdate('quiet-window-outlasts-grant')
      return { ...grant, wake: { ...wake, occurrenceAt: occurrenceAtOf(wake), nextAllowedAt } }
    })
    return result.kind === 'denied' ? result : { kind: 'deferred', nextAllowedAt }
  }

  /**
   * Release or rearm the activity's timer using the original occurrence. Resuming grants no new budget and keeps the expiry.
   * @param ref - Original grant and revision authorizing the scheduled activity.
   * @param resting - True to disarm the pending occurrence. False to consider it again at its stored target.
   * @returns The retained grant reference or refusal. Storage failures reject.
   */
  async setSyntheticResting(ref: CompanionDraftGrantRef, resting: boolean): Promise<GrantResult<CompanionDraftGrantRef>> {
    const table = this.activeTable
    const schedule = this.ctx.get('schedule')
    if (!table || !schedule) return denied('unavailable')
    const grant = table.get(ref.id)
    if (!grant?.wake) return denied('wake-mismatch')
    const wake = hostWakeOf(ref.id, grant.scope.sessionId, grant.wake)
    try {
      const state = await schedule.setHostWakeSuspended(wake, SYNTHETIC_DRAFT_RECEIVER, resting, () => {
        if (this.activeTable !== table) throw new RefusedUpdate('unavailable')
        if (this.changing.has(ref.id)) throw new RefusedUpdate('change-pending')
        const current = table.get(ref.id)
        if (current === undefined) throw new RefusedUpdate('not-found')
        if (current.state !== 'active') throw new RefusedUpdate(current.state)
        if (current.revision !== ref.revision || current.wake?.grantRevision !== ref.revision) {
          throw new RefusedUpdate('stale-revision')
        }
        if (!resting) {
          if (Date.now() >= current.expiresAt) throw new RefusedUpdate('expired')
          const reason = budgetDenial(current)
          if (reason !== undefined) throw new RefusedUpdate(reason)
        }
      })
      if (state === 'armed' || state === 'suspended') return { kind: 'ok', value: ref }
      return denied(wakeDenials[state])
    } catch (error) {
      if (error instanceof RefusedUpdate) return denied(error.reason)
      throw error
    }
  }

  /**
   * Commit a pause and new generation before clearing this activity's timer, work and child.
   * @param ref - Current grant reference, or either generation of an already-committed stop.
   * @returns The persisted report. Outstanding cleanup stays visible after restart.
   * @throws When the pause or cleanup report cannot be saved. The paused generation remains authoritative once saved.
   */
  async emergencyStopSynthetic(ref: CompanionDraftGrantRef): Promise<GrantResult<SyntheticDraftStopReceipt>> {
    const table = this.activeTable
    if (!table) return denied('unavailable')
    const { id, revision } = ref
    if (this.changing.has(id)) return denied('change-pending')
    this.changing.add(id)
    try {
      const current = table.get(id)
      if (!current?.wake) return denied('wake-mismatch')
      const previous = current.stop
      if (previous && previous.generation !== revision && previous.generation - 1 !== revision) return denied('stale-revision')
      const receiptBeforeCleanup = stopReceiptOf(id, current)
      if (receiptBeforeCleanup?.remaining.length === 0) return { kind: 'ok', value: receiptBeforeCleanup }
      if (!previous) {
        const paused = await this.update(table, id, (grant): StoredGrant => {
          if (grant.state === 'revoked') throw new RefusedUpdate('revoked')
          if (grant.revision !== revision) throw new RefusedUpdate('stale-revision')
          const generation = revision + 1
          return { ...grant, state: 'paused', revision: generation, stop: { generation, pausedAt: Date.now(), scheduleCleanup: 'pending' } }
        })
        if (paused.kind === 'denied') return paused
      }
      const scheduleCleanup = previous?.scheduleCleanup === 'cleared' ? 'cleared'
        : await this.clearStoppedSchedule(hostWakeOf(id, current.scope.sessionId, current.wake))
      const run = this.runs.get(id)
      if (run) await this.clearOwnedRun(table, id, run)
      const settled = await table.update(id, (grant) => {
        const { stop, execution } = grant
        if (!stop) throw new Error(`Synthetic draft ${id} has no committed stop`)
        const work = execution?.work
        const delegation = execution?.delegation
        return {
          ...grant, stop: { ...stop, scheduleCleanup },
          ...execution && !run ? { execution: {
            ...execution,
            ...work?.cleanup === 'pending' ? { work: { ...work, cleanup: 'unconfirmed' } } : {},
            ...delegation?.cleanup === 'pending' ? { delegation: { ...delegation, cleanup: 'unconfirmed' } } : {},
          } } : {},
        }
      })
      const receipt = stopReceiptOf(id, settled)
      if (!receipt) throw new Error(`Synthetic draft ${id} has no persisted stop receipt`)
      return { kind: 'ok', value: receipt }
    } finally {
      this.changing.delete(id)
    }
  }

  /**
   * Read the committed pause, receipts and outstanding resources from the active Profile.
   * @param id - Original grant identity.
   * @returns The persisted stop report, when present. A storage failure rejects the read.
   */
  readSyntheticStop(id: CompanionDraftGrantId): SyntheticDraftStopReceipt | undefined {
    const grant = this.activeTable?.get(id)
    if (grant) return stopReceiptOf(id, grant)
  }

  private async clearStoppedSchedule(wake: HostScheduleWake): Promise<DraftResourceReceipt['cleanup']> {
    try {
      const schedule = this.ctx.get('schedule')
      if (!schedule) throw new Error('Schedule service is unavailable')
      await schedule.delete({ sessionId: wake.sessionId, id: wake.scheduleId })
      return 'cleared'
    } catch (error: unknown) {
      this.ctx.logger.warn(`Synthetic draft stop could not clear schedule ${wake.scheduleId}`, error)
      return 'unconfirmed'
    }
  }

  private async clearOwnedRun(table: GrantTable, id: CompanionDraftGrantId, run: OwnedDraftRun): Promise<void> {
    run.cleaning ??= (async () => {
      run.controller.abort()
      const [work, delegation] = await Promise.all([run.work?.clear(), run.delegation?.clear()])
      await this.updateExecution(table, id, run.operationId, execution => ({
        ...execution,
        ...execution.work && run.work && work ? { work: { ...execution.work, cleanup: work, result: run.work.result() } } : {},
        ...execution.delegation && run.delegation && delegation ? {
          delegation: { ...execution.delegation, cleanup: delegation, result: run.delegation.result() },
        } : {},
      }))
      if (work !== 'unconfirmed' && delegation !== 'unconfirmed') this.runs.delete(id)
    })().finally(() => { delete run.cleaning })
    await run.cleaning
  }

  private async updateExecution(
    table: GrantTable, id: CompanionDraftGrantId, operationId: DraftOperationId, change: (execution: DraftExecution) => DraftExecution,
  ): Promise<void> {
    await table.update(id, (grant) => {
      if (grant.execution?.operationId !== operationId) throw new Error(`Execution ${operationId} is unavailable for receipt update`)
      return { ...grant, execution: change(grant.execution) }
    })
  }

  /**
   * Commit revocation before removing the bound native wake. A cleanup failure leaves revocation effective.
   * @param ref - Expected grant revision. Retrying cleanup may also use the committed revoked revision.
   * @returns Revoked revision or refusal. A storage failure rejects with the original task identity still bound.
   */
  async revokeScheduled(ref: CompanionDraftGrantRef): Promise<GrantResult<CompanionDraftGrantRef>> {
    return this.revokeBound(this.activeTable, ref)
  }

  /**
   * Revoke an exploration before attempting to remove its bound native task.
   * @param ref - Expected grant revision. Cleanup may be retried with the committed revocation revision.
   * @returns The revoked revision or a refusal. Cleanup failures reject with revocation already committed.
   */
  async revokeExploration(ref: CompanionExplorationGrantRef): Promise<GrantResult<CompanionExplorationGrantRef>> {
    return this.revokeBound(this.activeExplorations, ref, () => this.pageReads.get(ref.id)?.controller.abort())
  }

  private async revokeBound<Id extends GrantId, Row extends CommonGrant>(
    table: KvTable<Id, Row> | undefined, ref: GrantRef<Id>, afterRevoke?: () => void,
  ): Promise<GrantResult<GrantRef<Id>>> {
    if (!table) return denied('unavailable')
    const grant = table.get(ref.id)
    if (!grant?.wake) return denied('wake-mismatch')
    const revoked = grant.state === 'revoked' && (grant.revision === ref.revision || grant.revision === ref.revision + 1)
      ? { kind: 'ok' as const, value: { id: ref.id, revision: grant.revision } }
      : await this.changeState(table, ref, 'revoked')
    if (revoked.kind === 'denied') return revoked
    afterRevoke?.()
    const schedule = this.ctx.get('schedule')
    if (!schedule) throw new Error(`Grant revoked. Schedule is unavailable to clean up ${grant.wake.scheduleId}`)
    await schedule.delete({ sessionId: grant.scope.sessionId, id: grant.wake.scheduleId })
    return revoked
  }

  /**
   * Commit a user pause, resume or revocation at the expected revision. A request in progress blocks dispatch.
   * @param ref - Grant and revision observed by the caller.
   * @param state - New state. Revocation is terminal and resume preserves expiry and use.
   * @returns The committed revision or a refusal. Storage failures reject.
   */
  async setState(ref: CompanionDraftGrantRef, state: GrantState): Promise<GrantResult<CompanionDraftGrantRef>> {
    return this.changeState(this.activeTable, ref, state)
  }

  private async changeState<Id extends GrantId, Row extends CommonGrant>(
    table: KvTable<Id, Row> | undefined, ref: GrantRef<Id>, state: GrantState,
  ): Promise<GrantResult<GrantRef<Id>>> {
    if (table === undefined) return denied('unavailable')
    const { id, revision } = ref
    if (this.changing.has(id)) return denied('change-pending')
    this.changing.add(id)
    try {
      const result = await this.update(table, id, (grant) => {
        if (grant.state === 'revoked') throw new RefusedUpdate('revoked')
        if (grant.revision !== revision) throw new RefusedUpdate('stale-revision')
        if (state !== 'revoked' && 'stop' in grant && grant.stop) throw new RefusedUpdate('stopped')
        if (state === 'active' && Date.now() >= grant.expiresAt) throw new RefusedUpdate('expired')
        return { ...grant, state, revision: revision + 1 }
      })
      if (result.kind === 'denied') return result
      return { kind: 'ok', value: { id, revision: result.value.revision } }
    } finally {
      this.changing.delete(id)
    }
  }

  /**
   * Reserve the single allowance for the current companion's live chat. An active work turn defers admission.
   * @param ref - Grant revision used by this request.
   * @param scope - Actual draft scope resolved by the trusted caller.
   * @param workSessionId - Live work Session whose current turn must finish, if one is in progress.
   * @returns One in-memory ticket or a refusal. Storage failures reject.
   */
  async admit(
    ref: CompanionDraftGrantRef,
    scope: CompanionDraftScope,
    workSessionId?: SessionId,
  ): Promise<GrantResult<CompanionDraftTicket>> {
    return this.reserve(ref, scope, workSessionId)
  }

  private async reserve(ref: CompanionDraftGrantRef, scope: CompanionDraftScope, workSessionId?: SessionId,
    scheduleId?: HostScheduleWake['scheduleId']): Promise<GrantResult<CompanionDraftTicket>> {
    const table = this.activeTable
    if (table === undefined) return denied('unavailable')
    const result = await this.reserveAllowance(table, ref, scope, { workSessionId, scheduleId })
    if (result.kind === 'denied') return result
    const ticket: CompanionDraftTicket = Object.freeze({
      kind: 'companion-draft-ticket', id: ref.id, revision: ref.revision,
      ...workSessionId === undefined ? {} : { workSessionId },
    })
    this.tickets.add(ticket)
    return { kind: 'ok', value: ticket }
  }

  private async reserveAllowance<Id extends GrantId, Row extends CommonGrant>(
    table: KvTable<Id, Row>, ref: GrantRef<Id>, scope: Row['scope'],
    { workSessionId, scheduleId }: { workSessionId: SessionId | undefined; scheduleId: HostScheduleWake['scheduleId'] | undefined },
    record?: (grant: Row, now: number) => Row,
  ): Promise<GrantResult<Row>> {
    const { id, revision } = ref
    const result = await this.update(table, id, (grant) => {
      if (!this.ownsGrantTable(table)) throw new RefusedUpdate('unavailable')
      if (this.changing.has(id)) throw new RefusedUpdate('change-pending')
      const now = Date.now()
      const reason = grantDenial(grant, revision, scope, now)
      if (reason !== undefined) throw new RefusedUpdate(reason)
      if (grant.wake?.scheduleId !== scheduleId) throw new RefusedUpdate('wake-mismatch')
      if (draftHoldUntil(grant.wake, now) !== undefined) throw new RefusedUpdate('quiet-window')
      const targetDenial = this.scheduledRunDenial(id, grant) ?? this.liveTargetDenial(scope, workSessionId) ?? budgetDenial(grant)
      if (targetDenial !== undefined) throw new RefusedUpdate(targetDenial)
      const admitted = { ...grant, admitted: true }
      return record === undefined ? admitted : record(admitted, now)
    })
    if (result.kind === 'denied') return result
    return this.ownsGrantTable(table) ? result : denied('unavailable')
  }

  /**
   * Consume a ticket and recheck timing, permission, chat ownership, and any work turn before synchronous preparation.
   * @param ticket - One-use ticket from this live grant owner.
   * @param scope - Current draft scope resolved again by the trusted caller.
   * @param prepare - Synchronous preparation of text for the approved scope.
   * @returns An unsent draft or a refusal. Storage and preparation failures propagate, with the allowance consumed.
   */
  dispatch(
    ticket: CompanionDraftTicket,
    scope: CompanionDraftScope,
    prepare: (approved: CompanionDraftScope) => string,
  ): GrantResult<PendingCompanionDraft> {
    const table = this.activeTable
    if (table === undefined) return denied('unavailable')
    if (!this.tickets.delete(ticket)) return denied('stale-ticket')
    const approved = this.checkDispatch(table, ticket, scope, ticket.workSessionId)
    if (approved.kind === 'denied') return approved
    const text = prepare(approved.value.scope)
    return { kind: 'ok', value: { ...approved.value.scope, state: 'pending', text } }
  }

  private checkDispatch<Id extends GrantId, Row extends CommonGrant>(
    table: KvTable<Id, Row>, ref: GrantRef<Id>, scope: Row['scope'], workSessionId: SessionId | undefined,
  ): GrantResult<Row> {
    if (!this.ownsGrantTable(table)) return denied('unavailable')
    if (this.changing.has(ref.id)) return denied('change-pending')
    const grant = table.get(ref.id)
    if (grant === undefined) return denied('not-found')
    const now = Date.now()
    const reason = grantDenial(grant, ref.revision, scope, now) ?? this.liveTargetDenial(scope, workSessionId)
    if (reason !== undefined) return denied(reason)
    if (draftHoldUntil(grant.wake, now) !== undefined) return denied('quiet-window')
    const blocked = this.scheduledRunDenial(ref.id, grant)
    return blocked === undefined ? { kind: 'ok', value: grant } : denied(blocked)
  }

  /**
   * Commit authorized fixed text to its owned chat, then offer the durable message to this Desktop.
   * @param ticket - Unused generation ticket from this live grant owner.
   * @param scope - Exact approved chat, companion, and topic.
   * @param text - Fixed text to record and display.
   * @returns The committed message and transport outcome, or a refusal before append.
   * @throws CompanionMessagePersistenceError when storage cannot confirm the append.
   */
  async sendFixedText(
    ticket: CompanionDraftTicket,
    scope: CompanionDraftScope,
    text: string,
  ): Promise<GrantResult<CompanionMessageReceipt>> {
    const draft = this.dispatch(ticket, scope, () => text)
    if (draft.kind === 'denied') return draft
    const sessions = this.ctx.get('sessions')
    const companions = this.ctx.get('aevoraCompanions')
    if (sessions === undefined || companions === undefined) return denied('unavailable')
    const chat = sessions.get(draft.value.sessionId)
    const owner = chat === undefined ? undefined : companions.cardForChat(chat)
    if (chat === undefined || owner === undefined || owner.partnerId !== draft.value.partnerId) return denied('scope-mismatch')
    const message = companionMessageSchema.parse({
      id: ticket.id, sessionId: chat.id, speaker: owner.active.displayName, text: draft.value.text,
    })
    const seq = appendPluginRecord(chat, COMPANION_MESSAGE_RECORD, message)
    if (!await sessions.flush(chat)) throw new CompanionMessagePersistenceError(message.id)
    const presenterOwner = this.ctx.get('aevoraCompanions')
    const desktopReady = this.activeTable !== undefined && this.ctx.profileContext.name === 'desktop'
      && presenterOwner?.cardForChat(chat)?.partnerId === owner.partnerId && presenterOwner.selected() === owner.partnerId
    const presentation = desktopReady && this.presentation.showBubble() ? await offerToDesktop(message) : 'unavailable'
    return { kind: 'ok', value: { message, seq, presentation } }
  }

  private hostWakeDenial(wake: HostScheduleWake, receiver: string): DenialReason | undefined {
    const state = this.ctx.get('schedule')?.getHostWakeState(wake, receiver) ?? 'unavailable'
    return wakeDenials[state]
  }

  private companionTurnDenial(sessionId: SessionId): DenialReason | undefined {
    const agents = this.ctx.get('agents')
    if (agents === undefined) return 'unavailable'
    const agent = agents.get(sessionId)
    if (agent && (agent.status === 'running' || agents.turnBoundaryOf(agent.session).openTurnStartSeq !== null)) {
      return 'companion-turn-active'
    }
  }

  private scheduledRunDenial(id: GrantId, grant: CommonGrant): DenialReason | undefined {
    if (grant.wake === undefined) return
    const wake = hostWakeOf(id, grant.scope.sessionId, grant.wake)
    return this.hostWakeDenial(wake, receiverOf(grant.scope)) ?? this.companionTurnDenial(wake.sessionId)
  }

  private liveTargetDenial(scope: CommonGrant['scope'], workSessionId: SessionId | undefined): DenialReason | undefined {
    const companions = this.ctx.get('aevoraCompanions')
    const sessions = this.ctx.get('sessions')
    if (companions === undefined || sessions === undefined) return 'unavailable'
    const chat = sessions.get(scope.sessionId)
    if (chat === undefined) return 'unavailable'
    if (companions.cardForChat(chat)?.partnerId !== scope.partnerId || companions.selected() !== scope.partnerId) {
      return 'scope-mismatch'
    }
    if (workSessionId === undefined) return
    const work = sessions.get(workSessionId)
    const agents = this.ctx.get('agents')
    if (work === undefined || agents === undefined) return 'unavailable'
    if (agents.turnBoundaryOf(work).openTurnStartSeq !== null) return 'work-turn-active'
  }

  private async update<Id extends GrantId, Row extends CommonGrant>(
    table: KvTable<Id, Row>, id: Id, edit: (grant: Row) => Row,
  ): Promise<GrantResult<Row>> {
    if (table.get(id) === undefined) return denied('not-found')
    try {
      return { kind: 'ok', value: await table.update(id, edit) }
    } catch (error) {
      if (error instanceof RefusedUpdate) return denied(error.reason)
      throw error
    }
  }
}
