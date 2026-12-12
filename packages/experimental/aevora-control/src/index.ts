/** Aevora control-plane Host entry for the existing DSH Plugins page. */
import { type Context, type Volatile } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import { principalOf, Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { CognitiveSourceId, RecallImpact } from '@deepseek-ai/dsh-experimental-conscious-ocean/types'
import { previewRecall } from './recall-preview.ts'
import { CompanionActivity } from './companion-activity.ts'
import type { CompanionActivitySnapshot } from './companion-activity-types.ts'
import { installDiaryRecall, listDiaryEntries } from './diary-context.ts'
import Schema from '@deepseek-ai/schemastery'
import type { SessionPromptRequest, SessionPromptValue } from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-settings'
import { PAGE_EXPLORATION_RECEIVER, readSyntheticExploration, SYNTHETIC_EXPLORATION_RECEIVER } from './companion-exploration.ts'
import { CompanionDraftGrants, prepareSyntheticDraft, SYNTHETIC_DRAFT_RECEIVER } from './companion-grants.ts'
import { installCompanionMessageContext } from './companion-message-context.ts'
import { bindCompanionSearchTurn } from './companion-search-turn.ts'
import { installCompanionDiary } from './companion-diary.ts'
import { activityPageReader } from '@deepseek-ai/dsh-experimental-aevora-web-observation'
import { installPersonalSourcePolicy, learningFeedbackSources } from './personal-sources.ts'
import { installPreferenceFeedback } from './preference-feedback.ts'
import { installMemoryDream } from './memory-dream.ts'
import { installToolExperience } from './tool-experience.ts'
import { installUsage, usagePrices } from './usage.ts'
import { installMissions } from './missions.ts'
import type { Mission, MissionDirectory, MissionReply, MissionChange } from './mission-types.ts'
import type { UsageReport, VoiceReceipt } from './usage-types.ts'
import type { GrowthChange, GrowthResult, GrowthSnapshot } from './growth-types.ts'
import { QqSocial } from './qq-social.ts'
import { QqOwnerDialogue } from './qq-owner-dialogue.ts'
import { qqOwnerReceivedFiles } from './qq-owner-record.ts'
import { readStoredQqMedia } from './qq-media-content.ts'
export { QqSocial } from './qq-social.ts'
import { ReadingActivities } from './reading-activity.ts'
import { installDouyinRead } from './douyin-read.ts'
import { installKeyFrameRetention } from './key-frame-retention.ts'
import { installTextCompanionship } from './text-companionship.ts'
import { WindowObservationContext } from './window-observation-context.ts'

export type { ReadingActivityChange, ReadingActivityResult, ReadingActivitySnapshot, ReadingActivitySpec, ReadingActivityView } from './reading-activity-types.ts'
export { ReadingActivities } from './reading-activity.ts'

/** Loader entry name. */
export const name = 'aevora-control'

/** This service depends only on the Profile lifetime. */
export const inject: readonly string[] = []

/** Desktop pet availability, notification preference, and binding in this Profile. */
export const Config = Schema.object({
  usagePrices,
  qqContext: QqSocial.Config.default({}),
  qqEnabled: Schema.boolean().default(true).volatile(),
  readingEnabled: Schema.boolean().default(true).volatile(),
  diaryEnabled: Schema.boolean().default(true).volatile(),
  memoryDreamEnabled: Schema.boolean().default(false).volatile(),
  douyinEnabled: Schema.boolean().default(true).volatile(),
  petEnabled: Schema.boolean().default(true).volatile(),
  petText: Schema.union(['all', 'results', 'off'] as const).default('all').volatile(),
  petAnnouncements: Schema.boolean().default(true).volatile(),
  petProactive: Schema.boolean().default(true).volatile(),
  petCompletion: Schema.union(['visible', 'spoken'] as const).default('visible').volatile(),
  diary: Schema.object({
    autoOutputTokens: Schema.natural().min(128).max(2048).default(2048),
    inputTokens: Schema.natural().min(1024).max(32768).default(16384),
    outputTokens: Schema.natural().min(128).max(2048).default(768),
    retryOutputTokens: Schema.natural().min(128).max(2048).default(2048),
  }).default({}),
  memoryDream: Schema.object({
    idleSeconds: Schema.natural().min(1).max(3600).default(600),
    batchSources: Schema.natural().min(1).max(24).default(8),
    inputBytes: Schema.natural().min(2048).max(65536).default(24576),
    outputTokens: Schema.natural().min(128).max(2048).default(768),
  }).default({}),
  petBinding: Schema.object({
    workspaceId: Schema.string().max(256).default(''),
    sessionId: Schema.string().max(256).default(''),
  }).default({}).volatile(),
  douyinRead: Schema.object({
    windowSeconds: Schema.natural().min(30).max(900).default(300),
    readLimit: Schema.natural().min(1).max(60).default(24),
    browserTimeoutMs: Schema.natural().min(1_000).max(30_000).default(12_000),
  }).default({}),
})

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host controls for the Aevora Profile. */
    aevoraControl: AevoraControlService
  }
}

