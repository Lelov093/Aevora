/** User-owned reading schedules in one companion chat, including discovery and fixed-page permissions. */
import { createHash, randomUUID } from 'node:crypto'
import { isIP } from 'node:net'
import { Service, type Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-app-boot'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import type {} from '@deepseek-ai/dsh-experimental-aevora-identity'
import type {} from '@deepseek-ai/dsh-experimental-aevora-web-observation'
import type {} from '@deepseek-ai/dsh-web'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { createDailyScheduleRecord, resolveDailyOccurrence, ScheduleId, type HostScheduleDeferral, type HostScheduleWake } from '@deepseek-ai/dsh-schedule'
import { appendPluginRecord, pluginRecordOf, SessionId, type Session } from '@deepseek-ai/dsh-session'
import { defineDomain, domainTable, type KvTable } from '@deepseek-ai/dsh-storage-domain'
import { principalOf, Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { Temporal } from '@js-temporal/polyfill'
import { z } from 'zod'
import { ACTIVITY_READING, activityReading, saveActivityReading } from './reading-activity-diary.ts'
import { COMPANION_MESSAGE_RECORD, companionMessageSchema } from './companion-message.ts'
import { offerToDesktop } from './companion-message-delivery.ts'
import { samePetBinding, type PetBinding } from './pet-binding.ts'
import { inboxFlags, discoveryKey, readInbox } from './reading-inbox.ts'
import type { DiscoveryAddress, ReadingInboxSnapshot } from './reading-activity-types.ts'
import { discoveryRef, shareRecord, verifyReadingShare } from './reading-share-review.ts'
import {
  isNewDiscovery, lastReadingShare, READING_SHARE, READING_SHARE_FEEDBACK, READING_SHARE_TIMING,
  readingShareFeedback, readingShareTiming, savedReading, shareTimingFor,
} from './reading-share.ts'
import { DEFAULT_READING_TOPIC } from './reading-activity-types.ts'
import { passageKey, researchPassage, researchStudies } from './topic-research.ts'
import type {
  ReadingActivityChange, ReadingActivityResult, ReadingActivitySnapshot, ReadingActivityView,
} from './reading-activity-types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Settings and execution receipts for the selected companion's reading activity. */
    aevoraReadingActivities: ReadingActivities
  }
}

const receiver = 'aevora.companion.reading-activity'
const sharingCommand = 'aevora-reading-share'
const title = '伙伴阅读'
const unavailableSearchCodes = new Set(['WEB_PROVIDER_CONFIGURED_MISSING', 'WEB_PROVIDER_CONFIGURED_UNAVAILABLE',
  'WEB_PROVIDER_UNAVAILABLE', 'WEB_PROVIDER_AMBIGUOUS', 'WEB_PROVIDER_CREDENTIAL_MISSING'])
const instant = z.iso.datetime({ precision: 3 })
const publicUrl = z.string().min(1).max(2048).refine(value => {
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash) return false
  const host = url.hostname.replace(/\.$/u, '')
  return host.includes('.') && host !== 'localhost' && !host.endsWith('.localhost') && !host.endsWith('.local')
    && !isIP(host.replace(/^\[|\]$/gu, ''))
})
const specSchema = z.strictObject({
  url: z.union([z.literal(''), publicUrl]),
  firstRunAt: instant,
  timeZone: z.string().refine(zone => {
    try { new Intl.DateTimeFormat('en', { timeZone: zone }); return zone === 'UTC' || zone.includes('/') }
    catch (error) { if (error instanceof RangeError) return false; throw error }
  }),
  limit: z.int().positive().nullable(),
  discovery: z.strictObject({
    topic: z.string().trim().max(512), intervalMinutes: z.int().positive(), endsAt: instant.nullable(),
  }).optional(),
  proactiveShare: z.boolean().optional(),
  research: z.strictObject({
    sources: z.array(publicUrl.transform(value => new URL(value).href)).min(1),
    keyword: z.string().trim().max(120), condition: z.string().trim().max(300),
    timing: z.enum(['private', 'on-request', 'after-work']),
  }).optional(),
}).refine(spec => {
  const plan = spec.research
  if (!plan) return true
  return !spec.url && !!spec.discovery?.topic && !!spec.discovery.endsAt && spec.limit !== null
    && !!spec.proactiveShare === (plan.timing !== 'private') && new Set(plan.sources).size === plan.sources.length
    && plan.sources.every(url => !new URL(url).port && publicUrl.safeParse(url).success)
}).refine(spec => !spec.proactiveShare || !!spec.discovery?.topic).refine(spec => spec.discovery
  ? (spec.discovery.endsAt === null || spec.discovery.endsAt > spec.firstRunAt)
    && Number.isSafeInteger(spec.discovery.intervalMinutes * 60_000)
  : spec.url !== '' && spec.limit !== null && spec.limit <= 30)
const rowSchema = z.object({
  id: z.uuid(), partnerId: z.string(), revision: z.int().positive(), spec: specSchema, used: z.int().nonnegative(),
  state: z.enum(['active', 'paused', 'revoked', 'completed']), nextAt: instant.nullable(),
  last: z.object({ at: instant, outcome: z.enum(['read', 'failed', 'cancelled', 'unknown']), detail: z.string(), source: z.string().optional() }).nullable(),
  wake: z.object({ id: z.string().min(1), at: instant }).nullable(), pending: instant.nullable(), lastChargedAt: instant.nullable(),
  seedAttempted: z.boolean().optional(),
  share: shareRecord.optional(),
  queued: z.array(discoveryRef).optional(),
  ended: z.array(shareRecord.extend({ endedAt: instant })).optional(),
})
type Row = z.infer<typeof rowSchema>
type ResultKind = ReadingActivityResult['kind']
type Table = KvTable<SessionId, Row>
type Binding = ReturnType<Context['aevoraCompanions']['selectedChatBinding']>
type ActiveRead = { controller: AbortController; done: Promise<void> }
type ShareRequest = { activityId: string; revision: number; shareId: string; signal: AbortSignal; binding?: PetBinding }
type ShareOutcome = 'saved' | 'waiting' | 'binding' | 'unknown'

interface PetBindingSource {
  current(): PetBinding
  proactive(): boolean
  showBubble(): boolean
  watch(listener: () => void): () => void
}

type StoredSpec = z.infer<typeof specSchema>
function endsAt(spec: StoredSpec): string | null {
  if (spec.discovery) return spec.discovery.endsAt
  if (spec.limit === null) throw new Error('Fixed-page reading requires a finite allowance')
  const first = Temporal.Instant.from(spec.firstRunAt).toZonedDateTimeISO(spec.timeZone)
  return first.toPlainDate().add({ days: spec.limit }).toZonedDateTime(spec.timeZone)
    .toInstant().toString({ smallestUnit: 'millisecond' })
}

function hasAllowance(row: Row): boolean {
  return row.spec.limit === null || row.used < row.spec.limit
}

function openGrant(row: Row, inWindow = isWithinWindow(row.spec, Date.now())): boolean {
  // The last attempt can still be cancelled while its receipt is outstanding.
  return (row.state === 'active' || row.state === 'paused') && inWindow && (hasAllowance(row) || row.pending !== null)
}

