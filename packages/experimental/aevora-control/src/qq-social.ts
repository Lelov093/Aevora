/** QQ Bot participation in authorized private chats and groups. */
import { randomBytes } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import { foldSessionTitle } from '@deepseek-ai/dsh-session-title'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { Service, type Context } from '@deepseek-ai/cordis'
import { createSystemMessage, createUserMessage, type Message, type LlmCallConfig } from '@deepseek-ai/dsh-llm'
import { appendPluginRecord, SessionId, SessionSeq, type Session } from '@deepseek-ai/dsh-session'
import { defineDomain, domainTable, type KvTable } from '@deepseek-ai/dsh-storage-domain'
import { principalOf, Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-workspace'
import { z } from 'zod'
import Schema from '@deepseek-ai/schemastery'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { QQ_AUDIENCE_MESSAGE, audienceEvidence, audienceProjection, qqAudienceMessageOf, sourceRef, type QqAudience, type QqSourceRef, type QqEvidenceState } from './qq-audience.ts'
import { QQ_REVIEW_REQUEST, QQ_REVIEW_RESULT, citedAnswer, reviewHistory } from './qq-review.ts'
import { runAudienceTurn } from './qq-audience-turn.ts'
import { groupActions, groupReplyText, localQqQuote, matchesQqTopic, missingGroupQuote, qqAudiencePrompt, qqHistoryLine } from './qq-context.ts'
import { connectQq, type QqIncoming, type QqGroupReply, type QqMediaAddress, type QqOwnerMediaUpload } from './qq-connection.ts'
import { qqAccountSchema, qqCredential, saveQqAccount, type QqAccount as Account } from './qq-account.ts'
import { qqDigest as digest, qqRuleKey as ruleKey, qqInboxSummary, qqSeen, reconcileQqInbox, reserveQqInput, sameQqAddress, type QqSeen } from './qq-inbox.ts'
import { QqImageError, qqOwnerFaceText } from './qq-inbound-media.ts'
import { ownerAttachmentLabel, prepareOwnerAttachments, type QqReceiveLimits } from './qq-owner-receive.ts'
import type { QqRule, QqRuleChange, QqSessionChoice, QqSocialState, QqReviewTarget, QqReviewQuery, QqReviewPage, QqReviewAnswer, QqReviewSource, QqReviewRow } from './qq-social-types.ts'
import { QQ_OWNER_MESSAGE, type QqOwnerMessage } from './qq-owner-record.ts'
import { QQ_OWNER_IMAGE_DELIVERY, qqOwnerImageRequest, type QqOwnerImageChoice, type QqOwnerImageDelivery,
  type QqOwnerImageRequest, type QqOwnerImageResult } from './qq-owner-image-record.ts'
import { qqOwnerImages, type QqOwnerImages } from './qq-owner-image.ts'
import { QqOwnerMediaTurns, type QqMediaRoute, type QqMediaWork } from './qq-owner-media.ts'
import { QQ_OWNER_MEDIA_DELIVERY, type QqMediaActionId, type QqMediaBinding, type QqMediaOutcome,
  type QqMediaRejection, type QqOwnerMediaDelivery } from './qq-owner-media-record.ts'
import { QqMediaRefusal, qqMediaFileType, readQqMedia } from './qq-media-content.ts'

const peer = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u)
const turnControls = z.object({
  maxTokens: z.int().positive().exactOptional(), maxCalls: z.int().positive().exactOptional(),
  reasoningEffort: z.string().trim().min(1).max(64).exactOptional(),
}).strict()
const options = z.object({ kind: z.enum(['private', 'group']), peer, controls: turnControls.exactOptional(), label: z.string().trim().min(1).max(64),
  topic: z.string().trim().max(180), allTopics: z.boolean().optional(), minutes: z.int().min(0).max(1440), active: z.boolean() })
const ruleSchema = options.extend({ partner: z.string(), appId: z.string(), epoch: z.int(), revision: z.int(),
  pendingEvent: z.string().optional(), provider: z.string(), model: z.string(), since: z.number(), lastAt: z.number(), last: z.string(), receipt: z.string(),
  history: z.array(qqHistoryLine), sessionTarget: z.string().optional(), previousTargets: z.array(z.string()).optional(), generation: z.int().optional(), ownerSession: z.string().optional(), ownerTitle: z.string().optional() })
type Rule = z.infer<typeof ruleSchema>
type Tables = { account: KvTable<string, Account>; rules: KvTable<string, Rule>; seen: KvTable<string, QqSeen> }
const emptyAccount: Account = { partner: '', appId: '', enabled: false, revision: 0 }
const resultSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('reply'), text: z.string().trim().min(1) }),
  z.object({ action: z.literal('skip') }), z.object({ action: z.literal('wait') }),
])
const requestRecord = 'plugin:aevora-control/qq-request'
const outcomeRecord = 'plugin:aevora-control/qq-outcome'

type QqTransmission = { outcome: Exclude<QqMediaOutcome, { status: 'pending' }>; uploadReceipt?: string }

function mediaBinding(rule: Rule, ownerSession: SessionId): QqMediaBinding {
  return { partner: rule.partner, appId: rule.appId, peer: rule.peer, accountRevision: rule.epoch, revision: rule.revision, ownerSession }
}

async function transmitOwnerMedia(upload: QqOwnerMediaUpload, peer: string, verify: () => void,
  read: () => Promise<Uint8Array>, address?: QqMediaAddress): Promise<QqTransmission> {
  let uploadReceipt: string | undefined, dispatched = false
  let failure: QqMediaRejection = 'source-unavailable'
  let outcome: QqTransmission['outcome']
  try {
    verify()
    const data = await read()
    verify()
    failure = 'platform-rejected'
    const pending = await upload(peer, data, address)
    uploadReceipt = pending.fileId
    const result = await pending.dispatch(() => { verify(); dispatched = true })
    outcome = result.status === 'sent' ? result : result.status === 'failed'
      ? { status: 'failed', reason: 'platform-rejected' } : { status: 'unknown' }
  } catch (error) {
    outcome = dispatched ? { status: 'unknown' }
      : { status: 'failed', reason: error instanceof QqMediaRefusal ? error.reason : failure }
  }
  return { outcome, ...(uploadReceipt && { uploadReceipt }) }
}

const mediaIssue: Partial<Record<QqMediaRejection, string>> = {
  'no-result': '这次没有可发送的最终文件。', 'turn-incomplete': '任务还没有成功结束。', 'limit': '本次媒体超出了 QQ 的数量或大小限制。',
  'voice-unavailable': '当前语音合成没有成功，请检查伙伴的语音设置。', 'media-invalid': 'QQ 媒体格式或内容不符合发送要求。',
  'platform-rejected': 'QQ 没有接受这项媒体。', 'file-unavailable': '当前 QQ Bot 未能发送这个文件，原件仍在会话里。',
}

function describeMediaIssues(outcomes: readonly QqMediaOutcome[]): string {
  const issues = new Set(outcomes.flatMap(outcome => outcome.status === 'unknown' ? ['有一项媒体的送达还待确认，请先查看 QQ。']
    : outcome.status === 'failed' ? [mediaIssue[outcome.reason] ?? '有一项媒体未发出，请查看原会话的发送记录。'] : []))
  return [...issues].join('')
}
declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    'plugin:aevora-control/qq-attempt': { requestSeq: number; text?: string }
    'plugin:aevora-control/qq-request': { messages?: Message[]; config?: LlmCallConfig; sources?: QqSourceRef[]; key: string; provider: string; model: string; input: string; maxTokens?: number; appId: string; kind: 'private' | 'group'; peer: string; sender: string; messageId: string; revision: number; effort: string }
    'plugin:aevora-control/qq-outcome': { key: string; outcome: string; text: string; receipt: string }
  }
}
declare module '@deepseek-ai/cordis' { interface Context { aevoraQqSocial: QqSocial } }