/** Follow a saved switch with a Cordis dependency so rapid changes respect fiber teardown. */
function whileEnabled(ctx: Context, gate: string, enabled: Volatile<boolean>, mount: (scope: Context) => void): void {
  let active = enabled.get()
  ctx.reflect.provide(gate, true, () => active)
  ctx.inject([gate], mount)
  ctx.on('loader/volatile-update', () => {
    if (active === enabled.get()) return
    active = enabled.get()
    ctx.reflect.notify([gate])
  })
}

/** Keeps the Aevora control tab mounted while the Aevora Profile is active. */
export class AevoraControlService extends TypertRemoteService {
  static inject = inject
  static Config = Config

  private readonly activity: CompanionActivity

  /** @returns Available owner workspaces and original task addresses. */
  @Remote
  async missionDirectory(): Promise<MissionDirectory | null> {
    if (principalOf(this.ctx.invocation)) return null
    return this.ctx.get('aevoraMissions')?.list() ?? null
  }

  /**
   * @param sessionId - Original workspace Session.
   * @returns Last saved task card for the local owner, if available.
   */
  @Remote
  async readMission(sessionId: SessionId): Promise<Mission | null> {
    if (principalOf(this.ctx.invocation)) return null
    return this.ctx.get('aevoraMissions')?.read(sessionId) ?? null
  }

  /**
   * @param change - Owner's explicit task action and expected revision.
   * @returns The new durable state or a reason to review the last saved state.
   */
  @Remote
  async changeMission(change: MissionChange): Promise<MissionReply> {
    const missions = this.ctx.get('aevoraMissions')
    if (principalOf(this.ctx.invocation) || !missions) return { kind: 'unavailable', task: null }
    return missions.change(change)
  }

  /**
   * @param sessionId - Owner-selected chat, or null for the selected companion.
   * @param signal - Page lifetime.
   * @returns Content-free attempts and verified child groups, or null if the selection is unavailable.
   */
  @Remote
  async readUsage(sessionId: SessionId | null, signal: AbortSignal): Promise<UsageReport | null> {
    if (principalOf(this.ctx.invocation)) return null
    return this.ctx.get('aevoraUsage')?.read(sessionId, signal) ?? null
  }

  /**
   * @param sessionId - Chat initiating the audio operation.
   * @param receipt - Local terminal counters with no audio or transcript.
   * @returns Whether the local Session accepted this observation.
   */
  @Remote
  async observeVoiceUsage(sessionId: SessionId, receipt: VoiceReceipt): Promise<boolean> {
    if (principalOf(this.ctx.invocation)) return false
    return this.ctx.get('aevoraUsage')?.voice(sessionId, receipt) ?? false
  }

  /** @returns The Profile owner's saved methods and pending trials, or null without access. */
  @Remote
  async readGrowth(): Promise<GrowthSnapshot | null> {
    if (principalOf(this.ctx.invocation)) return null
    return this.ctx.get('aevoraGrowth')?.read() ?? null
  }

  /**
   * @param change - Explicit decision about the displayed revision and, for trials, one chat.
   * @param signal - Lifetime of this confirmation.
   * @returns Whether the action committed or requires a fresh review.
   */
  @Remote
  async changeGrowth(change: GrowthChange, signal: AbortSignal): Promise<GrowthResult> {
    if (principalOf(this.ctx.invocation)) return 'unavailable'
    return this.ctx.get('aevoraGrowth')?.change(change, signal) ?? 'unavailable'
  }