function view(row: Row): ReadingActivityView {
  const { id, revision, spec, used, state, nextAt, last, share } = row
  const end = endsAt(spec)
  const expired = end !== null && Date.now() >= Date.parse(end)
  const finished = state !== 'revoked' && !openGrant(row, !expired)
  return { id, revision, spec: { url: spec.url, limit: spec.limit, firstRunAt: spec.firstRunAt, timeZone: spec.timeZone,
    ...spec.research && { research: spec.research },
    ...spec.discovery && { discovery: spec.discovery }, ...spec.proactiveShare && { proactiveShare: true } },
    used, endsAt: end, state: finished ? 'completed' : state, nextAt: finished ? null : nextAt,
    ...(share && { shareState: expired && share.state === 'waiting' ? 'stopped' : share.state }),
    ...(share?.state === 'unknown' && { shareReview: {
      id: share.id, readSeq: share.readSeq,
      ...(share.attempt && { topic: share.attempt.topic }),
      ...(share.destination?.sessionId && { targetSessionId: share.destination.sessionId }),
      problem: share.attempt && share.destination?.sessionId ? share.problem ?? 'unconfirmed' : 'incomplete',
    } }),
    ...(row.queued?.length && !expired && { queuedShares: row.queued.length }),
    ...(spec.research && share?.state === 'waiting' && !expired && { pendingShareId: share.id }),
    ...(row.ended?.length && { endedShares: row.ended.length }),
    last: last && { at: last.at, outcome: last.outcome, detail: last.detail, ...(last.source && { source: last.source }) } }
}

function calendarDay(spec: StoredSpec, instant: number): string {
  return Temporal.Instant.fromEpochMilliseconds(instant).toZonedDateTimeISO(spec.timeZone).toPlainDate().toString()
}

function daily(spec: StoredSpec, after: number) {
  const time = Temporal.Instant.from(spec.firstRunAt).toZonedDateTimeISO(spec.timeZone).toPlainTime().toString({ smallestUnit: 'millisecond' })
  return createDailyScheduleRecord(ScheduleId('schedule-reading-rule'), title, { time, time_zone: spec.timeZone }, after, title)
}

function opportunity(spec: StoredSpec, due: string, now: number) {
  const interval = spec.discovery?.intervalMinutes ?? 1440
  const dueAt = Date.parse(due)
  if (interval === 1440) {
    const rule = daily(spec, dueAt - 1)
    return resolveDailyOccurrence({ ...rule, scheduledAt: due }, now)
  }
  const step = interval * 60_000
  const latest = dueAt + Math.max(0, Math.floor((now - dueAt) / step)) * step
  const next = latest + step
  return { occurrenceAt: new Date(latest).toISOString(), nextScheduledAt:
    next <= Date.UTC(9999, 11, 31, 23, 59, 59, 999) ? new Date(next).toISOString() : null }
}

function isWithinWindow(spec: StoredSpec, now: number): boolean {
  const end = endsAt(spec)
  return end === null || now < Date.parse(end)
}

function useSeed(row: Pick<Row, 'spec' | 'seedAttempted' | 'used'>): boolean {
  return !!row.spec.url && (!row.spec.discovery || !(row.seedAttempted ?? row.used > 0))
}

function discoveredPage(row: Row, session: Session, reader: Context['aevoraActivityPage'], sources: readonly { url: string }[]) {
  const candidates = new Map<string, number>()
  for (const source of sources) {
    const url = URL.parse(source.url)
    if (!url) continue
    url.hash = ''
    if (url.href !== row.spec.url && publicUrl.safeParse(url.href).success && reader.availableFor(url.href)) {
      candidates.set(url.href, -1)
    }
  }
  if (!candidates.size) return
  for (const event of session.snapshotEvents()) {
    const record = pluginRecordOf(event)
    if (record?.type !== ACTIVITY_READING) continue
    const reading = activityReading.safeParse(record.data)
    if (reading.success && reading.data.activityId === row.id && candidates.has(reading.data.source)) {
      candidates.set(reading.data.source, event.seq)
    }
  }
  // Stable order preserves provider relevance among pages that were last seen equally recently.
  return [...candidates].sort((a, b) => a[1] - b[1])[0]?.[0]
}

function pendingWake(row: Row, sessionId: SessionId): HostScheduleWake | undefined {
  if (row.wake) return { scheduleId: ScheduleId(row.wake.id), scheduledAt: row.wake.at, sessionId, reference: row.id }
}

function nextDelivery(row: Row): HostScheduleDeferral | undefined {
  if (row.state === 'active' && row.nextAt) return { kind: 'deferred', nextAllowedAt: row.nextAt }
}

class ActivityConflict extends Error {}

/** Keep subsequent discoveries behind the original attempt until it has a definite outcome. */
function advanceShare(row: Row, result: NonNullable<Row['share']>): Row {
  const [next, ...queued] = row.queued ?? []
  const allowed = row.spec.proactiveShare && (row.state === 'active' || row.state === 'completed')
    && isWithinWindow(row.spec, Date.now())
  if (allowed && next) return { ...row, share: { ...next, state: 'waiting' }, queued }
  if (result.attempt && (result.attempt.activityId !== row.id || result.attempt.topic !== row.spec.discovery?.topic)) {
    const updated = { ...row, queued: [] }
    delete updated.share
    return updated
  }
  return { ...row, share: result, queued: [] }
}

function retainDiscovery(row: Row, session: Session, readSeq: number, topic: string): void {
  const discovery = savedReading(session, readSeq)
  if (!discovery) return
  if (discovery.research) {
    // Replace unsent passages from the same page, keeping uncertain deliveries available for review.
    const samePage = (seq: number) => savedReading(session, seq)?.source === discovery.source
    if (row.share?.state === 'waiting' && samePage(row.share.readSeq)) {
      Object.assign(row, advanceShare(row, { ...row.share, state: 'skipped' }))
    }
    row.queued = row.queued?.filter(item => !samePage(item.readSeq)) ?? []
    if (!discovery.research.matched) return
  }
  const pending = row.share?.state === 'unknown' || row.share?.state === 'waiting'
  const earlier: Pick<z.infer<typeof shareRecord>, 'readSeq' | 'attempt'>[] = [
    ...(row.ended ?? []), ...(row.queued ?? []), ...(pending && row.share ? [row.share] : []),
  ]
  const duplicate = earlier.some(ref => {
    if (ref.attempt && ref.attempt.topic !== topic) return false
    const prior = savedReading(session, ref.readSeq)
    return discovery.research ? !!prior && passageKey(prior.excerpt) === passageKey(discovery.excerpt)
      : prior?.source === discovery.source || prior?.excerpt === discovery.excerpt
  })
  const candidate = { id: randomUUID(), readSeq }
  if (duplicate || !isNewDiscovery(session, topic, discovery)) {
    if (!pending) row.share = { ...candidate, state: 'skipped' }
  } else if (pending) row.queued = [...(row.queued ?? []), candidate]
  else row.share = { ...candidate, state: 'waiting' }
}