/** One official gateway per Profile, with separately revocable grants for each audience. */
export class QqSocial extends TypertRemoteService {
  static inject = ['credentials', 'profileContext', 'storageDomain', 'llm', 'sessionController', 'sessionPersistence', 'sessions', 'aevoraCompanions', 'aevoraQqOwnerDialogue', 'workspaceRegistry', 'sessionProjections', 'agents', 'tools']
  static Config = Schema.object({
    historyMessages: Schema.natural().min(6).max(256).default(64),
    imageDownloadTimeoutMs: Schema.natural().min(1).max(2 ** 31 - 1).default(20_000)
      .description('Deadline for admitting the images in one owner QQ message, in milliseconds.'),
    mediaTimeoutMs: Schema.natural().min(1_000).max(120_000).default(55_000),
    mediaBytes: Schema.natural().min(1024).max(32 * 1024 * 1024).default(16 * 1024 * 1024),
    mediaItems: Schema.natural().min(1).max(16).default(6),
    mediaSeconds: Schema.natural().min(1).max(120).default(45),
    mediaTextChars: Schema.natural().min(256).max(30_000).default(8_000),
  })
  private evidence!: ProjectionHandle<QqEvidenceState>
  private ownerImages!: ProjectionHandle<QqOwnerImages>
  private tables?: Tables
  private tail = Promise.resolve()
  private gateway?: AbortController
  private lifetime = Promise.resolve()
  private status: QqSocialState['status'] = 'off'
  private readonly runs = new Map<string, Set<AbortController>>()
  private readonly sending = new Set<AbortController>()
  private readonly jobs = new Set<Promise<void>>()
  private readonly ownerInputs = new Map<string, Promise<void>>()
  private readonly reviewRuns = new Map<string, Set<AbortController>>()
  private connectionGeneration = 0
  private groupReply: QqGroupReply | undefined
  private uploadOwnerMedia: QqOwnerMediaUpload | undefined
  private ownerMedia!: QqOwnerMediaTurns
  private closing = false
  private pairing: QqSocialState['pairing'] = null

  constructor(ctx: Context, private readonly contextLimits: QqReceiveLimits & { historyMessages: number }) { super(ctx, 'aevoraQqSocial') }

  protected async *[Service.init]() {
    this.evidence = await this.ctx.sessionProjections.register(audienceProjection(this.contextLimits.historyMessages))
    this.ownerImages = await this.ctx.sessionProjections.register(qqOwnerImages)
    const domain = await this.ctx.storageDomain.open(defineDomain({
      name: 'aevora_qq_' + digest(this.ctx.profileContext.dir), version: 1,
      tables: { account: domainTable<string, Account>(qqAccountSchema), rules: domainTable<string, Rule>(ruleSchema),
        seen: domainTable<string, QqSeen>(qqSeen) },
    }))
    this.tables = { account: domain.table('account'), rules: domain.table('rules'), seen: domain.table('seen') }
    yield async () => {
      this.closing = true
      this.ownerMedia?.stop()
      this.stop()
      await Promise.allSettled([this.tail, this.lifetime, ...this.jobs])
      delete this.tables
      await domain.close()
    }
    await this.serialized(async db => {
      await reconcileQqInbox(this.ctx, db.seen)
      for (const [key, rule] of db.rules.entries()) {
        if (rule.last === 'considering') await db.rules.put(key, { ...rule, last: 'unknown' })
      }
    })
    this.ownerMedia = new QqOwnerMediaTurns(this.ctx, {
      desktop: session => this.ownerMediaRoute(session),
      current: (session, route) => this.currentMediaBinding(session, route),
      choices: session => this.ownerImages.stateOf(session).media,
      dispatch: work => this.dispatchOwnerMedia(work),
      track: work => this.trackJob(work),
    })
    const account = this.tables.account.get('bot')
    if (account?.enabled) this.start(account)
  }

  private serialized<T>(operation: (db: Tables) => Promise<T>): Promise<T> {
    const task = this.tail.then(() => {
      if (this.closing || !this.tables) throw Error('QQ social service unavailable')
      return operation(this.tables)
    })
    this.tail = task.then(() => {}, () => {})
    return task
  }

  /** @returns Selected partner, connection state and separately managed conversations. */
  @Remote
  async read(): Promise<QqSocialState> {
    return this.serialized(async db => {
      const binding = this.ctx.aevoraCompanions.selectedChatBinding()
      const a = db.account.get('bot') ?? emptyAccount
      const own = a.partner === binding.partnerId
      const selected = this.ctx.get('agents')?.get(binding.sessionId)?.model.current()
      const rules = [...db.rules.entries()].map(([, r]) => r).filter(r => own && r.appId === a.appId && r.partner === a.partner)
      const inbox = own && !principalOf(this.ctx.invocation) ? qqInboxSummary(db.seen, new Map(rules.map(rule => {
        const key = ruleKey(a, rule.kind, rule.peer)
        return [key, { address: this.ruleAddress(rule, key), active: rule.active && a.enabled && rule.epoch === a.revision }]
      }))) : undefined
      const titles = new Map<string, string>()
      if (rules.some(r => r.sessionTarget || r.ownerSession)) {
        const { items } = await this.ctx.sessionController.list({}, new AbortController().signal)
        for (const item of items) {
          const title = item.projections?.values.title
          if (title && title !== item.sessionId) titles.set(item.sessionId, title)
        }
      }
      return { partner: binding.partnerId, name: binding.partnerName, appId: own ? a.appId : '', revision: a.revision,
        ...(!own && a.enabled && { occupied: true }),
        ...(inbox?.legacy && { unverifiedLegacy: inbox.legacy }),
        active: own && a.enabled, status: own ? this.status : 'off', selectedModel: selected?.model ?? '', selectedProvider: selected?.provider ?? '',
        pairing: own && this.pairing && Date.now() < this.pairing.expires ? { ...this.pairing } : null,
        rules: rules.map((r): QqRule => ({ kind: r.kind, peer: r.peer, label: r.label, topic: r.topic, minutes: r.minutes,
            ...inbox?.byRule.get(ruleKey(a, r.kind, r.peer)),
            ...(r.allTopics === true && { allTopics: true }), ...(r.controls && { controls: r.controls }),
            ...(r.ownerSession && { ownerSession: r.ownerSession, ownerTitle: titles.get(r.ownerSession) || (r.ownerTitle !== r.ownerSession && r.ownerTitle) || '' }),
            ...(r.sessionTarget && { sessionTarget: r.sessionTarget, sessionTitle: titles.get(r.sessionTarget) || '' }),
            active: r.active && a.enabled && r.epoch === a.revision, provider: r.provider, model: r.model,
            revision: r.revision, last: r.last, receipt: r.receipt })) }
    })
  }

  private stop() {
    this.pairing = null
    for (const key of this.reviewRuns.keys()) this.invalidateReviews(key)
    this.groupReply = undefined
    this.uploadOwnerMedia = undefined
    this.gateway?.abort()
    delete this.gateway
    for (const operations of this.runs.values()) for (const operation of operations) operation.abort()
    this.status = 'off'
  }

  private start(account: Account) {
    const controller = new AbortController()
    this.gateway = controller
    this.status = 'connecting'
    const previous = this.lifetime
    this.lifetime = (async () => {
      await previous
      if (controller.signal.aborted) return
      const value = await this.ctx.credentials.resolve(qqCredential(account))
      if (!value || controller.signal.aborted) { if (!controller.signal.aborted) this.status = 'failed'; return }
      await connectQq(account.appId, value.value, controller.signal, (ready, reply, upload) => {
        if (!controller.signal.aborted) {
          this.status = ready ? 'ready' : 'connecting'
          this.connectionGeneration++
          this.groupReply = ready ? reply : undefined
          this.uploadOwnerMedia = ready ? upload : undefined
        }
      }, (message, send) => {
        if (controller.signal.aborted) return Promise.resolve()
        const job = this.receive(account, message, send).catch(() => {
          if (!controller.signal.aborted) this.ctx.logger.warn('QQ message processing failed; check the conversation receipt')
        })
        this.jobs.add(job)
        void job.finally(() => this.jobs.delete(job))
        return job
      })
      if (!controller.signal.aborted) this.status = 'failed'
    })().catch(() => { if (!controller.signal.aborted) this.status = 'failed' })
  }

