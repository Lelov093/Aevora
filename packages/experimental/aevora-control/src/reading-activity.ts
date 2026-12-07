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
import { petBindingSchema, samePetBinding, type PetBinding } from './pet-binding.ts'
import {
  isNewDiscovery, lastReadingShare, READING_SHARE, READING_SHARE_FEEDBACK, READING_SHARE_TIMING,
  readingShareFeedback, readingShareTiming, savedReading, shareTimingFor,
} from './reading-share.ts'
import { DEFAULT_READING_TOPIC } from './reading-activity-types.ts'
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
  share: z.object({
    id: z.uuid(), readSeq: z.int().positive(), state: z.enum(['waiting', 'shared', 'skipped', 'stopped', 'unknown']),
    destination: petBindingSchema.optional(),
  }).optional(),
})
type Row = z.infer<typeof rowSchema>
type ResultKind = ReadingActivityResult['kind']
type Table = KvTable<SessionId, Row>
type Binding = ReturnType<Context['aevoraCompanions']['selectedChatBinding']>
type ActiveRead = { controller: AbortController; done: Promise<void> }
type ShareRequest = { activityId: string; revision: number; signal: AbortSignal; binding?: PetBinding }
type ShareOutcome = 'saved' | 'waiting' | 'binding' | 'unknown'