/** Charges one authorized opportunity before a scheduled search or page read in the partner's chat. */
export class ReadingActivities extends TypertRemoteService {
  static inject = ['profileContext', 'storageDomain', 'schedule', 'aevoraCompanions', 'agents', 'sessions', 'sessionPersistence', 'sessionController']
  private rows?: Table
  private topics?: Table
  private flags?: KvTable<string, { openedAt: string | null; later: boolean }>
  private readonly inboxLifetime = new AbortController()
  private readonly inboxListeners = new Set<(access: boolean) => void>()
  private writes = Promise.resolve()
  private readonly running = new Map<string, ActiveRead>()
  private readonly reopenedShares = new Set<string>()
  private shareCheck?: Promise<void>
  private shareCheckRequested = false
  private closing = false

  /**
   * @param ctx - Current Profile and native Schedule owner.
   * @param petBinding - Live Profile setting saved by the desktop pet.
   */
  constructor(ctx: Context, private readonly petBinding: PetBindingSource) { super(ctx, 'aevoraReadingActivities') }

  protected async *[Service.init]() {
    const key = createHash('sha256').update(this.ctx.profileContext.dir).digest('hex')
    const name = 'aevora_reading_activities_' + key
    const domain = await this.ctx.storageDomain.open(defineDomain({
      name, version: 1, tables: { activities: domainTable<SessionId, Row>(rowSchema), inbox: inboxFlags,
        topics: domainTable<SessionId, Row>(rowSchema.refine(row => !!row.spec.research)) },
    }))
    const rows = domain.table('activities')
    const topics = domain.table('topics')
    this.topics = topics
    this.flags = domain.table('inbox')
    this.rows = rows
    yield async () => {
      this.closing = true
      this.inboxLifetime.abort()
      for (const run of this.running.values()) run.controller.abort()
      await Promise.allSettled([...this.running.values()].map(run => run.done))
      await this.writes
      await this.shareCheck
      delete this.rows
      delete this.topics
      delete this.flags
      await domain.close()
    }
    let selected = this.ctx.aevoraCompanions.selected()
    this.ctx.on('domain/changed', change => {
      if (change.domain !== name && change.domain !== 'workspace' && change.table !== '') return
      const owner = this.ctx.aevoraCompanions.selected()
      const clear = change.domain === 'workspace' || selected !== owner
      selected = owner
      if (clear || change.domain === name) {
        for (const notify of this.inboxListeners) notify(clear)
      }
    }, { global: true })
    for (const table of [rows, topics]) for (const [id, row] of table.entries()) {
      if (row.share?.state === 'unknown') this.reopenedShares.add(row.share.id)
      const wake = pendingWake(row, id)
      const native = wake && this.ctx.schedule.getHostWakeState(wake, receiver)
      const interrupted = row.state === 'active' && row.nextAt !== null && native !== 'armed'
      if (row.pending || interrupted) {
        await table.put(id, { ...row, pending: null,
          state: interrupted ? 'paused' : row.state === 'active' && row.nextAt === null ? 'completed' : row.state,
          ...(interrupted ? { wake: null, last: { at: new Date().toISOString(), outcome: 'unknown', detail: 'schedule' } } : {}),
        })
      }
    }
    this.ctx.effect(() => this.ctx.schedule.registerHostWake(receiver, wake => this.onWake(wake)))
    this.ctx.on('agent/status', ({ status }) => {
      if (status === 'idle') this.requestShareCheck()
    }, { global: true })
    this.ctx.on('agent/created', () => { this.requestShareCheck() }, { global: true })
    this.ctx.effect(() => this.petBinding.watch(() => this.requestShareCheck()))
    this.ctx.inject(['commands'], scope => {
      scope.effect(() => scope.commands.register({
        name: sharingCommand,
        description: '查看阅读分享、评价发现或修改以后主动开口的时机',
        input: { hint: 'now | timing after-work | timing on-request | timing reset | feedback <useful|skip> <good|early> [原因]' },
        handler: invocation => this.sharingAction(invocation),
      }))
    })
    this.requestShareCheck()
  }

  private records(research: boolean | undefined): Table | undefined {
    return research ? this.topics : this.rows
  }

  private serialize<T>(operation: (rows: Table) => Promise<T>, research?: boolean): Promise<T> {
    const result = this.writes.then(() => {
      const table = this.records(research)
      if (!table) throw new Error('Reading activity storage is unavailable')
      return operation(table)
    })
    this.writes = result.then(() => {}, () => {})
    return result
  }

  /** @returns The selected partner's unresolved reading receipt, without opening a chat or retrying delivery. */
  pendingReview(): number | undefined {
    const binding = this.ctx.aevoraCompanions.selectedChatBinding()
    const row = this.rows?.get(binding.sessionId)
    if (!this.closing && row?.partnerId === binding.partnerId && row.share?.state === 'unknown') return row.share.readSeq
    return undefined
  }

  private async inbox(only?: DiscoveryAddress) {
    const binding = this.ctx.aevoraCompanions.selectedChatBinding()
    const rows = this.rows
    const table = this.flags
    if (!rows || !table || this.closing) throw new Error('Reading inbox unavailable')
    const status = { excluded: new Set<string>(), stopped: 0, review: false, waiting: 0, researchReview: false, researchWaiting: 0 }
    for (const source of [rows, this.topics]) {
      const active = source?.get(binding.sessionId)
      if (!active || active.partnerId !== binding.partnerId) continue
      const activity = view(active)
      for (const ended of active.ended ?? []) status.excluded.add(ended.id)
      status.stopped += (active.ended?.length ?? 0) + Number(activity.shareState === 'stopped')
      if (active.share && activity.shareState !== 'shared') status.excluded.add(active.share.id)
      const waiting = Number(activity.shareState === 'waiting') + (activity.queuedShares ?? 0)
      status.waiting += waiting
      if (active.spec.research) {
        status.researchReview = activity.shareState === 'unknown'
        status.researchWaiting = waiting
      } else status.review = activity.shareState === 'unknown'
    }
    return readInbox(this.ctx, table, status, id => !this.closing && !!this.boundTarget({ sessionId: id, workspaceId: '' }), only)
  }

  /**
   * @param signal - Lifetime of the mounted companion panel.
   * @returns Current deliveries after durable changes. Clear the prior view before changing identity or access.
   */
  @Remote({ mode: 'stream' })
  async *followInbox(signal: AbortSignal): AsyncIterable<ReadingInboxSnapshot | null> {
    if (principalOf(this.ctx.invocation)) throw new Error('Reading inbox requires the Profile owner')
    const lifetime = AbortSignal.any([signal, this.inboxLifetime.signal])
    let wake = Promise.withResolvers<void>()
    let changed = true
    let clear = false
    const notify = (invalidate: boolean) => {
      clear ||= invalidate
      changed = true
      wake.resolve()
    }
    const stop = () => wake.resolve()
    this.inboxListeners.add(notify)
    lifetime.addEventListener('abort', stop, { once: true })
    try {
      while (!lifetime.aborted) {
        if (!changed) await wake.promise
        if (lifetime.aborted) break
        if (clear) { clear = false; yield null }
        if (lifetime.aborted) break
        changed = false
        wake = Promise.withResolvers<void>()
        const snapshot = await this.inbox()
        if (!changed && !lifetime.aborted) yield snapshot
      }
    } finally {
      lifetime.removeEventListener('abort', stop)
      this.inboxListeners.delete(notify)
    }
  }