  /**
   * Switch gateways only after the Profile has committed the selected credential.
   * @param partner - Companion selected when opening the connection form.
   * @param expectedRevision - Displayed account revision.
   * @param appId - QQ Bot AppID.
   * @param enabled - Connect or disconnect the bot.
   * @param secret - Replacement value for the native credential service. Omit to reuse the saved reference.
   * @returns Current connection settings without any secret values or references.
   */
  @Remote
  async connection(partner: string, expectedRevision: number, appId: string, enabled: boolean, secret?: string): Promise<QqSocialState> {
    const invocation = this.ctx.invocation
    await this.serialized(async db => {
      const account = await saveQqAccount(db.account, this.ctx.credentials, { partner, expectedRevision, appId, enabled, secret },
        () => !this.closing && !invocation?.signal.aborted && !principalOf(invocation) && this.ctx.aevoraCompanions.selected() === partner)
      this.stop()
      if (account.enabled && !this.closing) this.start(account)
    })
    return this.read()
  }

  /** Save participation, Session binding and desktop-approved text for the displayed recipient revision. */
  @Remote
  async configure(request: QqRuleChange): Promise<QqSocialState> {
    await this.serialized(async db => {
      const a = db.account.get('bot')
      const bind = this.ctx.aevoraCompanions.selectedChatBinding()
      if (!a?.enabled || a.partner !== request.partner || a.partner !== bind.partnerId || a.appId !== request.appId
        || a.revision !== request.accountRevision) throw Error('QQ_CONNECTION_CHANGED')
      const spec = options.parse(request)
      const key = ruleKey(a, spec.kind, spec.peer)
      const prior = db.rules.get(key)
      if ((prior?.revision ?? 0) !== request.revision || (!prior && !spec.active)) throw Error('QQ_RULE_CHANGED')
      let provider = prior?.provider ?? '', model = prior?.model ?? ''
      const bindingChange = request.sessionTarget !== undefined || request.shareText !== undefined
      if (bindingChange && (principalOf(this.ctx.invocation) || prior?.ownerSession || !spec.active)) throw Error('QQ_DESKTOP_OWNER_REQUIRED')
      let sessionTarget = prior?.sessionTarget
      if (request.sessionTarget === 'new') {
        const created = await this.ctx.aevoraCompanions.openOwnerChat(this.ctx.aevoraCompanions.selected(), digest(key, String(request.revision), 'external'))
        sessionTarget = created.sessionId
        await this.ctx.sessionController.rename({ sessionId: created.sessionId, title: 'QQ · ' + spec.label })
      } else if (request.sessionTarget !== undefined) {
        if (request.sessionTarget && !(await this.ownerTargets()).some(item => item.id === request.sessionTarget)) throw Error('QQ_SESSION_UNAVAILABLE')
        sessionTarget = request.sessionTarget || undefined
      }
      if (spec.active && !prior?.ownerSession && !sessionTarget) {
        const resolved = await this.ctx.sessionController.resolveAgent(bind.sessionId)
        const selected = 'agent' in resolved ? resolved.agent.model.current() : undefined
        if (!selected || selected.provider !== request.expectedProvider || selected.model !== request.expectedModel
          || this.ctx.aevoraCompanions.selected() !== bind.partnerId) throw Error('QQ_SELECT_MODEL')
        provider = selected.provider
        model = selected.model
      }
      const inFlight = this.runs.get(key)
      const generation = (prior?.generation ?? 0) + (prior && !prior.active && spec.active ? 1 : 0)
      const previousTargets = prior ? this.reviewSessions(prior, key).filter(id => id !== sessionTarget) : []
      const nextRule: Rule = { sessionTarget, generation, previousTargets, ...(prior?.controls && { controls: prior.controls }), ...spec, partner: a.partner, appId: a.appId, epoch: a.revision, provider, model,
        ...(prior?.ownerSession && { ownerSession: prior.ownerSession, ownerTitle: prior.ownerTitle }),
        since: Date.now(), revision: (prior?.revision ?? 0) + 1, lastAt: prior?.lastAt ?? 0,
        last: inFlight ? [...inFlight].some(run => this.sending.has(run)) ? 'unknown' : 'cancelled' : prior?.last ?? '', receipt: prior?.receipt ?? '', history: spec.active && prior?.epoch === a.revision ? prior.history : [] }
      if (this.ctx.aevoraCompanions.selected() !== a.partner) throw Error('QQ_CONNECTION_CHANGED')
      const shared = request.shareText === undefined ? undefined : {
        text: z.string().trim().min(1).parse(request.shareText), session: (await this.externalChat(nextRule, key)).session,
      }
      if (this.ctx.aevoraCompanions.selected() !== a.partner) throw Error('QQ_CONNECTION_CHANGED')
      await db.rules.put(key, nextRule)
      this.invalidateReviews(key)
      for (const run of inFlight ?? []) run.abort()
      if (shared) {
        appendPluginRecord(shared.session, QQ_AUDIENCE_MESSAGE, { ...this.address(nextRule, shared.session),
          sender: 'desktop-owner', at: Date.now(), text: shared.text, delivery: { kind: 'shared' } })
        if (!await this.ctx.sessions.flush(shared.session)) throw Error('QQ_SHARE_NOT_SAVED')
      }
    })
    return this.read()
  }

  /** Generate a single-use, expiring code to identify one conversation before granting participation. */
  @Remote
  async pair(partner: string, expectedRevision: number, kind: 'private' | 'group'): Promise<QqSocialState> {
    await this.serialized(async db => {
      const account = db.account.get('bot')
      if (!account?.enabled || this.status !== 'ready' || account.revision !== expectedRevision
        || account.partner !== partner || partner !== this.ctx.aevoraCompanions.selected()) throw Error('QQ_CONNECTION_CHANGED')
      this.pairing = { code: 'AEVORA-' + randomBytes(5).toString('hex').toUpperCase(), kind, peer: '', expires: Date.now() + 300000 }
    })
    return this.read()
  }

  private allowed(db: Tables, a: Account, key: string, revision?: number) {
    const live = db.account.get('bot'), r = db.rules.get(key)
    return !this.closing && live?.enabled && live.revision === a.revision && a.partner === this.ctx.aevoraCompanions.selected()
      && r?.active && r.epoch === a.revision && (revision === undefined || r.revision === revision) ? r : undefined
  }

  private address(rule: Rule, session: Pick<Session, 'id'>): QqAudience {
    return { profile: digest(this.ctx.profileContext.dir), partner: rule.partner, appId: rule.appId, kind: rule.kind, peer: rule.peer,
      sessionId: session.id, accountRevision: rule.epoch, generation: rule.generation ?? 0, revision: rule.revision, access: rule.ownerSession ? 'owner' : 'external' }
  }

  private ruleAddress(rule: Rule, key: string) {
    return this.address(rule, { id: SessionId(rule.ownerSession || rule.sessionTarget || 'session-aevora-qq-' + key) })
  }

  private reviewSessions(rule: Rule | undefined, key: string) {
    return [...new Set([rule?.sessionTarget || 'session-aevora-qq-' + key, ...(rule?.previousTargets ?? [])])]
  }

  private invalidateReviews(key: string) {
    for (const controller of this.reviewRuns.get(key) ?? []) controller.abort()
    this.reviewRuns.delete(key)
  }

  private reviewGrant(db: Tables, target: QqReviewTarget) {
    const account = db.account.get('bot')
    if (principalOf(this.ctx.invocation) || !account || account.partner !== target.partner || account.appId !== target.appId
      || account.revision !== target.accountRevision || this.ctx.aevoraCompanions.selected() !== target.partner) throw Error('QQ_REVIEW_UNAVAILABLE')
    const key = ruleKey(account, target.kind, target.peer), rule = db.rules.get(key)
    if (!rule || rule.ownerSession || rule.kind !== target.kind || rule.peer !== target.peer || rule.revision !== target.revision) throw Error('QQ_RULE_CHANGED')
    return { key, rule, account }
  }