interface PetBindingSource {
  current(): PetBinding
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

function view({ id, revision, spec, used, state, nextAt, last, share }: Row): ReadingActivityView {
  const end = endsAt(spec)
  const expired = state !== 'revoked' && end !== null && Date.now() >= Date.parse(end)
  return { id, revision, spec: { url: spec.url, limit: spec.limit, firstRunAt: spec.firstRunAt, timeZone: spec.timeZone,
    ...spec.discovery && { discovery: spec.discovery }, ...spec.proactiveShare && { proactiveShare: true } },
    used, endsAt: end, state: expired ? 'completed' : state, nextAt: expired ? null : nextAt,
    ...(share && { shareState: expired && share.state === 'waiting' ? 'stopped' : share.state }),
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

/** Charges one authorized opportunity before a scheduled search or page read in the partner's chat. */
export class ReadingActivities extends TypertRemoteService {
  static inject = ['profileContext', 'storageDomain', 'schedule', 'aevoraCompanions', 'agents', 'sessions']
  private rows?: Table
  private writes = Promise.resolve()
  private readonly running = new Map<string, ActiveRead>()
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
    const domain = await this.ctx.storageDomain.open(defineDomain({
      name: 'aevora_reading_activities_' + key, version: 1,
      tables: { activities: domainTable<SessionId, Row>(rowSchema) },
    }))
    const rows = domain.table('activities')
    this.rows = rows
    yield async () => {
      this.closing = true
      for (const run of this.running.values()) run.controller.abort()
      await Promise.allSettled([...this.running.values()].map(run => run.done))
      await this.writes
      await this.shareCheck
      delete this.rows
      await domain.close()
    }
    for (const [id, row] of rows.entries()) {
      const wake = pendingWake(row, id)
      const native = wake && this.ctx.schedule.getHostWakeState(wake, receiver)
      const interrupted = row.state === 'active' && row.nextAt !== null && native !== 'armed'
      if (row.pending || interrupted) {
        await rows.put(id, { ...row, pending: null,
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

  private serialize<T>(operation: (rows: Table) => Promise<T>): Promise<T> {
    const result = this.writes.then(() => {
      if (!this.rows) throw new Error('Reading activity storage is unavailable')
      return operation(this.rows)
    })
    this.writes = result.then(() => {}, () => {})
    return result
  }

  /** @returns The current card's effective settings, charged attempts and latest read outcome. */
  @Remote
  async read(): Promise<ReadingActivitySnapshot> {
    const binding = this.ctx.aevoraCompanions.selectedChatBinding()
    if (!this.rows || this.closing) throw new Error('Reading activity storage is unavailable')
    const row = this.rows.get(binding.sessionId)
    return { ...binding, readerAvailable: !!this.ctx.get('aevoraActivityPage'), searchAvailable: await this.searchAvailable(),
      sharingAvailable: this.ctx.profileContext.name === 'desktop',
      shareBindingReady: this.boundTarget(this.petBinding.current()) !== undefined,
      activity: row?.partnerId === binding.partnerId ? view(row) : null }
  }

  /**
   * Apply an explicit settings edit against the displayed Session and grant revision.
   * @param request - Selected Session, expected revision, requested action and the replacement reading limits.
   * @returns The effective state, including the winning revision after a conflict.
   */
  @Remote
  async change(request: ReadingActivityChange): Promise<ReadingActivityResult> {
    const binding = this.ctx.aevoraCompanions.selectedChatBinding()
    const result = async (kind: ResultKind): Promise<ReadingActivityResult> => ({ kind, snapshot: await this.read() })
    const prior = this.rows?.get(binding.sessionId)
    if (!this.matches(request, binding, prior)) return result('conflict')
    const editing = prior !== undefined && (prior.state === 'active' || prior.state === 'paused') && isWithinWindow(prior.spec, Date.now())
    let replacement: Row
    if (request.action === 'save') {
      const parsed = specSchema.safeParse(request.spec)
      if (!parsed.success || Date.parse(parsed.data.firstRunAt) <= Date.now()
        || (parsed.data.proactiveShare && this.ctx.profileContext.name !== 'desktop')
        || (editing && parsed.data.limit !== null && parsed.data.limit <= prior.used)) return result('invalid')
      const spec = { ...parsed.data, url: parsed.data.url ? new URL(parsed.data.url).href : '' }
      const sameSeed = editing && prior.spec.url === spec.url
      const sameSource = sameSeed && prior.spec.discovery?.topic === spec.discovery?.topic
      replacement = {
        id: editing ? prior.id : randomUUID(), partnerId: binding.partnerId, revision: request.expectedRevision + 1,
        spec, state: editing ? prior.state : 'active', used: editing ? prior.used : 0,
        nextAt: spec.firstRunAt, last: sameSource ? prior.last : null,
        seedAttempted: sameSeed && (prior.seedAttempted ?? prior.used > 0),
        lastChargedAt: editing ? prior.lastChargedAt : null, wake: null, pending: null,
      }
    } else {
      const pendingShare = prior?.share?.state === 'waiting' && prior.state === 'completed'
      if (!prior || (!editing && !(pendingShare && (request.action === 'pause' || request.action === 'revoke')))
        || request.spec !== undefined) return result('invalid')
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
    if (replacement.state === 'active' && !await this.sourceAvailable(replacement)) return result('unavailable')
    const commit = (wake?: HostScheduleWake) => this.serialize(async rows => {
      const current = rows.get(binding.sessionId)
      if (!this.matches(request, binding, current)) throw new ActivityConflict()
      if (current && (request.action === 'pause' || request.action === 'revoke')) {
        replacement.used = current.used
        replacement.seedAttempted = current.seedAttempted ?? current.used > 0
        replacement.lastChargedAt = current.lastChargedAt
        replacement.nextAt = request.action === 'pause' ? current.nextAt : null
        if (request.action === 'pause' && current.state === 'completed') replacement.state = 'completed'
      } else if (current?.used !== prior?.used || current?.pending !== prior?.pending) throw new ActivityConflict()
      if (current?.pending) {
        this.running.get(current.id)?.controller.abort()
        if (current.id === replacement.id && current.spec.url === replacement.spec.url) {
          replacement.last = { at: new Date().toISOString(), outcome: 'cancelled', detail: 'changed' }
        }
      } else if (editing && current && replacement.spec.url === current.spec.url
        && replacement.spec.discovery?.topic === current.spec.discovery?.topic) {
        replacement.last = current.last
      }
      if (wake) replacement.wake = { id: wake.scheduleId, at: wake.scheduledAt }
      if (current?.share?.state === 'waiting') replacement.share = { ...current.share, state: 'stopped' }
      else if (current?.share && current.id === replacement.id) replacement.share = current.share
      await rows.put(binding.sessionId, replacement)
    })
    try {
      if (replacement.state === 'active' && replacement.nextAt) {
        await this.ctx.schedule.createHostWake(binding.sessionId, { receiver, reference: replacement.id, title, at: replacement.nextAt }, commit)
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
      })
      throw error
    }
    if (prior?.wake) await this.ctx.schedule.delete({ sessionId: binding.sessionId, id: ScheduleId(prior.wake.id) })
    return result('ok')
  }

  private matches(request: ReadingActivityChange, binding: Binding, row: Row | undefined): boolean {
    return !this.closing && request.sessionId === binding.sessionId && this.ctx.aevoraCompanions.selected() === binding.partnerId
      && (row === undefined || row.partnerId === binding.partnerId) && request.expectedRevision === (row?.revision ?? 0)
  }

  private async searchAvailable(): Promise<boolean> {
    const web = this.ctx.get('web')
    return !!web && await web.searchReady()
  }

  private async sourceAvailable(row: Row): Promise<boolean> {
    const reader = this.ctx.get('aevoraActivityPage')
    return !!reader && (useSeed(row) ? reader.availableFor(row.spec.url) : await this.searchAvailable())
  }

  private async onWake(wake: HostScheduleWake): Promise<HostScheduleDeferral | void> {
    const row = this.rows?.get(wake.sessionId)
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
      const seed = useSeed(current) ? current.spec.url : undefined
      const reserved: Row = { ...current, used, nextAt: current.spec.limit === null || used < current.spec.limit ? following : null,
        seedAttempted: !!seed || current.seedAttempted === true, lastChargedAt: new Date(now).toISOString(),
        pending: occurrenceAt, last: { at: new Date(now).toISOString(), outcome: 'unknown', detail: 'dispatched' } }
      await rows.put(wake.sessionId, reserved)
      const controller = new AbortController()
      const done = this.finishRead(wake, reserved, occurrenceAt, session, reader, seed, controller.signal)
        .catch((error: unknown) => this.ctx.logger.warn('Reading activity receipt unavailable', error))
        .finally(() => { if (this.running.get(row.id)?.controller === controller) this.running.delete(row.id) })
      this.running.set(row.id, { controller, done })
      return nextDelivery(reserved)
    })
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
        const { sessionId } = this.ctx.aevoraCompanions.selectedChatBinding()
        if (this.rows?.get(sessionId)?.share?.state === 'waiting') await this.sharePending(sessionId)
      }
    }).catch((error: unknown) => this.ctx.logger.warn('Reading share could not be confirmed', error))
      .finally(() => {
        delete this.shareCheck
        if (this.shareCheckRequested) this.requestShareCheck()
      })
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
    const resolved = await this.ctx.get('sessionController')?.resolveAgent(id)
    return resolved && 'agent' in resolved ? resolved.agent.session : undefined
  }

  private async confirmShareSession(session: Session): Promise<boolean> {
    try {
      return await this.ctx.sessions.flush(session)
    } catch (error) {
      this.ctx.logger.warn('Could not confirm the reading share in its recorded Session', error)
      return false
    }
  }

  private async sharePending(sessionId: SessionId, request?: ShareRequest): Promise<ShareOutcome> {
    if (!this.rows || this.closing) return 'waiting'
    const committed = await this.serialize(async rows => {
      const row = rows.get(sessionId)
      const session = this.ctx.sessions.get(sessionId)
      const share = row?.share
      const topic = row?.spec.discovery?.topic
      if (!row || !session || !topic || share?.state !== 'waiting' || !this.canShare(row, session)
        || (request && (request.signal.aborted || request.activityId !== row.id || request.revision !== row.revision))) return
      const timing = shareTimingFor(session, topic)
      if (!request && timing.mode === 'on-request') return
      const selection = this.petBinding.current()
      const destination = this.boundTarget(selection)
      if (!destination || (request?.binding && !samePetBinding(request.binding, selection))) return { kind: 'binding' as const }
      if (!await this.confirmShareSession(session)) {
        await rows.put(sessionId, { ...row, share: { ...share, state: 'unknown' } })
        return { kind: 'unknown' as const }
      }
      const canWrite = () => {
        if (request?.signal.aborted || this.petBinding.current() !== selection
          || this.ctx.sessions.get(sessionId) !== session || !this.canShare(row, session)) return false
        const latest = this.boundTarget(selection)
        return latest !== undefined && samePetBinding(latest, destination)
      }
      if (!canWrite()) return
      const existing = session.snapshotEvents().some(event => {
        const record = session.isOwnSeq(event.seq) ? pluginRecordOf(event) : undefined
        return record?.type === COMPANION_MESSAGE_RECORD && companionMessageSchema.safeParse(record.data).data?.id === share.id
      })
      if (existing) {
        await rows.put(sessionId, { ...row, share: { ...share, state: 'shared' } })
        return { kind: 'saved' as const }
      }
      const reading = savedReading(session, share.readSeq)
      if (!reading || reading.activityId !== row.id || !isNewDiscovery(session, topic, reading)) {
        await rows.put(sessionId, { ...row, share: { ...share, state: 'skipped' } })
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
      await rows.put(sessionId, { ...row, share: { ...share, destination, state: 'unknown' } })
      if (!canDeliver()) {
        await rows.put(sessionId, row)
        return
      }
      appendPluginRecord(target, COMPANION_MESSAGE_RECORD, message)
      if (!await this.confirmShareSession(target)) return { kind: 'unknown' as const }
      appendPluginRecord(session, READING_SHARE, {
        messageId: share.id, readSeq: share.readSeq, topic, timingRevision: timing.revision, requested: request !== undefined,
        targetSessionId: target.id,
      })
      if (!await this.confirmShareSession(session)) return { kind: 'unknown' as const }
      await rows.put(sessionId, { ...row, share: { ...share, destination, state: 'shared' } })
      return { kind: 'saved' as const, message, row, canDeliver, timing, topic, session }
    })
    if (!committed) return 'waiting'
    if (committed.kind === 'saved' && committed.message && this.ctx.profileContext.name === 'desktop') {
      const { message, row, canDeliver, timing, topic, session } = committed
      const latest = this.rows?.get(sessionId)
      if (latest?.id === row.id && latest.revision === row.revision && latest.share?.id === message.id
        && shareTimingFor(session, topic).revision === timing.revision && canDeliver()) {
        const result = await offerToDesktop(message)
        if (result === 'unknown') this.ctx.logger.warn('Desktop presentation is uncertain. Read the saved message in the bound chat.')
      }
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
      if (row.share?.state === 'unknown') return { kind: 'error', text: '上一次分享结果待核对。请先查看派发时的收件会话。' }
      const result = await this.sharePending(session.id, { activityId: row.id, revision: row.revision, signal, ...(binding && { binding }) })
      if (result === 'unknown') return { kind: 'error', text: '分享保存未确认。请先查看派发时的收件会话。' }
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
    let page: Awaited<ReturnType<typeof reader.read>> | undefined
    let target = seed
    let failure = target ? 'page' : 'search'
    const startedAfterSeq = session.snapshotEvents().at(-1)?.seq ?? 0
    const currentGrant = () => {
      const active = this.rows?.get(wake.sessionId)
      return !signal.aborted && active?.id === row.id && active.revision === row.revision && active.state === 'active'
        && active.pending === occurrence && this.canRead(row, session) && this.ctx.get('aevoraActivityPage') === reader
        && ((row.spec.discovery?.intervalMinutes ?? 1440) !== 1440
          || calendarDay(row.spec, Date.parse(occurrence)) === calendarDay(row.spec, Date.now()))
    }
    if (currentGrant()) {
      try {
        if (!target && row.spec.discovery) {
          const query = row.spec.discovery.topic || (row.spec.url ? new URL(row.spec.url).hostname : DEFAULT_READING_TOPIC)
          const web = this.ctx.get('web')
          if (web) {
            const result = await web.search({ query, maxResults: 5 }, signal)
            if (currentGrant()) target = discoveredPage(row, session, reader, result.sources)
          }
        }
        if (target && currentGrant() && reader.availableFor(target)) {
          failure = 'page'
          page = await reader.read(target, signal)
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
      let share = current.share
      if (!currentGrant()) outcome = { at: readAt, outcome: 'cancelled', detail: 'changed' }
      else if (page && page.source === target && page.excerpt.trim()) {
        try {
          const readSeq = await saveActivityReading(this.ctx, session, { activityId: row.id, occurrence, startedAfterSeq, readAt, ...page })
          outcome = { at: readAt, outcome: 'read', detail: page.excerpt, source: page.source }
          const topic = current.spec.discovery?.topic
          if (current.spec.proactiveShare && topic && share?.state !== 'unknown') {
            const candidate = { id: randomUUID(), readSeq }
            const discovery = savedReading(session, readSeq)
            if (discovery && isNewDiscovery(session, topic, discovery)) share = { ...candidate, state: 'waiting' }
            else if (share?.state !== 'waiting') share = { ...candidate, state: 'skipped' }
          }
        } catch (error) {
          outcome = { at: readAt, outcome: 'unknown', detail: 'receipt' }
          this.ctx.logger.warn('Could not confirm reading in the partner Session', error)
        }
      }
      const state = current.state === 'active' && !current.nextAt ? 'completed'
        : outcome.detail === 'unavailable' && outcome.outcome === 'failed' ? 'paused' : current.state
      await rows.put(wake.sessionId, { ...current, pending: null, last: outcome, state, ...share && { share } })
    })
    this.requestShareCheck()
  }
}