  /**
   * @param address - Delivery selected in the inbox or desktop bubble.
   * @returns The saved message position, or null when the original records are no longer available.
   */
  @Remote
  async locateDiscovery(address: { sessionId: string; messageId: string }): Promise<{ partnerId: string; seq: number } | null> {
    if (principalOf(this.ctx.invocation)) return null
    const partnerId = this.ctx.aevoraCompanions.selected()
    const item = (await this.inbox({ ...address, partnerId }))?.items[0]
    return item ? { partnerId, seq: item.seq } : null
  }

  /**
   * @param address - Original delivery, including the selected companion.
   * @param seq - Position verified by navigation or the current list.
   * @param action - Foreground acknowledgement or a local ordering choice.
   * @returns Whether this exact discovery is still accessible and its preference is durable.
   */
  @Remote
  async updateDiscovery(address: DiscoveryAddress, seq: number, action: 'opened' | 'later' | 'remove-later'): Promise<boolean> {
    if (principalOf(this.ctx.invocation)) return false
    return this.serialize(async () => {
      const item = (await this.inbox(address))?.items[0]
      if (!this.flags || !item || item.seq !== seq || this.closing || this.ctx.aevoraCompanions.selected() !== item.partnerId
        || !this.boundTarget({ sessionId: item.sessionId, workspaceId: '' })) return false
      const openedAt = action === 'opened' ? item.openedAt ?? new Date().toISOString() : item.openedAt
      const later = action === 'opened' ? item.later : action === 'later'
      if (openedAt !== item.openedAt || later !== item.later) {
        await this.flags.put(discoveryKey(item), { openedAt, later })
      }
      return true
    })
  }

  /** @returns The current card's regular reading settings, charged attempts and latest outcome. */
  @Remote
  async read(): Promise<ReadingActivitySnapshot> {
    return this.snapshot(false)
  }

  /** @returns The owner's independent exact-page permission and saved research versions. */
  @Remote
  async readResearch(): Promise<ReadingActivitySnapshot> {
    return this.snapshot(true)
  }

  private async snapshot(research: boolean): Promise<ReadingActivitySnapshot> {
    if (research && principalOf(this.ctx.invocation)) throw new Error('Topic research requires the Profile owner')
    const selected = this.ctx.aevoraCompanions.selectedChatBinding()
    const pending = this.records(research)?.get(selected.sessionId)
    if (pending?.share?.state === 'unknown' && this.reopenedShares.has(pending.share.id)) {
      await this.checkReopenedShare(selected, pending)
    }
    const searchAvailable = research ? undefined : await this.searchAvailable()
    const saved = research ? await this.ctx.aevoraCompanions.readSelectedChat() : undefined
    const binding = this.ctx.aevoraCompanions.selectedChatBinding()
    const table = this.records(research)
    if (!table || this.closing || (saved && (saved.sessionId !== binding.sessionId || selected.partnerId !== binding.partnerId))) {
      throw new Error('Reading activity storage is unavailable')
    }
    const row = table.get(binding.sessionId)
    return { ...binding, readerAvailable: !!this.ctx.get('aevoraActivityPage'),
      ...(saved ? { studies: researchStudies(saved.events) } : { searchAvailable: !!searchAvailable }),
      sharingAvailable: this.ctx.profileContext.name === 'desktop',
      shareBindingReady: this.boundTarget(this.petBinding.current()) !== undefined,
      activity: row?.partnerId === binding.partnerId ? view(row) : null }
  }