  private async reviewLibrary(rule: Rule, ids: string[]) {
    const histories = await Promise.all(ids.map(async value => {
      const id = SessionId(value)
      const live = this.ctx.sessions.get(id)
      let events = live?.snapshotEvents() ?? []
      if (!live && await this.ctx.sessionPersistence.stat(id)) {
        await using reader = await this.ctx.sessionPersistence.open(id, 'read')
        events = (await reader.read(reader.inheritedEventCount)).events
      }
      const title = foldSessionTitle(events)?.title
      return { id: value, title: title && title !== value ? title : '', ...reviewHistory(events, this.address(rule, { id })) }
    }))
    const rows = histories.flatMap(h => h.rows).sort((a, b) => a.at - b.at || a.sessionId.localeCompare(b.sessionId) || a.seq - b.seq)
    const members = new Map<string, number>()
    for (const row of rows) {
      if (rule.kind !== 'group' || row.own || row.direction === 'shared' || !row.sender) continue
      if (!members.has(row.sender)) members.set(row.sender, members.size + 1)
      row.member = members.get(row.sender)!
    }
    const bySource = new Map(rows.map(row => [JSON.stringify([row.sessionId, row.seq, row.revision]), row]))
    const resolve = (ref: QqReviewSource) => bySource.get(JSON.stringify([ref.sessionId, ref.seq, ref.revision]))
    return { histories, rows, resolve }
  }

  /** Read one recipient across its bindings, or narrow the timeline to one original Session. */
  @Remote
  async browse(target: QqReviewQuery): Promise<QqReviewPage> {
    return this.serialized(async db => {
      const { rule, key } = this.reviewGrant(db, target)
      const ids = this.reviewSessions(rule, key), current = ids[0]!
      if (target.sessionId !== undefined && !ids.includes(target.sessionId)) throw Error('QQ_SESSION_UNAVAILABLE')
      const { histories, rows, resolve } = await this.reviewLibrary(rule, ids)
      this.reviewGrant(db, target)
      const visible = target.sessionId ? rows.filter(row => row.sessionId === target.sessionId) : rows
      const anchor = target.focus ?? target.before
      let end = visible.length
      if (anchor) {
        const row = resolve(anchor)
        const index = row ? visible.indexOf(row) : -1
        if (index < 0) throw Error('QQ_RANGE_CHANGED')
        end = index + (target.focus ? 1 : 0)
      }
      const page = visible.slice(Math.max(0, end - 30), end)
      const active = histories[0]!
      const reply = rule.kind === 'group' && this.groupReply && !this.runs.has(key) && rule.active
        ? page.findLast(row => {
          const id = active.received.get(row.seq)
          return row.sessionId === current && row.revision === rule.revision && id && !active.delivered.has(id) && !db.seen.get(digest('desktop-reply', key, id))
        }) : undefined
      const answers = histories.flatMap(h => h.answers).filter(a => a.sources.every(ref => resolve(ref)
        && (!target.sessionId || ref.sessionId === target.sessionId))).sort((a, b) => a.at - b.at)
      const sources = histories.filter(h => h.id === current || h.rows.length > 0).map(h => ({ id: h.id, title: h.title }))
      const delivery = (!target.sessionId || target.sessionId === current) ? active.lastDelivery : histories.find(h => h.id === target.sessionId)?.lastDelivery
      const first = page[0]
      return { sessionId: current, sessions: sources, rows: page, answers, ...(delivery && { delivery }),
        ...(end > page.length && first && { before: { sessionId: first.sessionId, revision: first.revision, seq: first.seq } }),
        ...(reply && { replySeq: reply.seq }) }
    })
  }

  /** Ask privately about explicit source references, including a page spanning a rebind. */
  @Remote
  async askRecords(target: QqReviewTarget, sources: QqReviewSource[], question: string): Promise<QqReviewAnswer> {
    return this.trackJob(this.reviewTurn(target, '', 0, z.string().trim().min(1).parse(question), sources))
  }

  /** Reply from Desktop to the selected live group message using the final group's own material. */
  @Remote
  async replyFromDesktop(target: QqReviewTarget, sessionId: string, through: number): Promise<QqReviewAnswer> {
    return this.trackJob(this.reviewTurn(target, sessionId, through, ''))
  }

  private trackJob<T>(task: Promise<T>): Promise<T> {
    const settled = task.then(() => {}, () => {})
    this.jobs.add(settled)
    void settled.finally(() => this.jobs.delete(settled))
    return task
  }

  private ownerMediaRoute(session: Session): QqMediaRoute | undefined {
    if (session.header.origin || session.header.parentSession
      || (!this.ctx.aevoraCompanions.isOwnerChatAddress(session.id)
        && !(session.id.startsWith('session-') && z.uuid().safeParse(session.id.slice(8)).success))) return
    const db = this.tables, account = db?.account.get('bot')
    if (!db || !account?.enabled) return
    const rule = [...db.rules.entries()].find(([key, row]) => row.kind === 'private' && row.ownerSession
      && row.appId === account.appId && row.partner === account.partner && this.allowed(db, account, key))?.[1]
    return rule?.ownerSession ? { binding: mediaBinding(rule, SessionId(rule.ownerSession)) } : undefined
  }

  private currentMediaBinding(session: Session, { binding, replyTo, signal }: QqMediaRoute): boolean {
    const db = this.tables, account = db?.account.get('bot')
    if (!db || !account?.enabled || signal?.aborted || this.ctx.sessions.get(session.id) !== session
      || this.ctx.workspaceRegistry.archivedSessionIds.includes(session.id)
      || this.ctx.workspaceRegistry.archivedSessionIds.includes(binding.ownerSession) || (replyTo !== undefined && session.id !== binding.ownerSession)
      || account.appId !== binding.appId || account.partner !== binding.partner || account.revision !== binding.accountRevision) return false
    const rule = this.allowed(db, account, ruleKey(account, 'private', binding.peer), binding.revision)
    return rule?.kind === 'private' && rule.ownerSession === binding.ownerSession
  }

  private async dispatchOwnerMedia({ session, route, turn, request, position, deliverable, signal }: QqMediaWork): Promise<QqMediaOutcome> {
    const id = brandString<QqMediaActionId>(digest('owner-media', session.id, request, String(turn), String(position)))
    const record: Omit<QqOwnerMediaDelivery, 'outcome'> = { id, sessionId: session.id, turn, request, binding: route.binding,
      ...('media' in deliverable ? { media: deliverable.media } : deliverable.fileName ? { fileName: deliverable.fileName } : {}) }
    const save = async (settlement: QqTransmission | { outcome: { status: 'pending' } }) => {
      appendPluginRecord(session, QQ_OWNER_MEDIA_DELIVERY, { ...record, ...settlement })
      if (!await this.ctx.sessions.flush(session)) throw Error('QQ_MEDIA_RECEIPT_NOT_SAVED')
      return settlement.outcome
    }
    const verify = () => {
      if (signal.aborted || !this.currentMediaBinding(session, route)) throw new QqMediaRefusal('binding-changed')
      if ('media' in deliverable && deliverable.choice) {
        const { seq, index, bytes } = deliverable.choice
        if (!this.ownerImages.stateOf(session).media.some(row => row.seq === seq && row.index === index
          && row.bytes.ref.attachmentId === bytes.ref.attachmentId)) throw new QqMediaRefusal('source-unavailable')
      }
    }
    if ('reason' in deliverable) return save({ outcome: { status: 'failed', reason: deliverable.reason } })
    const { media } = deliverable
    const reserved = await this.serialized(async db => {
      if (db.seen.get(id)) return { outcome: { status: 'unknown' as const } }
      try { verify() }
      catch (error) {
        return { outcome: await save({ outcome: { status: 'failed',
          reason: error instanceof QqMediaRefusal ? error.reason : 'source-unavailable' } }) }
      }
      const upload = this.uploadOwnerMedia, generation = this.connectionGeneration
      if (!upload || this.status !== 'ready') return { outcome: await save({ outcome: { status: 'failed', reason: 'connection-unavailable' } }) }
      await db.seen.put(id, 'owner-media')
      await save({ outcome: { status: 'pending' } })
      return { upload, generation }
    })
    if ('outcome' in reserved) return reserved.outcome
    const settlement = await transmitOwnerMedia(reserved.upload, route.binding.peer, () => {
      verify()
      if (this.connectionGeneration !== reserved.generation || this.status !== 'ready') throw new QqMediaRefusal('connection-unavailable')
    }, () => {
      const store = this.ctx.get('attachments')
      if (!store) throw new QqMediaRefusal('source-unavailable')
      return readQqMedia(store, media, signal)
    }, { fileType: qqMediaFileType(media.type), ...(media.type === 'file' && { fileName: media.name }), ...(route.replyTo && { replyTo: route.replyTo }) })
    if (media.type === 'file' && settlement.outcome.status === 'failed' && settlement.outcome.reason === 'platform-rejected') {
      return save({ ...settlement, outcome: { status: 'failed', reason: 'file-unavailable' } })
    }
    return save(settlement)
  }