  /**
   * @param current - Owner's current chat, excluded from the cross-chat count.
   * @param source - Selected memory source.
   * @param revision - Current Memory revision.
   * @param signal - Lifetime of the open preview.
   * @returns Accessible topic and chat references, or null if the selection can no longer be verified.
   */
  @Remote
  async previewRecallImpact(current: SessionId, source: CognitiveSourceId, revision: number, signal: AbortSignal): Promise<RecallImpact | null> {
    if (principalOf(this.ctx.invocation)) return null
    return previewRecall(this.ctx, current, source, revision, signal)
  }

  /**
   * @param signal - Lifetime of the activity tab.
   * @returns The Profile owner's current companion history and access changes.
   */
  @Remote({ mode: 'stream' })
  async *followActivity(signal: AbortSignal): AsyncIterable<CompanionActivitySnapshot | null> {
    if (principalOf(this.ctx.invocation)) throw new Error('Companion activity requires the Profile owner')
    yield* this.activity.follow(signal)
  }

  /**
   * @param sessionId - Verified chat address from the displayed activity.
   * @returns Whether that same companion chat is still available for navigation.
   */
  @Remote
  async canOpenActivityChat(sessionId: SessionId): Promise<boolean> {
    if (principalOf(this.ctx.invocation)) return false
    const companions = this.ctx.get('aevoraCompanions')
    if (companions?.selectedChatBinding().sessionId !== sessionId) return false
    const saved = await companions.readSelectedChat()
    return saved.sessionId === sessionId && saved.events.length > 0 && companions.selectedChatBinding().sessionId === sessionId
      && !this.ctx.get('workspaceRegistry')?.archivedSessionIds.includes(sessionId)
  }

  /** Current source references for personal improvement candidates in the selected companion's chat. */
  async personalLearningSources(): Promise<{ sessionId: string; eventSeq: number; messageId: string; version: string }[]> {
    const companions = this.ctx.get('aevoraCompanions')
    if (!companions) throw Error('Companion identity is unavailable')
    const { sessionId, events } = await companions.readSelectedChat()
    return learningFeedbackSources(sessionId, events)
  }

  /** @param sessionId - Open Desktop conversation. @param messageId - Admitted owner message.
   * @param index - Attachment position on that message. @param playback - Read the playable media version.
   * @param signal - Desktop read lifetime. @returns Bytes belonging to that exact message occurrence.
   */
  @Remote
  async readOwnerQqFile(sessionId: string, messageId: string, index: number, playback: boolean, signal: AbortSignal): Promise<Uint8Array> {
    if (principalOf(this.ctx.invocation)) throw Error('QQ_DESKTOP_OWNER_REQUIRED')
    const session = this.ctx.get('sessions')?.get(SessionId(sessionId))
    const event = session?.snapshotEvents().findLast(event => event.type === 'user/message' && event.data.id === messageId)
    if (event?.type !== 'user/message') throw Error('QQ_OWNER_ATTACHMENT_UNAVAILABLE')
    const entry = qqOwnerReceivedFiles(event.data.source)[index]
    const file = playback ? entry?.playback?.file : entry?.original
    const attachments = this.ctx.get('attachments')
    if (!file || !attachments || !event.data.content.some(part => part.type === 'file'
      && part.attachment.attachmentId === entry?.original.attachmentId && part.attachment.name === entry.original.name)) {
      throw Error('QQ_OWNER_ATTACHMENT_UNAVAILABLE')
    }
    return readStoredQqMedia(attachments, { storage: 'file', ref: file }, 32 * 1024 * 1024, signal)
  }

  /** @returns Original diary entries in the selected companion's saved chat. */
  @Remote
  async listDiary(): Promise<{ sessionId: SessionId; entries: {
    id: string; author: string; readSeq: number; readAt: string; writtenAt: string; url?: string; paragraphs: string[]
    day?: string; sources?: { kind: 'user' | 'companion' | 'reading' | 'activity'; seq: number; at: string; url?: string; label?: string }[]
    contextEnabled: boolean; contextRevision: number
  }[] }> {
    const companions = this.ctx.get('aevoraCompanions')
    if (!companions) throw new Error('Companion identity is unavailable')
    const { sessionId, events } = await companions.readSelectedChat()
    return { sessionId, entries: listDiaryEntries(events) }
  }