  /**
   * Only explicit creation after a grant ends starts a fresh allowance. Charges can change without a revision bump.
   * @param request - Selected Session, displayed grant revision and action with the original edit details.
   * @returns The effective state, including the winning revision after a conflict.
   */
  @Remote
  async change(request: ReadingActivityChange): Promise<ReadingActivityResult> {
    const research = request.research === true
    if (research && principalOf(this.ctx.invocation)) throw new Error('Topic research requires the Profile owner')
    const binding = this.ctx.aevoraCompanions.selectedChatBinding()
    const result = async (kind: ResultKind): Promise<ReadingActivityResult> => ({ kind, snapshot: await this.snapshot(research) })
    const prior = this.records(research)?.get(binding.sessionId)
    if (!this.matches(request, binding, prior)) return result('conflict')
    if (request.action === 'share-now') {
      if (!research || !prior || this.ctx.profileContext.name !== 'desktop' || prior.share?.id !== request.shareId
        || prior.share.state !== 'waiting' || !isWithinWindow(prior.spec, Date.now())) return result('conflict')
      const outcome = await this.sharePending(binding.sessionId, {
        activityId: prior.id, revision: prior.revision, shareId: request.shareId, signal: this.inboxLifetime.signal,
        binding: this.petBinding.current(),
      }, true)
      return result(outcome === 'saved' ? 'ok' : 'unavailable')
    }
    if (request.action === 'check-share' || request.action === 'end-share') {
      if (this.ctx.profileContext.name !== 'desktop' || principalOf(this.ctx.invocation)) return result('unavailable')
      const outcome = await this.reviewShare(binding, request.expectedRevision, request.shareId, request.action === 'end-share', research)
      if (outcome === 'ok') this.requestShareCheck()
      return result(outcome)
    }
    let replacement: Row
    if (request.action === 'create' || request.action === 'edit') {
      const editing = request.action === 'edit'
      const parsed = specSchema.safeParse(request.spec)
      if (!parsed.success || !!parsed.data.research !== research || (research && editing)
        || Date.parse(parsed.data.firstRunAt) <= Date.now()
        || (parsed.data.proactiveShare && this.ctx.profileContext.name !== 'desktop')
        || (editing && parsed.data.limit !== null && parsed.data.limit <= request.expectedUsed)) return result('invalid')
      const spec = { ...parsed.data, url: parsed.data.url ? new URL(parsed.data.url).href : '' }
      const sameSeed = editing && prior !== undefined && prior.spec.url === spec.url
      const sameSource = sameSeed && prior.spec.discovery?.topic === spec.discovery?.topic
      replacement = {
        id: editing ? request.activityId : randomUUID(), partnerId: binding.partnerId, revision: request.expectedRevision + 1,
        spec, state: editing ? request.expectedState : 'active', used: editing ? request.expectedUsed : 0,
        nextAt: spec.firstRunAt, last: sameSource ? prior.last : null,
        seedAttempted: sameSeed && (prior.seedAttempted ?? prior.used > 0),
        lastChargedAt: editing && prior ? prior.lastChargedAt : null, wake: null, pending: null,
      }
    } else {
      const pendingShare = (prior?.share?.state === 'waiting' || prior?.share?.state === 'unknown') && prior.state === 'completed'
      if (!prior || (!openGrant(prior) && !(pendingShare && (request.action === 'pause' || request.action === 'revoke')))
        || 'spec' in request) return result('invalid')
      replacement = { ...prior, revision: prior.revision + 1, wake: null, pending: null }
      switch (request.action) {
        case 'pause':
          if (prior.state !== 'active' && !pendingShare) return result('invalid')
          replacement.state = pendingShare ? 'completed' : 'paused'
          break
        case 'revoke':
          replacement.state = 'revoked'
          replacement.nextAt = null
          break
        case 'resume':
          if (prior.state !== 'paused' || (prior.spec.limit !== null && prior.used >= prior.spec.limit)) return result('invalid')
          replacement.state = 'active'
          if (!prior.nextAt || Date.parse(prior.nextAt) <= Date.now()) {
            replacement.nextAt = opportunity(prior.spec, prior.spec.firstRunAt, Date.now()).nextScheduledAt ?? null
          }
          if (!replacement.nextAt || !isWithinWindow(prior.spec, Date.parse(replacement.nextAt))) return result('invalid')
          break
        default: return result('invalid')
      }
    }
    const stillCurrent = (row: Row | undefined) => {
      if (!this.matches(request, binding, row)) return false
      if (request.action === 'pause' || request.action === 'revoke') return true
      if (request.action === 'resume' && (row?.state !== 'paused' || !openGrant(row))) return false
      return row?.pending === prior?.pending && row?.used === prior?.used
        && replacement.nextAt !== null && Date.parse(replacement.nextAt) > Date.now()
    }
    if (replacement.state === 'active') {
      const available = await this.sourceAvailable(replacement)
      if (!stillCurrent(this.records(research)?.get(binding.sessionId))) return result('conflict')
      if (!available) return result('unavailable')
    }
    const commit = (wake?: HostScheduleWake) => this.serialize(async rows => {
      const current = rows.get(binding.sessionId)
      if (!stillCurrent(current)) throw new ActivityConflict()
      if (current && (request.action === 'pause' || request.action === 'revoke')) {
        replacement.used = current.used
        replacement.seedAttempted = current.seedAttempted ?? current.used > 0
        replacement.lastChargedAt = current.lastChargedAt
        replacement.nextAt = request.action === 'pause' ? current.nextAt : null
        if (request.action === 'pause' && current.state === 'completed') replacement.state = 'completed'
      }
      if (current?.pending) {
        this.running.get(current.id)?.controller.abort()
        if (current.id === replacement.id && current.spec.url === replacement.spec.url) {
          replacement.last = { at: new Date().toISOString(), outcome: 'cancelled', detail: 'changed' }
        }
      } else if (current && replacement.id === current.id && replacement.spec.url === current.spec.url
        && replacement.spec.discovery?.topic === current.spec.discovery?.topic) {
        replacement.last = current.last
      }
      if (wake) replacement.wake = { id: wake.scheduleId, at: wake.scheduledAt }
      if (current?.ended) replacement.ended = current.ended
      if (current?.share?.state === 'waiting') replacement.share = { ...current.share, state: 'stopped' }
      else if (current?.share && (current.id === replacement.id || current.share.state === 'unknown')) replacement.share = current.share
      delete replacement.queued
      await rows.put(binding.sessionId, replacement)
    }, research)
    try {
      if (replacement.state === 'active' && replacement.nextAt) {
        await this.ctx.schedule.createHostWake(binding.sessionId, { receiver, reference: replacement.id,
          title: research ? '专题研究' : title, at: replacement.nextAt }, commit)
      } else await commit()
    } catch (error) {
      if (error instanceof ActivityConflict) return result('conflict')
      // The binding commits before Schedule arms the wake. Fail closed if the second store failed.
      await this.serialize(async rows => {
        const row = rows.get(binding.sessionId)
        if (row && replacement.wake && row.wake?.id === replacement.wake.id && row.revision === replacement.revision) {
          await rows.put(binding.sessionId, { ...row, state: 'paused', wake: null,
            last: { at: new Date().toISOString(), outcome: 'unknown', detail: 'schedule' } })
        }
      }, research)
      throw error
    }
    if (prior?.wake) await this.ctx.schedule.delete({ sessionId: binding.sessionId, id: ScheduleId(prior.wake.id) })
    return result('ok')
  }

  private matches(request: ReadingActivityChange, binding: Binding, row: Row | undefined): boolean {
    if (this.closing || request.sessionId !== binding.sessionId || request.expectedRevision !== (row?.revision ?? 0)
      || (row && row.partnerId !== binding.partnerId)) return false
    const selected = this.ctx.aevoraCompanions.selectedChatBinding()
    if (selected.partnerId !== binding.partnerId || selected.sessionId !== binding.sessionId) return false
    if (request.action === 'create') return !row || (!openGrant(row) && !(request.research
      && (row.share?.state === 'unknown' || view(row).shareState === 'waiting')))
    if (request.action === 'edit') return !!row && row.id === request.activityId && row.state === request.expectedState
      && row.used === request.expectedUsed && openGrant(row) && hasAllowance(row)
    return true
  }

  private async searchAvailable(): Promise<boolean> {
    const web = this.ctx.get('web')
    return !!web && await web.searchReady()
  }

  private async sourceAvailable(row: Row): Promise<boolean> {
    const reader = this.ctx.get('aevoraActivityPage')
    if (row.spec.research) return !!reader && row.spec.research.sources.every(page => reader.availableFor(page))
    return !!reader && (useSeed(row) ? reader.availableFor(row.spec.url) : await this.searchAvailable())
  }