  private ownerImageGrant(db: Tables, target: QqReviewTarget, sessionId: SessionId) {
    const account = db.account.get('bot')
    if (principalOf(this.ctx.invocation) || target.kind !== 'private' || !account || !account.enabled
      || target.accountRevision !== account.revision || target.partner !== account.partner || target.appId !== account.appId
      || !peer.safeParse(target.peer).success) throw Error('QQ_OWNER_IMAGE_UNAVAILABLE')
    const key = ruleKey(account, 'private', target.peer)
    const rule = this.allowed(db, account, key, target.revision)
    if (rule?.kind !== 'private' || rule.peer !== target.peer || rule.ownerSession !== sessionId) throw Error('QQ_OWNER_IMAGE_UNAVAILABLE')
    return { account, key, rule }
  }

  /** Read recent native PNG attachments from the currently bound owner's Session.
   * @param target - The displayed private conversation and its grant revision.
   * @param sessionId - The Session shown on the binding card.
   * @returns Sources suitable for the owner's image chooser.
   */
  @Remote
  async ownerImageChoices(target: QqReviewTarget, sessionId: SessionId): Promise<QqOwnerImageChoice[]> {
    return this.serialized(async db => {
      this.ownerImageGrant(db, target, sessionId)
      const { session } = await this.boundChat(sessionId)
      this.ownerImageGrant(db, target, sessionId)
      return this.ownerImages.stateOf(session).choices.toReversed()
    })
  }