  /**
   * Set whether this diary can be considered for future replies in its own chat.
   * @param sessionId - Selected companion chat shown by the library.
   * @param entryId - Original diary displayed in the library.
   * @param expectedRevision - Last revision seen by the reader.
   * @param enabled - Whether to offer relevant excerpts to context packing.
   * @returns Persisted choice and revision.
   */
  @Remote
  async setDiaryContext(sessionId: SessionId, entryId: string, expectedRevision: number, enabled: boolean): Promise<{ enabled: boolean; revision: number }> {
    return this.ctx.aevoraDiaryRecall.set(sessionId, entryId, expectedRevision, enabled)
  }

  /**
   * Submit one approved search and share one cited reply from up to two distinct candidate reads.
   * The activity owner supplies the model and retrieval limits.
   * @param request - Queued research question and its unique request ID in the selected companion chat.
   * @param signal - Native prompt admission cancellation.
   * @returns Native Session acknowledgement.
   */
  async promptSearch(request: SessionPromptRequest, signal: AbortSignal): Promise<SessionPromptValue> {
    signal.throwIfAborted()
    if (request.mode !== 'queue' || request.content.length !== 1 || request.content[0]?.type !== 'text'
      || !request.content[0].text.trim()) throw new Error('Expected one queued search question')
    const agent = this.ctx.get('agents')?.get(request.sessionId)
    const partners = this.ctx.get('aevoraCompanions')
    const controller = this.ctx.get('sessionController')
    if (!agent || !partners || !controller
      || partners.cardForChat(agent.session)?.partnerId !== partners.selected() || agent.status !== 'idle'
      || agent.inbox.nextTurn.length || agent.inbox.nextStep.length) throw new Error('An idle, selected companion chat is required')
    const release = bindCompanionSearchTurn(this.ctx, agent, request.requestId)
    try {
      const ack = await controller.prompt(request, signal)
      void agent.whenIdle().then(release, release)
      return ack
    } catch (error) {
      release()
      throw error
    }
  }