  private async onWake(wake: HostScheduleWake): Promise<HostScheduleDeferral | void> {
    const research = this.topics?.get(wake.sessionId)?.id === wake.reference
    const row = this.records(research)?.get(wake.sessionId)
    if (this.closing) throw new Error('Reading activity is closing')
    if (!row || row.state !== 'active' || !row.nextAt || row.id !== wake.reference
      || row.wake?.id !== wake.scheduleId || row.wake.at !== wake.scheduledAt
      || this.ctx.schedule.getHostWakeState(wake, receiver) !== 'armed') return
    const dueAt = Date.parse(row.nextAt)
    if (dueAt > Date.now()) return nextDelivery(row)
    let chatUnavailable = false
    if (isWithinWindow(row.spec, Date.now()) && !row.pending && !this.ctx.agents.get(wake.sessionId)
      && this.ctx.aevoraCompanions.selected() === row.partnerId && await this.sourceAvailable(row)) {
      try { await this.ctx.aevoraCompanions.openChat(this.ctx.aevoraCompanions.selected()) }
      catch (error) {
        chatUnavailable = true
        this.ctx.logger.warn('Could not open the original companion chat for reading', error)
      }
    }
    return this.serialize(async rows => {
      const current = rows.get(wake.sessionId)
      if (current?.state !== 'active' || current.revision !== row.revision || current.wake?.id !== wake.scheduleId
        || !current.nextAt || current.nextAt !== row.nextAt) return
      if (this.closing) throw new Error('Reading activity is closing')
      const now = Date.now()
      if (!isWithinWindow(current.spec, now)) {
        this.running.get(row.id)?.controller.abort()
        await rows.put(wake.sessionId, { ...current, state: 'completed', nextAt: null, wake: null })
        return
      }
      if (dueAt > now) return nextDelivery(current)
      const { occurrenceAt, nextScheduledAt } = opportunity(current.spec, current.nextAt, now)
      const following = nextScheduledAt && isWithinWindow(current.spec, Date.parse(nextScheduledAt)) ? nextScheduledAt : null
      const currentDay = calendarDay(current.spec, now)
      const isDaily = (current.spec.discovery?.intervalMinutes ?? 1440) === 1440
      const today = !isDaily || calendarDay(current.spec, Date.parse(occurrenceAt)) === currentDay
      const alreadyCharged = current.lastChargedAt !== null && (isDaily
        ? calendarDay(current.spec, Date.parse(current.lastChargedAt)) === currentDay : current.lastChargedAt >= occurrenceAt)
      const reader = this.ctx.get('aevoraActivityPage')
      const session = this.ctx.sessions.get(wake.sessionId)
      const unavailable = chatUnavailable || !await this.sourceAvailable(current)
      if (!reader || unavailable || !session || !today || alreadyCharged || current.pending || !this.canRead(row, session)) {
        const later = !unavailable && following
        const skipped: Row = { ...current, state: unavailable ? 'paused' : later ? 'active' : 'completed', nextAt: later || null,
          last: current.pending ? current.last : { at: new Date(now).toISOString(), outcome: 'cancelled',
            detail: unavailable ? 'unavailable' : !today ? 'missed' : 'resting' } }
        await rows.put(wake.sessionId, skipped)
        return nextDelivery(skipped)
      }
      const used = current.used + 1
      const pages = current.spec.research?.sources
      const seed = pages ? pages[current.used % pages.length] : useSeed(current) ? current.spec.url : undefined
      const reserved: Row = { ...current, used, nextAt: current.spec.limit === null || used < current.spec.limit ? following : null,
        seedAttempted: !!seed || current.seedAttempted === true, lastChargedAt: new Date(now).toISOString(),
        pending: occurrenceAt, last: { at: new Date(now).toISOString(), outcome: 'unknown', detail: 'dispatched' } }
      await rows.put(wake.sessionId, reserved)
      const controller = new AbortController()
      const deadline = research && reserved.spec.discovery?.endsAt
      const remaining = deadline ? Date.parse(deadline) - Date.now() : Infinity
      const timer = remaining <= 2_147_483_647 ? setTimeout(() => controller.abort(), Math.max(0, remaining)) : undefined
      const done = this.finishRead(wake, reserved, occurrenceAt, session, reader, seed, controller.signal)
        .catch((error: unknown) => this.ctx.logger.warn('Reading activity receipt unavailable', error))
        .finally(() => {
          clearTimeout(timer)
          if (this.running.get(row.id)?.controller === controller) this.running.delete(row.id)
        })
      this.running.set(row.id, { controller, done })
      return nextDelivery(reserved)
    }, research)
  }

  private canRead(row: Row, session: Session): boolean {
    const agent = this.ctx.agents.get(session.id)
    return !this.closing && isWithinWindow(row.spec, Date.now()) && this.ctx.aevoraCompanions.selected() === row.partnerId
      && this.ctx.aevoraCompanions.cardForChat(session)?.partnerId === row.partnerId && agent?.session === session
      && agent.status === 'idle' && !agent.inbox.nextStep.length && !agent.inbox.nextTurn.length
  }

  private requestShareCheck(): void {
    if (this.closing || !this.rows || this.ctx.profileContext.name !== 'desktop') return
    this.shareCheckRequested = true
    if (this.shareCheck) return
    this.shareCheck = Promise.resolve().then(async () => {
      while (this.shareCheckRequested && !this.closing) {
        this.shareCheckRequested = false
        const binding = this.ctx.aevoraCompanions.selectedChatBinding()
        const { sessionId } = binding
        for (const research of [false, true]) {
          const table = this.records(research)
          const row = table?.get(sessionId)
          if (row?.share?.state === 'unknown') await this.checkReopenedShare(binding, row)
          if (table?.get(sessionId)?.share?.state === 'waiting') await this.sharePending(sessionId, undefined, research)
        }
      }
    }).catch((error: unknown) => this.ctx.logger.warn('Reading share could not be confirmed', error))
      .finally(() => {
        delete this.shareCheck
        if (this.shareCheckRequested) this.requestShareCheck()
      })
  }

  private async checkReopenedShare(binding: Binding, row: Row) {
    const share = row.share
    if (this.ctx.profileContext.name !== 'desktop' || !share || !this.reopenedShares.delete(share.id)) return
    const outcome = await this.reviewShare(binding, row.revision, share.id, false, !!row.spec.research)
    if (outcome === 'ok') this.requestShareCheck()
  }

  private reviewShare(binding: Binding, revision: number, id: string, end: boolean, research: boolean): Promise<ResultKind> {
    return this.serialize(async rows => {
      const { sessionId, partnerId } = binding
      const row = rows.get(sessionId)
      const share = row?.share
      const selected = () => {
        if (this.closing) return false
        const current = this.ctx.aevoraCompanions.selectedChatBinding()
        return current.sessionId === sessionId && current.partnerId === partnerId
      }
      if (!row || row.partnerId !== partnerId || row.revision !== revision || share?.id !== id
        || share.state !== 'unknown' || !selected()) return 'conflict'
      if (end) {
        const ended = [...(row.ended ?? []), { ...share, endedAt: new Date().toISOString() }]
        await rows.put(sessionId, advanceShare({ ...row, ended }, { ...share, state: 'stopped' }))
        return 'ok'
      }
      const accessible = () => selected() && !!share.destination && !!this.boundTarget(share.destination)
      let outcome: Awaited<ReturnType<typeof verifyReadingShare>>
      try {
        outcome = await verifyReadingShare(this.ctx, sessionId, share, accessible)
      } catch (error) {
        this.ctx.logger.warn('Could not read or confirm the original reading share records', error)
        outcome = 'unavailable'
      }
      if (!selected()) return 'conflict'
      if (outcome !== 'verified') {
        if (share.problem !== outcome) await rows.put(sessionId, { ...row, share: { ...share, problem: outcome } })
        return 'unavailable'
      }
      await rows.put(sessionId, advanceShare(row, { ...share, state: 'shared' }))
      return 'ok'
    }, research)
  }

  private canShare(row: Row, session: Session): boolean {
    return !!row.spec.proactiveShare && (row.state === 'active' || row.state === 'completed') && this.canRead(row, session)
      && this.ctx.agents.list().every(agent => agent.status === 'idle' && !agent.inbox.nextTurn.length
        && !agent.inbox.nextStep.length && this.ctx.agents.turnBoundaryOf(agent.session).openTurnStartSeq === null)
  }

  private boundTarget(binding: PetBinding): (PetBinding & { sessionId: SessionId }) | undefined {
    const registry = this.ctx.get('workspaceRegistry')
    if (!registry || !binding.sessionId) return undefined
    const sessionId = SessionId(binding.sessionId)
    if (registry.archivedSessionIds.includes(sessionId)) return undefined
    const owners = binding.workspaceId
      ? [registry.get(brandString<WorkspaceId>(binding.workspaceId))]
      : registry.list().filter(workspace => workspace.sessionIds.includes(sessionId))
    const workspace = owners.length === 1 ? owners[0] : undefined
    return workspace?.sessionIds.includes(sessionId) ? { workspaceId: workspace.id, sessionId } : undefined
  }

  private async openShareTarget(id: SessionId): Promise<Session | undefined> {
    const live = this.ctx.sessions.get(id)
    if (live) return live.header.origin === 'subagent' ? undefined : live
    const resolved = await this.ctx.sessionController.resolveAgent(id)
    return 'agent' in resolved && resolved.agent.session.header.origin !== 'subagent' ? resolved.agent.session : undefined
  }