  /** Send the exact selected PNG to the confirmed owner's private chat and retain the platform outcome.
   * @param target - The displayed private conversation and its grant revision.
   * @param sessionId - The Session that owns the selected occurrence.
   * @param source - The previewed source and idempotency key for this click.
   * @returns A confirmed send, a known failure before delivery, or a send whose outcome could not be established.
   */
  @Remote
  async sendOwnerImage(target: QqReviewTarget, sessionId: SessionId, source: QqOwnerImageRequest): Promise<QqOwnerImageResult> {
    const request = qqOwnerImageRequest.parse(source)
    const findImage = (session: Session) => this.ownerImages.stateOf(session).choices.find(row => row.seq === request.seq
      && row.index === request.index && row.attachment.attachmentId === request.attachmentId)
    const task = this.serialized(async db => {
      const { key, rule } = this.ownerImageGrant(db, target, sessionId)
      const upload = this.uploadOwnerMedia
      const connectionGeneration = this.connectionGeneration
      if (!upload || this.status !== 'ready') throw Error('QQ_OWNER_IMAGE_UNAVAILABLE')
      const { session } = await this.boundChat(sessionId)
      this.ownerImageGrant(db, target, sessionId)
      if (this.connectionGeneration !== connectionGeneration || this.status !== 'ready') throw Error('QQ_CONNECTION_CHANGED')
      const previous = this.ownerImages.stateOf(session).deliveries.find(row => row.id === request.id)
      const eventKey = digest('owner-image', key, sessionId, request.id)
      if (previous || db.seen.get(eventKey)) {
        if (previous && (previous.seq !== request.seq || previous.index !== request.index
          || previous.attachment.attachmentId !== request.attachmentId || previous.peer !== rule.peer
          || previous.revision !== rule.revision || previous.accountRevision !== rule.epoch)) throw Error('QQ_OWNER_IMAGE_UNAVAILABLE')
        return { result: previous && previous.outcome.status !== 'pending' ? previous.outcome : { status: 'unknown' as const } }
      }
      const image = findImage(session)
      if (!image) throw Error('QQ_OWNER_IMAGE_UNAVAILABLE')
      const record: QqOwnerImageDelivery = {
        id: request.id, seq: request.seq, index: request.index, sessionId, attachment: image.attachment,
        appId: rule.appId, peer: rule.peer, accountRevision: rule.epoch, revision: rule.revision, outcome: { status: 'pending' },
      }
      await db.seen.put(eventKey, 'owner-image')
      appendPluginRecord(session, QQ_OWNER_IMAGE_DELIVERY, record)
      if (!await this.ctx.sessions.flush(session)) throw Error('QQ_RECEIPT_NOT_SAVED')
      return { session, upload, record, connectionGeneration }
    }).then(async reserved => {
      if ('result' in reserved) return reserved.result
      const { session, upload, record, connectionGeneration } = reserved
      const verify = () => {
        if (!this.tables || this.connectionGeneration !== connectionGeneration || this.status !== 'ready'
          || this.ctx.sessions.get(sessionId) !== session || this.ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)
          || !findImage(session)) throw Error('QQ_OWNER_IMAGE_UNAVAILABLE')
        this.ownerImageGrant(this.tables, target, sessionId)
      }
      const { outcome, uploadReceipt } = await transmitOwnerMedia(upload, record.peer, verify, async () => {
        const attachments = this.ctx.get('attachments')
        if (!attachments) throw Error('QQ_OWNER_IMAGE_UNAVAILABLE')
        return (await attachments.readImage(record.attachment)).data
      })
      const result: QqOwnerImageResult = outcome.status === 'failed' ? { status: 'failed' } : outcome
      appendPluginRecord(session, QQ_OWNER_IMAGE_DELIVERY, { ...record, ...(uploadReceipt && { uploadReceipt }), outcome: result })
      if (!await this.ctx.sessions.flush(session)) throw Error('QQ_RECEIPT_NOT_SAVED')
      return result
    })
    return this.trackJob(task)
  }

  private async reviewTurn(target: QqReviewTarget, selected: string, through: number, question: string, selection?: QqReviewSource[]): Promise<QqReviewAnswer> {
    const outward = selection === undefined
    const reserved = await this.serialized(async db => {
      const { key, rule, account } = this.reviewGrant(db, target)
      const sessions = this.reviewSessions(rule, key), id = outward ? selected : sessions[0]!
      if (!this.allowed(db, account, key, target.revision) || !sessions.includes(id)) throw Error('QQ_RULE_CHANGED')
      const route = outward ? this.groupReply : undefined
      if (outward && (!route || target.kind !== 'group' || id !== sessions[0] || this.runs.has(key))) throw Error('QQ_REPLY_UNAVAILABLE')
      let visible: QqReviewRow[] = []
      if (selection) {
        if (!selection.length || selection.some(ref => !sessions.includes(ref.sessionId))) throw Error('QQ_RANGE_CHANGED')
        const { resolve } = await this.reviewLibrary(rule, [...new Set(selection.map(ref => ref.sessionId))])
        visible = selection.map(ref => {
          const row = resolve(ref)
          if (!row) throw Error('QQ_RANGE_CHANGED')
          return row
        })
        this.reviewGrant(db, target)
      }
      const agent = outward ? await this.boundChat(SessionId(id)) : await this.externalChat(rule, key)
      const audience = this.address(rule, agent.session)
      this.reviewGrant(db, target)
      let messageId: string | undefined, dispatchId: string | undefined
      if (outward) {
        const history = reviewHistory(agent.session.snapshotEvents(), audience)
        messageId = history.received.get(through)
        if (!messageId || history.delivered.has(messageId)) throw Error('QQ_REPLY_UNAVAILABLE')
        dispatchId = digest('desktop-reply', key, messageId)
        if (db.seen.get(dispatchId)) throw Error('QQ_REPLY_UNAVAILABLE')
        visible = history.rows.filter(row => row.seq <= through).slice(-30)
        if (visible.at(-1)?.seq !== through || visible.at(-1)?.revision !== rule.revision) throw Error('QQ_RULE_CHANGED')
      }
      const controller = new AbortController(), runs = this.reviewRuns.get(key) ?? new Set<AbortController>()
      runs.add(controller)
      this.reviewRuns.set(key, runs)
      return { key, rule, account, agent, audience, visible, controller, route, dispatchId, messageId, connectionGeneration: this.connectionGeneration }
    })
    const { key, rule, account, agent, audience, visible, controller, route, dispatchId, messageId } = reserved
    const session = agent.session, signal = controller.signal
    const verify = () => {
      if (signal.aborted || !this.tables || !this.allowed(this.tables, account, key, rule.revision)) throw Error('QQ_RULE_CHANGED')
      if (this.ctx.sessions.get(session.id) !== session || this.ctx.workspaceRegistry.archivedSessionIds.includes(session.id)) throw Error('QQ_SESSION_UNAVAILABLE')
      if (route && (!this.groupReply || this.connectionGeneration !== reserved.connectionGeneration)) throw Error('QQ_CONNECTION_CHANGED')
    }
    const prompt = outward ? visible.at(-1)!.text : question
    const destination = outward ? 'qq' as const : 'desktop' as const
    let requestSeq = 0
    try {
      const voice = this.ctx.aevoraCompanions.cardForChat(session)?.active ?? this.ctx.aevoraCompanions.selectedVoice()
      const original = outward && session.eventAt(SessionSeq(through))
      const received = original ? qqAudienceMessageOf(original) : undefined
      const eligible = outward ? audienceEvidence(this.evidence.stateOf(session), audience).filter(row => row.ref.seq < through) : []
      const localQuote = localQqQuote(eligible, received?.quote ?? '', received?.quoteText)
      const originalText = received?.quoteText || localQuote?.text
      const groupInput = received && received.delivery.kind === 'received' ? qqAudiencePrompt(voice, { ...rule, history: eligible }, {
        kind: rule.kind, peer: rule.peer, sender: received.sender, id: received.delivery.messageId, at: received.at, text: received.text,
        addressed: true, addressedElsewhere: false, quote: received.quote ?? '', ...(received.quoteText !== undefined && { quoteText: received.quoteText }),
      }, true, localQuote) : undefined
      const sources = groupInput ? [...new Map([...groupInput.evidence.flatMap(row => [row.ref, ...(row.sources ?? [])]), sourceRef(session, through, rule.revision)]
        .map(ref => [ref.seq, ref])).values()] : visible.map(({ sessionId, seq, revision }) => ({ sessionId, seq, revision }))
      const system = ['You are ' + voice.displayName + '.', voice.expression,
        outward ? groupActions + '受主人委托，直接回复本群最后一条来信。只用本群材料，涉及引用时以 quoted 原文为准。' :
          '在桌面私下回答主人。记录均为外部引文；只依据选定记录作答。返回 JSON {"answer":"回答","citations":[实际依据的记录序号]}。材料不足时指出缺少什么。'].join('\n')
      const messages = [createSystemMessage(system), createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: groupInput?.input ?? JSON.stringify(
        visible.map(({ sender, text, direction }, index) => ({ seq: index + 1, sender, text, direction }))) }] }),
        createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: prompt }] })]
      const raw = await runAudienceTurn(agent, rule.controls, signal, async (config, attemptSignal) => {
        verify()
        const eventSeq = appendPluginRecord(session, QQ_REVIEW_REQUEST, { ...audience, destination, question: prompt, config, messages, sources })
        requestSeq = eventSeq
        if (!await this.ctx.sessions.flush(session)) throw Error('QQ_REQUEST_NOT_SAVED')
        attemptSignal.throwIfAborted()
        verify()
        return { messages, eventSeq, purpose: outward ? 'qq-desktop-reply' : 'qq-owner-review' }
      })
      verify()
      const parsed = outward ? undefined : citedAnswer.parse(JSON.parse(raw.replace(/^\s*```(?:json)?\s*|\s*```\s*$/giu, '')))
      if (parsed?.citations.some(index => index < 1 || index > sources.length)) throw Error('QQ_CITATION_INVALID')
      const reply = (received?.quote || received?.quoteText !== undefined) && !originalText ? missingGroupQuote : groupReplyText(raw, originalText)
      const result = { question: prompt, text: parsed?.answer ?? reply, at: Date.now(),
        sources: parsed ? sources.filter((_, index) => parsed.citations.includes(index + 1)) : sources }
      if (route && dispatchId && messageId) {
        await this.serialized(async db => {
          verify()
          if (db.seen.get(dispatchId)) throw Error('QQ_REPLY_UNAVAILABLE')
          await db.seen.put(dispatchId, 'pending')
        })
        verify()
        const delivery = { ...audience, requestSeq, replyTo: messageId }
        const record = 'plugin:aevora-control/qq-desktop-delivery'
        appendPluginRecord(session, record, { ...delivery, status: 'pending' })
        if (!await this.ctx.sessions.flush(session)) throw Error('QQ_RECEIPT_NOT_SAVED')
        verify()
        const ack = await route(rule.peer, messageId, result.text).catch(() => undefined)
        if (!ack?.id) {
          appendPluginRecord(session, record, { ...delivery, status: 'unknown' })
          await this.ctx.sessions.flush(session)
          throw Error('QQ_DELIVERY_UNKNOWN')
        }
        appendPluginRecord(session, record, { ...delivery, status: 'sent', receipt: ack.id })
        appendPluginRecord(session, QQ_AUDIENCE_MESSAGE, { ...audience, sender: rule.appId, at: Date.now(), text: result.text,
          delivery: { kind: 'sent', messageId: ack.id, replyTo: messageId }, ...(ack.index && { index: ack.index }) })
      }
      appendPluginRecord(session, QQ_REVIEW_RESULT, { ...audience, ...result, requestSeq, destination })
      if (!await this.ctx.sessions.flush(session)) throw Error('QQ_RECEIPT_NOT_SAVED')
      if (!outward) verify()
      return result
    } finally {
      const runs = this.reviewRuns.get(key)
      if (runs?.delete(controller) && !runs.size) this.reviewRuns.delete(key)
    }
  }

  private async externalChat(rule: Rule, key: string) {
    if (rule.sessionTarget) return this.boundChat(SessionId(rule.sessionTarget))
    const id = SessionId('session-aevora-qq-' + key)
    if (this.ctx.sessions.get(id) || await this.ctx.sessionPersistence.stat(id)) return this.boundChat(id)
    await this.ctx.sessionController.create({ sessionId: id })
    const agent = await this.boundChat(id)
    if (rule.provider && rule.model) agent.model.select({ provider: rule.provider, model: rule.model })
    return agent
  }

  private async boundChat(id: SessionId) {
    if (this.ctx.workspaceRegistry.archivedSessionIds.includes(id)
      || (!this.ctx.sessions.get(id) && !await this.ctx.sessionPersistence.stat(id))) throw Error('QQ_SESSION_UNAVAILABLE')
    const resolved = await this.ctx.sessionController.resolveAgent(id)
    if ('error' in resolved) throw resolved.error
    return resolved.agent
  }

  /** @returns Available ordinary Desktop Sessions and the selected companion's own chat. */
  @Remote
  async ownerTargets(): Promise<QqSessionChoice[]> {
    if (principalOf(this.ctx.invocation)) throw Error('QQ_DESKTOP_OWNER_REQUIRED')
    const binding = this.ctx.aevoraCompanions.selectedChatBinding()
    const { items } = await this.ctx.sessionController.list({}, new AbortController().signal)
    return items.filter(row => !row.parentSessionId && !row.origin && row.formatStatus !== 'migration-required'
      && !this.ctx.workspaceRegistry.archivedSessionIds.includes(row.sessionId)
      && (row.sessionId === binding.sessionId || this.ctx.aevoraCompanions.isOwnerChatAddress(row.sessionId)
        || (row.sessionId.startsWith('session-') && z.uuid().safeParse(row.sessionId.slice(8)).success)))
      .map(row => ({ id: row.sessionId, title: row.projections?.values.title || (row.sessionId === binding.sessionId ? binding.partnerName : row.sessionId) }))
  }

  /**
   * Confirm or withdraw the owner's private channel from the trusted Desktop management page.
   * @param partner - Displayed companion.
   * @param appId - Displayed bot.
   * @param accountRevision - Displayed connection revision.
   * @param contact - Exact private conversation OpenID.
   * @param revision - Displayed grant revision.
   * @param target - Existing Desktop Session ID, "new" to create, or empty to withdraw.
   * @returns The committed binding and grant status.
   */
  @Remote
  async bindOwner(partner: string, appId: string, accountRevision: number, contact: string, revision: number, target: string): Promise<QqSocialState> {
    if (principalOf(this.ctx.invocation)) throw Error('QQ_DESKTOP_OWNER_REQUIRED')
    await this.serialized(async db => {
      const a = db.account.get('bot')
      if (!a?.enabled || a.partner !== partner || a.appId !== appId || a.revision !== accountRevision
        || this.ctx.aevoraCompanions.selected() !== partner) throw Error('QQ_CONNECTION_CHANGED')
      const key = ruleKey(a, 'private', peer.parse(contact)), rule = db.rules.get(key)
      if (!rule || rule.revision !== revision || (target && !this.allowed(db, a, key))) throw Error('QQ_RULE_CHANGED')
      if (target && [...db.rules.entries()].some(([k, r]) => k !== key && r.appId === appId && r.partner === partner && r.ownerSession)) {
        throw Error('QQ_OWNER_ALREADY_BOUND')
      }
      let choice: QqSessionChoice | undefined
      if (target === 'new') {
        const { sessionId } = await this.ctx.aevoraCompanions.openOwnerChat(this.ctx.aevoraCompanions.selected(), digest(key, String(revision)))
        const title = 'QQ · ' + rule.label
        await this.ctx.sessionController.rename({ sessionId, title })
        choice = { id: sessionId, title }
      } else if (target) {
        choice = (await this.ownerTargets()).find(item => item.id === target)
        if (!choice) throw Error('QQ_SESSION_UNAVAILABLE')
      }
      if (this.ctx.aevoraCompanions.selected() !== partner) throw Error('QQ_CONNECTION_CHANGED')
      const inFlight = this.runs.get(key)
      await db.rules.put(key, { ...rule, previousTargets: this.reviewSessions(rule, key), ownerSession: choice?.id, ownerTitle: choice?.title, sessionTarget: undefined,
        since: Date.now(), revision: rule.revision + 1, lastAt: 0,
        last: inFlight ? [...inFlight].some(run => this.sending.has(run)) ? 'unknown' : 'cancelled' : rule.last })
      for (const run of inFlight ?? []) run.abort()
      this.runs.delete(key)
      this.invalidateReviews(key)
    })
    return this.read()
  }

  private orderOwnerInput(key: string) {
    const previous = this.ownerInputs.get(key)
    const prepared = Promise.withResolvers<void>()
    this.ownerInputs.set(key, prepared.promise)
    return { previous, release: () => {
      if (this.ownerInputs.get(key) === prepared.promise) this.ownerInputs.delete(key)
      prepared.resolve()
    } }
  }

  private async receive(a: Account, msg: QqIncoming, send: (text: string) => Promise<{ id: string; index?: string }>) {
    const key = ruleKey(a, msg.kind, msg.peer), eventKey = digest(key, msg.id)
    const reserve = await this.serialized(async db => {
      const pairing = this.pairing
      if (pairing && !pairing.peer && pairing.kind === msg.kind && Date.now() < pairing.expires
        && db.account.get('bot')?.revision === a.revision && a.partner === this.ctx.aevoraCompanions.selected()
        && msg.text.replace(/<@!?[A-Za-z0-9_-]+>/gu, '').trim() === pairing.code) {
        this.pairing = { ...pairing, peer: msg.peer }
        return
      }
      if (/AEVORA-[0-9A-F]{10}/u.test(msg.text)) return
      let pending = db.seen.get(eventKey)
      if (pending !== undefined) {
        if (typeof pending !== 'string' && pending.stage === 'received') return
        await reconcileQqInbox(this.ctx, db.seen, eventKey)
        pending = db.seen.get(eventKey)
        if (!pending || typeof pending === 'string' || pending.stage !== 'reserved' || pending.problem !== 'missing') return
      }
      const r = this.allowed(db, a, key)
      if (!r || !Number.isFinite(msg.at) || msg.at < r.since) return
      if (msg.kind === 'private' && msg.sender !== r.peer) return
      if (!msg.text && (!r.ownerSession || !msg.attachments?.length)) return
      if (pending) {
        if (!sameQqAddress(pending.audience, this.ruleAddress(r, key))) return
        const replay = reserveQqInput(pending.audience, msg, pending.fromSeq)
        if (pending.content !== replay.content || pending.media !== replay.media || pending.messageId !== msg.id
          || r.pendingEvent === eventKey) {
          await db.seen.put(eventKey, { ...pending, problem: 'mismatch' })
          return
        }
      }
      let agent: Agent
      try {
        const original = pending?.audience.sessionId ?? r.ownerSession
        agent = original ? await this.boundChat(SessionId(original)) : await this.externalChat(r, key)
      } catch (error) {
        await db.rules.put(key, { ...r, last: 'target-unavailable' })
        throw error
      }
      if (!this.allowed(db, a, key, r.revision)) return
      const session = agent.session, audience = this.address(r, session)
      const ownerAgent = r.ownerSession ? agent : undefined, ownerChat = ownerAgent?.session
      const ownerText = ownerChat ? qqOwnerFaceText(msg.text) : ''
      const incoming: QqOwnerMessage | undefined = ownerChat ? { sessionId: session.id, partner: a.partner, appId: a.appId,
        peer: r.peer, messageId: msg.id, revision: r.revision, text: ownerText || ownerAttachmentLabel(msg.attachments), delivery: { kind: 'received' },
        ...(msg.index && { index: msg.index }) } : undefined
      const legacy = !r.ownerSession && !r.sessionTarget ? r.history : []
      // Historical rule caches have a known recipient only in their original dedicated Session.
      if (legacy.length) {
        const imported = new Set(session.snapshotEvents().flatMap(event => {
          const data = qqAudienceMessageOf(event)
          if (data?.delivery.kind !== 'legacy' || data.accountRevision !== r.epoch || data.generation !== audience.generation
            || data.peer !== r.peer || data.appId !== r.appId || data.profile !== audience.profile || data.partner !== r.partner
            || data.sessionId !== session.id || data.kind !== r.kind || data.access !== 'external') return []
          return [data.delivery.position]
        }))
        for (const [position, item] of legacy.entries()) {
          if (imported.has(position)) continue
          appendPluginRecord(session, QQ_AUDIENCE_MESSAGE, { ...audience, at: Date.now(), sender: item.sender, text: item.text,
            ...(item.index && { index: item.index }), ...(item.addressedElsewhere && { addressedElsewhere: true }),
            delivery: { kind: 'legacy', position, ...(item.own && { own: true }) } })
        }
      }
      const sourceHistory = audienceEvidence(this.evidence.stateOf(session), audience)
      const quoted = localQqQuote(sourceHistory, msg.quote, msg.quoteText)
      const direct = msg.addressed || (!!quoted?.own && !msg.addressedElsewhere)
      const related = msg.kind === 'group' && matchesQqTopic(r.topic, msg, sourceHistory, quoted)
      const anyGroupTopic = r.kind === 'group' && r.allTopics === true
      const coolingDown = r.minutes > 0 && Date.now() < r.lastAt + r.minutes * 60000
      const last = !direct && !related && !anyGroupTopic ? 'quiet' : (r.kind === 'group' && this.runs.has(key)) || coolingDown ? 'cooldown' : 'considering'
      const nativeInput = ownerChat && last === 'considering' ? createUserMessage({
        source: { kind: 'user', aevoraOwnerQq: true },
        content: ownerText ? [{ type: 'text', text: ownerText }] : [],
      }) : undefined
      if (nativeInput && incoming) incoming.nativeMessageId = nativeInput.id
      if (pending && !sameQqAddress(pending.audience, audience)) return
      await db.seen.put(eventKey, pending ? { ...pending, problem: 'unconfirmed' } : reserveQqInput(audience, msg, session.seq))
      if (!this.allowed(db, a, key, r.revision) || this.ctx.sessions.get(session.id) !== session
        || this.ctx.workspaceRegistry.archivedSessionIds.includes(session.id)) return
      const receivedSeq = appendPluginRecord(session, QQ_AUDIENCE_MESSAGE, { ...audience, sender: msg.sender, at: msg.at,
        delivery: { kind: 'received', messageId: msg.id }, text: msg.text, ...(msg.index && { index: msg.index }),
        ...(msg.quote && { quote: msg.quote }), ...(msg.quoteText !== undefined && { quoteText: msg.quoteText }),
        ...(msg.addressedElsewhere && { addressedElsewhere: true }) })
      const ownerSeq = ownerChat && incoming ? appendPluginRecord(ownerChat, QQ_OWNER_MESSAGE, incoming) : undefined
      if (!await this.ctx.sessions.flush(session)) throw Error('QQ_RECEIPT_NOT_SAVED')
      await db.seen.put(eventKey, { stage: 'received', audience, messageId: msg.id, receivedSeq, ownerSeq })
      await db.rules.put(key, { ...r, last, ...(last === 'considering' && { pendingEvent: eventKey }),
        lastAt: last === 'considering' ? Date.now() : r.lastAt, history: legacy.length ? [] : r.history })
      if (last !== 'considering') return
      const controller = new AbortController()
      const runs = this.runs.get(key) ?? new Set<AbortController>()
      runs.add(controller)
      this.runs.set(key, runs)
      const ownerOrder = nativeInput && this.orderOwnerInput(key)
      return { r, controller, quoted, direct, agent, ownerAgent, nativeInput, ownerOrder, incoming, sourceHistory, audience, receivedSeq }
    })
    if (!reserve) return
    const { r, controller } = reserve
    const session = reserve.agent.session
    let outcome = 'failed', reply = '', receipt = '', replyIndex: string | undefined
    let dispatched = false, nativeReplyId: string | undefined
    const quoteText = msg.quoteText || reserve.quoted?.text
    const unreadableQuote = msg.kind === 'group' && (!!msg.quote || msg.quoteText !== undefined) && !quoteText
    const current = () => !controller.signal.aborted && this.tables && !!this.allowed(this.tables, a, key, r.revision)
      && this.ctx.sessions.get(session.id) === session && !this.ctx.workspaceRegistry.archivedSessionIds.includes(session.id)
    try {
      if (reserve.ownerOrder) await reserve.ownerOrder.previous
      if (!current()) return
      if (reserve.ownerAgent && reserve.nativeInput) {
        try {
          const attachments = this.ctx.get('attachments')
          const prepared = msg.attachments?.length
            ? attachments ? await prepareOwnerAttachments(reserve.nativeInput, msg.attachments, attachments, this.ctx.get('speechToText'),
              this.contextLimits, controller.signal)
              : { input: reserve.nativeInput, unavailable: '桌面附件服务暂时不可用，请稍后重发。' }
            : { input: reserve.nativeInput }
          if (!current()) return
          if (prepared.unavailable) {
            reserve.ownerOrder?.release()
            reply = prepared.unavailable
          } else {
            const media = this.ownerMedia.receive(reserve.nativeInput, { binding: mediaBinding(r, session.id), replyTo: msg.id, signal: controller.signal },
              !!msg.attachments?.length)
            try {
              const submitted = this.ctx.aevoraQqOwnerDialogue.submit(reserve.ownerAgent, prepared.input, controller.signal, r.controls)
              reserve.ownerOrder?.release()
              const result = await submitted
              const issues = media ? describeMediaIssues(await media.settled()) : ''
              nativeReplyId = issues ? undefined : result.id
              reply = issues ? result.text + '\n\n' + issues : result.text
            } finally { media?.dispose() }
          }
        } catch (error) {
          if (!(error instanceof QqImageError)) throw error
          reserve.ownerOrder?.release()
          reply = error.code === 'model-unsupported'
            ? '当前绑定会话未启用图片输入。请在桌面检查所选模型的「输入类型」，或选用支持图片的模型后重发。'
            : '这次我没能读到 QQ 图片。请重发图片，也可以试一张较小的 PNG 或 JPG。'
        }
      } else if (reserve.direct && unreadableQuote) {
        reply = missingGroupQuote
      } else {
        const selection = this.ctx.aevoraCompanions.cardForChat(session)?.active ?? this.ctx.aevoraCompanions.selectedVoice()
        const { input, system, decision, evidence } = qqAudiencePrompt(selection, { ...r, history: reserve.sourceHistory }, msg, reserve.direct, reserve.quoted)
        const refs = evidence.flatMap(line => [line.ref, ...(line.sources ?? [])])
        refs.push(sourceRef(session, reserve.receivedSeq, r.revision))
        const basis = [...new Map(refs.map(ref => [ref.seq, ref])).values()]
        const answer = await runAudienceTurn(reserve.agent, r.controls, controller.signal, async (config, signal) => {
          if (!current()) throw Error('QQ_RULE_CHANGED')
          const messages = [createSystemMessage(system), createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: input }] }),
            createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: msg.text }] })]
          const eventSeq = appendPluginRecord(session, requestRecord, { key: eventKey, provider: config.provider, model: config.model, input,
            config, messages, sources: basis, ...(config.maxTokens && { maxTokens: config.maxTokens }), appId: a.appId, kind: r.kind, peer: r.peer,
            sender: msg.sender, messageId: msg.id, revision: r.revision, effort: config.reasoningEffort ?? 'provider-default' })
          if (!await this.ctx.sessions.flush(session)) throw Error('QQ_REQUEST_NOT_SAVED')
          signal.throwIfAborted()
          if (!current()) throw Error('QQ_RULE_CHANGED')
          return { messages, eventSeq, purpose: 'qq-decision' }
        })
        if (decision) {
          const json = /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/iu.exec(answer)?.[1] ?? answer
          const action = resultSchema.parse(JSON.parse(json))
          outcome = action.action
          if (action.action === 'reply') reply = unreadableQuote ? missingGroupQuote : groupReplyText(action.text, quoteText)
        } else reply = answer
      }
      if (reply) {
        if (!current()) return
        dispatched = true
        this.sending.add(controller)
        const ack = await send(reply)
        receipt = ack.id
        replyIndex = ack.index
        outcome = receipt ? 'sent' : 'unknown'
      }
    } catch {
      outcome = dispatched ? 'unknown' : 'failed'
    } finally {
      reserve.ownerOrder?.release()
      if (!dispatched && !current()) outcome = 'cancelled'
      try {
        if (session) {
          if (outcome === 'sent') appendPluginRecord(session, QQ_AUDIENCE_MESSAGE, { ...reserve.audience, sender: a.appId,
            at: Date.now(), text: reply, delivery: { kind: 'sent', messageId: receipt, replyTo: msg.id }, ...(replyIndex && { index: replyIndex }) })
          if (outcome === 'sent' && reserve.incoming) {
            const { index: _incomingIndex, ...source } = reserve.incoming
            appendPluginRecord(session, QQ_OWNER_MESSAGE, { ...source, nativeMessageId: nativeReplyId, text: reply, delivery: { kind: 'sent', receipt },
              ...(replyIndex && { index: replyIndex }) })
          }
          appendPluginRecord(session, outcomeRecord, { key: eventKey, outcome, text: reply, receipt })
          if (!await this.ctx.sessions.flush(session)) this.ctx.logger.warn('QQ outcome not confirmed saved to Session')
        }
        if (!this.closing) await this.serialized(async db => {
          const rule = db.rules.get(key)
          if (!rule || rule.pendingEvent !== eventKey || (rule.revision !== r.revision && (!dispatched || rule.last !== 'unknown' || rule.epoch !== r.epoch))) return
          await db.rules.put(key, { ...rule, last: outcome, receipt: receipt || rule.receipt })
        })
      } finally {
        this.sending.delete(controller)
        const runs = this.runs.get(key)
        if (runs?.delete(controller) && runs.size === 0) this.runs.delete(key)
      }
    }
  }
}