  /**
   * @param ctx - Host context that owns the Profile and Loader.
   * @param config - Profile controls and bounds for one Douyin read activity.
   */
  constructor(ctx: Context, config: ReturnType<typeof Config>) {
    super(ctx, 'aevoraControl')
    ctx.inject(['profileContext', 'storageDomain', 'workspaceRegistry', 'sessionController', 'agents', 'sessions',
      'goals', 'subagents', 'llm'], installMissions)
    ctx.inject(['sessionProjections', 'sessionPersistence', 'sessions', 'workspaceRegistry'], scope =>
      installUsage(scope, config.usagePrices))
    this.activity = new CompanionActivity(ctx, () => ({ diary: config.diaryEnabled.get(), reading: config.readingEnabled.get() }))
    ctx.inject(['sessions', 'sessionPersistence'], scope => {
      installPersonalSourcePolicy(scope)
      const readEvidence = installPreferenceFeedback(scope)
      scope.inject(['agentDefaultModel', 'agents', 'aevoraCompanions', 'commands', 'consciousOceanReplyPreferences', 'llm', 'memory',
        'profileContext', 'schedule', 'sessionController', 'storageDomain'], dream => (
        installMemoryDream(dream, config.memoryDream, config.memoryDreamEnabled, readEvidence,
          listener => ctx.on('loader/volatile-update', listener))
      ))
    })
    ctx.inject(['agents', 'memory'], scope => {
      scope.on('agent/turn-stopping', async ({ agent, turn }) => {
        const events = agent.session.snapshotEvents()
        const start = events.findLast(event => event.type === 'turn/start' && event.data.turn === turn)
        if (!start) return
        const message = events.findLast(event => event.seq > start.seq && event.type === 'user/message'
          && event.data.source.kind === 'user' && 'rpcId' in event.data.source)
        if (!message) return
        try {
          await scope.memory.learnConversationPreference(agent.session, message.seq)
        } catch (error) {
          scope.logger.warn('Aevora could not save the conversation preference', error)
        }
      }, { global: true })
    })
    ctx.inject(['commands', 'profileContext', 'skills', 'storageDomain', 'systemPrompt'], installToolExperience)
    const showBubble = () => config.petEnabled.get() && config.petText.get() !== 'off' && config.petProactive.get()
    ctx.plugin(CompanionDraftGrants, { showBubble })
    const readingLifetime = new AbortController()
    ctx.effect(() => () => readingLifetime.abort(), 'aevora-control: stop public page reads')
    ctx.provide('aevoraActivityPage', activityPageReader(readingLifetime.signal))
    whileEnabled(ctx, 'aevoraReadingEnabled', config.readingEnabled, scope => {
      scope.plugin(ReadingActivities, {
        current: () => config.petBinding.get(),
        proactive: () => config.petProactive.get(),
        showBubble,
        watch: listener => ctx.on('loader/volatile-update', paths => {
          if (paths.some(([field]) => field === 'petBinding' || field === 'petProactive' && config.petProactive.get())) listener()
        }),
      })
    })
    ctx.plugin(QqOwnerDialogue, config.qqContext)
    whileEnabled(ctx, 'aevoraQqEnabled', config.qqEnabled, scope => { scope.plugin(QqSocial, config.qqContext) })
    whileEnabled(ctx, 'aevoraDiaryEnabled', config.diaryEnabled, scope => {
      scope.inject(['sessionProjections', 'sessions', 'sessionController', 'aevoraCompanions'], installDiaryRecall)
      scope.inject(['agents', 'aevoraCompanions', 'commands', 'llm', 'sessions'], diary => installCompanionDiary(diary, config.diary))
    })
    ctx.inject(['schedule', 'aevoraCompanionGrants', 'aevoraCompanions', 'sessionController'], (scope) => {
      scope.effect(() => scope.schedule.registerHostWake(SYNTHETIC_DRAFT_RECEIVER, async (wake) => {
        const outcome = await scope.aevoraCompanionGrants.consumeScheduled(wake, prepareSyntheticDraft)
        if (outcome.kind === 'deferred') return outcome
        if (outcome.kind === 'denied') {
          if (outcome.reason === 'unavailable') throw new Error(`Draft receiver unavailable for ${wake.scheduleId}`)
          scope.logger.info(`Synthetic draft ${wake.scheduleId} declined: ${outcome.reason}`)
        }
      }))
      scope.effect(() => scope.schedule.registerHostWake(PAGE_EXPLORATION_RECEIVER, async (wake) => {
        const outcome = await scope.aevoraCompanionGrants.startPageExploration(wake)
        if (outcome.kind === 'denied') {
          if (outcome.reason === 'unavailable') throw new Error('Fixed page reader unavailable')
          scope.logger.info(`Fixed page exploration ${wake.scheduleId} declined: ${outcome.reason}`)
        }
      }))
      scope.effect(() => scope.schedule.registerHostWake(SYNTHETIC_EXPLORATION_RECEIVER, async (wake) => {
        const outcome = await scope.aevoraCompanionGrants.consumeExploration(wake, readSyntheticExploration)
        if (outcome.kind === 'denied') {
          if (outcome.reason === 'unavailable') throw new Error(`Exploration receiver unavailable for ${wake.scheduleId}`)
          scope.logger.info(`Synthetic exploration ${wake.scheduleId} declined: ${outcome.reason}`)
        }
      }))
    })
    ctx.inject(['agents', 'aevoraCompanions', 'sessionProjections', 'systemPrompt'], installCompanionMessageContext)
    whileEnabled(ctx, 'aevoraDouyinEnabled', config.douyinEnabled, enabled => {
      enabled.inject(['agents', 'attachments', 'aevoraCompanions', 'commands', 'profileContext', 'sessions', 'storageDomain', 'tools'], scope => {
        scope.effect(() => installDouyinRead(scope, config.douyinRead), 'aevora-control: Douyin browsing and favorites')
      })
    })
    ctx.inject(['settings'], (scope) => {
      scope.effect(() => scope.settings.configure({ auto: false }, this.ctx.fiber), 'aevora-control: pet settings')
    })
    ctx.inject(['agents', 'attachments', 'sessions', 'sessionProjections'], (scope) => {
      scope.effect(() => installKeyFrameRetention(scope), 'aevora-control: Desktop key-frame retention')
    })
    ctx.plugin(WindowObservationContext)
    ctx.inject(['agents', 'aevoraWindowObservation', 'tools'], (scope) => {
      scope.effect(() => installTextCompanionship(scope), 'aevora-control: Desktop text companionship')
    })
  }
}

export default AevoraControlService