  private async confirmShareSession(session: Session): Promise<boolean> {
    try {
      return await this.ctx.sessions.flush(session)
    } catch (error) {
      this.ctx.logger.warn('Could not confirm the reading share in its recorded Session', error)
      return false
    }
  }

  private async sharePending(sessionId: SessionId, request?: ShareRequest, research = false): Promise<ShareOutcome> {
    if (!this.rows || this.closing) return 'waiting'
    const committed = await this.serialize(async rows => {
      const row = rows.get(sessionId)
      const session = this.ctx.sessions.get(sessionId)
      const share = row?.share
      const topic = row?.spec.discovery?.topic
      if (!row || !session || !topic || share?.state !== 'waiting' || !this.canShare(row, session)
        || (request && (request.signal.aborted || request.activityId !== row.id || request.revision !== row.revision
          || request.shareId !== share.id))) return
      const timing = shareTimingFor(session, topic)
      if (!request && (row.spec.research?.timing === 'on-request' || timing.mode === 'on-request' || !this.petBinding.proactive())) return
      const selection = this.petBinding.current()
      const destination = this.boundTarget(selection)
      if (!destination || (request?.binding && !samePetBinding(request.binding, selection))) return { kind: 'binding' as const }
      const attempt = { activityId: row.id, partnerId: row.partnerId, sourceSessionId: sessionId, topic,
        timingRevision: timing.revision, requested: request !== undefined }
      const uncertain: Row = { ...row, share: { ...share, destination, attempt, state: 'unknown' } }
      if (!await this.confirmShareSession(session)) {
        await rows.put(sessionId, uncertain)
        return { kind: 'unknown' as const }
      }
      const canWrite = () => {
        if ((!request && !this.petBinding.proactive()) || request?.signal.aborted || this.petBinding.current() !== selection
          || this.ctx.sessions.get(sessionId) !== session || !this.canShare(row, session)
          || shareTimingFor(session, topic).revision !== timing.revision) return false
        const latest = this.boundTarget(selection)
        return latest !== undefined && samePetBinding(latest, destination)
      }
      if (!canWrite()) return
      const reading = savedReading(session, share.readSeq)
      if (!reading || reading.activityId !== row.id || !isNewDiscovery(session, topic, reading)) {
        await rows.put(sessionId, advanceShare(row, { ...share, state: 'skipped' }))
        if (row.queued?.length) this.requestShareCheck()
        return
      }
      const owner = this.ctx.aevoraCompanions.cardForChat(session)
      if (!owner) return
      const target = await this.openShareTarget(destination.sessionId)
      if (!target) return { kind: 'binding' as const }
      const canDeliver = () => canWrite() && this.ctx.sessions.get(destination.sessionId) === target
      if (!canDeliver()) return
      const shortTopic = topic.length > 40 ? topic.slice(0, 39).toWellFormed() + '…' : topic
      const excerpt = reading.excerpt.length > 164 ? reading.excerpt.slice(0, 163).toWellFormed() + '…' : reading.excerpt
      const message = companionMessageSchema.parse({
        id: share.id, sessionId: target.id, speaker: owner.active.displayName,
        text: `我读到一段和「${shortTopic}」有关的内容，想和你聊聊。原文：「${excerpt}」`,
        reading: { partnerId: row.partnerId, topic, source: reading.source, excerpt: reading.excerpt, readAt: reading.readAt },
      })
      // Keep the exact destination available after a crash or an uncertain persistence result.
      await rows.put(sessionId, uncertain)
      if (!request && !this.petBinding.proactive()) {
        // Delivery has not begun. Restore the pending discovery under this same serialized write.
        await rows.put(sessionId, row)
        return
      }
      if (!canDeliver() || [session, target].some(chat => chat.snapshotEvents().some(event => {
        const record = chat.isOwnSeq(event.seq) ? pluginRecordOf(event) : undefined
        return record?.type === COMPANION_MESSAGE_RECORD && companionMessageSchema.safeParse(record.data).data?.id === share.id
      }))) return { kind: 'unknown' as const }
      appendPluginRecord(target, COMPANION_MESSAGE_RECORD, message)
      if (!await this.confirmShareSession(target)) return { kind: 'unknown' as const }
      appendPluginRecord(session, READING_SHARE, {
        messageId: share.id, readSeq: share.readSeq, topic, timingRevision: timing.revision, requested: request !== undefined,
        targetSessionId: target.id,
      })
      if (!await this.confirmShareSession(session)) return { kind: 'unknown' as const }
      const saved = advanceShare(row, { ...share, destination, state: 'shared' })
      await rows.put(sessionId, saved)
      return { kind: 'saved' as const, message, row: saved, canDeliver }
    }, research)
    if (!committed) return 'waiting'
    if (committed.kind === 'saved' && this.ctx.profileContext.name === 'desktop') {
      const { message, row, canDeliver } = committed
      const latest = this.records(research)?.get(sessionId)
      if (latest?.id === row.id && latest.revision === row.revision && latest.share?.id === row.share?.id && canDeliver() && this.petBinding.showBubble()) {
        const result = await offerToDesktop(message)
        if (result === 'unknown') this.ctx.logger.warn('Desktop presentation is uncertain. Read the saved message in the bound chat.')
      }
      if (row.share?.state === 'waiting') this.requestShareCheck()
    }
    return committed.kind
  }

  private async sharingAction({ agent, rawInput, commandId, signal }: CommandInvocation): Promise<CommandResult> {
    const caller = agent.session
    const currentScope = () => {
      if (this.closing || signal.aborted || principalOf(this.ctx.invocation) || this.ctx.profileContext.name !== 'desktop'
        || this.ctx.sessions.get(caller.id) !== caller) return undefined
      const partner = this.ctx.aevoraCompanions.selectedChatBinding()
      const session = this.ctx.sessions.get(partner.sessionId)
      const row = this.rows?.get(partner.sessionId)
      const topic = row?.spec.discovery?.topic
      if (!session || !row || !topic || row.partnerId !== partner.partnerId || !row.spec.proactiveShare
        || row.state === 'revoked' || this.ctx.aevoraCompanions.cardForChat(session)?.partnerId !== row.partnerId) return undefined
      const binding = caller === session ? undefined : this.petBinding.current()
      if (binding && this.boundTarget(binding)?.sessionId !== caller.id) return undefined
      return { session, row, topic, binding }
    }
    const scope = currentScope()
    if (!scope) return { kind: 'error', text: '请在桌宠绑定会话或原伙伴聊天里操作。' }
    const { session, row, topic, binding } = scope
    const action = rawInput.trim()
    if (action === 'now') {
      if (row.share?.state === 'unknown') return { kind: 'error', text: '上一次分享结果待核对。请在「伙伴 → 伙伴日记 → 阅读安排」中核对保存结果。' }
      if (row.share?.state !== 'waiting') return { kind: 'success', text: '暂时没有可以分享的发现，或当前仍在工作。' }
      const result = await this.sharePending(session.id, { activityId: row.id, revision: row.revision, shareId: row.share.id,
        signal, ...(binding && { binding }) })
      if (result === 'unknown') return { kind: 'error', text: '分享保存未确认。请在「伙伴 → 伙伴日记 → 阅读安排」中核对保存结果。' }
      if (result === 'binding') return { kind: 'error', text: '桌宠绑定会话不可用。请检查工作区与会话绑定，发现将保留待发。' }
      return { kind: 'success', text: result === 'saved' ? '发现已保存到桌宠绑定会话。' : '暂时没有可以分享的发现，或当前仍在工作。' }
    }
    if (!action) {
      const timing = shareTimingFor(session, topic)
      const mode = timing.mode === 'after-work' ? '工作空闲后自动分享' : '等我主动询问'
      return { kind: 'success', text: [
        `「${topic}」分享时机 · ${mode} · 修订 ${timing.revision}`,
        '查看待分享发现：/aevora-reading-share now',
        '以后空闲时分享：/aevora-reading-share timing after-work',
        '以后等我问起：/aevora-reading-share timing on-request',
        '撤回时机偏好：/aevora-reading-share timing reset',
        '评价最近一次分享：/aevora-reading-share feedback useful early 内容值得聊，但来早了',
        '内容可选 useful 或 skip。时机可选 good 或 early。',
      ].join('\n') }
    }
    const feedback = /^feedback\s+(useful|skip)\s+(good|early)(?:\s+(.{1,300}))?$/su.exec(action)
    return this.serialize(async () => {
      const latest = currentScope()
      if (!latest || latest.session !== session || latest.topic !== topic || latest.binding !== binding) {
        return { kind: 'error', text: '伙伴、阅读主题或桌宠绑定已改变。' }
      }
      const choice = /^timing\s+(after-work|on-request|reset)$/u.exec(action)?.[1]
      if (choice) {
        const revision = shareTimingFor(session, topic).revision + 1
        const timing = readingShareTiming.parse({ topic, revision, mode: choice === 'reset' ? null : choice, commandId })
        appendPluginRecord(session, READING_SHARE_TIMING, timing)
        if (!await this.ctx.sessions.flush(session)) return { kind: 'error', text: '时机偏好尚未确认保存。' }
        this.requestShareCheck()
        return { kind: 'success', text: choice === 'reset' ? `已撤回时机偏好，恢复工作空闲后分享 · 修订 ${revision}`
          : `已保存分享时机 · ${choice === 'after-work' ? '工作空闲后自动分享' : '等我主动询问'} · 修订 ${revision}` }
      }
      const share = feedback && lastReadingShare(session, topic, binding && caller.id)
      if (!feedback || !share) return { kind: 'error', text: '请核对指令及这个话题最近一次分享。' }
      const rating = readingShareFeedback.parse({ messageId: share.messageId, content: feedback[1],
        timing: feedback[2], ...(feedback[3] !== undefined && { note: feedback[3] }), commandId })
      appendPluginRecord(session, READING_SHARE_FEEDBACK, rating)
      if (!await this.ctx.sessions.flush(session)) return { kind: 'error', text: '分享反馈尚未确认保存。' }
      return { kind: 'success', text: '已记录这次分享的内容与时机评价。可用 timing 单独确认以后沿用的时机。' }
    })
  }

  private async finishRead(wake: HostScheduleWake, row: Row, occurrence: string, session: Session,
    reader: Context['aevoraActivityPage'], seed: string | undefined, signal: AbortSignal): Promise<void> {
    const research = row.spec.research
    let page: Awaited<ReturnType<typeof reader.read>> | undefined
    let target = seed
    let failure = target ? 'page' : 'search'
    const startedAfterSeq = session.snapshotEvents().at(-1)?.seq ?? 0
    const currentGrant = () => {
      const active = this.records(!!research)?.get(wake.sessionId)
      return !signal.aborted && active?.id === row.id && active.revision === row.revision && active.state === 'active'
        && active.pending === occurrence && this.canRead(row, session) && this.ctx.get('aevoraActivityPage') === reader
        && ((row.spec.discovery?.intervalMinutes ?? 1440) !== 1440
          || calendarDay(row.spec, Date.parse(occurrence)) === calendarDay(row.spec, Date.now()))
    }
    if (currentGrant()) {
      try {
        if (!target && !research && row.spec.discovery) {
          const query = row.spec.discovery.topic || (row.spec.url ? new URL(row.spec.url).hostname : DEFAULT_READING_TOPIC)
          const web = this.ctx.get('web')
          if (web) {
            const result = await web.search({ query, maxResults: 5 }, signal, { sessionId: session.id, callId: null, queryIndex: 0 })
            if (currentGrant()) target = discoveredPage(row, session, reader, result.sources)
          }
        }
        if (target && currentGrant() && reader.availableFor(target)) {
          failure = 'page'
          page = research ? await reader.read(target, signal, 'research') : await reader.read(target, signal)
        }
      } catch (error) {
        if (failure === 'search' && error instanceof Error && 'code' in error
          && typeof error.code === 'string' && unavailableSearchCodes.has(error.code)) failure = 'unavailable'
        if (!signal.aborted) this.ctx.logger.info('Scheduled reading attempt failed', error instanceof Error ? error.name : failure)
      }
    }
    const readAt = new Date().toISOString()
    await this.serialize(async rows => {
      const current = rows.get(wake.sessionId)
      if (current?.id !== row.id || current.revision !== row.revision || current.pending !== occurrence) return
      let outcome: NonNullable<Row['last']> = { at: readAt, outcome: 'failed', detail: failure, ...(target && { source: target }) }
      const updated = { ...current }
      if (!currentGrant()) outcome = { at: readAt, outcome: 'cancelled', detail: 'changed' }
      else if (page && page.source === target && page.excerpt.trim()) {
        try {
          const topic = current.spec.discovery?.topic
          const passage = research && topic ? researchPassage(page.excerpt, topic, research) : { excerpt: page.excerpt }
          const reading = { activityId: row.id, occurrence, startedAfterSeq, readAt, source: page.source, ...passage }
          const last = research && researchStudies(session.snapshotEvents().filter(event => session.isOwnSeq(event.seq)))
            .find(study => study.id === row.id)?.evidence.findLast(item => item.source === reading.source)
          const unchanged = last && passageKey(last.excerpt) === passageKey(reading.excerpt)
            && last.matched === ('research' in passage && passage.research.matched)
          const readSeq = unchanged ? undefined : await saveActivityReading(this.ctx, session, reading)
          outcome = { at: readAt, outcome: 'read', detail: passage.excerpt, source: page.source }
          if (readSeq !== undefined && current.spec.proactiveShare && topic && currentGrant()) {
            retainDiscovery(updated, session, readSeq, topic)
          }
        } catch (error) {
          outcome = { at: readAt, outcome: 'unknown', detail: 'receipt' }
          this.ctx.logger.warn('Could not confirm reading in the partner Session', error)
        }
      }
      const state = current.state === 'active' && !current.nextAt ? 'completed'
        : outcome.detail === 'unavailable' && outcome.outcome === 'failed' ? 'paused' : current.state
      await rows.put(wake.sessionId, { ...updated, pending: null, last: outcome, state })
    }, !!research)
    this.requestShareCheck()
  }
}
