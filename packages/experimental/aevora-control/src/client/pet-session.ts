/** Reuse the primary Client's Workspace, Session, and Chat services for the desktop pet. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionBinding, SessionListState, SessionReference, SubmissionHandle } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceSnapshot, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-experimental-aevora-identity/client'
import type { CompanionVoice } from '@deepseek-ai/dsh-experimental-client-ui-voice-input/client'
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { z } from 'zod'
import type { ObservationAnnouncement } from '../observation-sharing.ts'
import { petChanges, petPlan, petPreferences, type PetControls, type PetDevices, type PetPreferences } from './pet-modes.ts'
import { projectPetReply, type PetDelivery, type PetReplyRequest } from './pet-reply.ts'
import { companionMessageSchema, type CompanionMessage } from '../companion-message.ts'
import { petBindingSchema as bindingSchema, samePetBinding as sameBinding, type PetBinding } from '../pet-binding.ts'

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    aevoraPet: true
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Observation speech for the active desktop pet and its retained Session. */
    aevoraPetObservationVoice: Pick<DesktopPetSessions, 'announceObservation' | 'reviewNote' | 'announceReview'>
  }
}

/** Desktop-owned relay for the lifetime of a single pet window. */
export interface DesktopPetBridge {
  /** @param listener - Consumer of local window events. @returns Unsubscribe function. */
  subscribe(listener: (id: number, event: unknown) => void): () => void
  /** @param id - Window instance. @param snapshot - State to display in that window. */
  publish(id: number, snapshot: object): Promise<void>
}

const idSchema = z.string().max(256)
/** Settings read from the active Aevora Profile. */
export interface DesktopPetSettings extends Partial<PetPreferences> {
  readonly petBinding: PetBinding
  readonly readingEnabled?: boolean
  readonly diaryEnabled?: boolean
  readonly memoryDreamEnabled?: boolean
  readonly qqEnabled?: boolean
  readonly douyinEnabled?: boolean
  readonly petEnabled: boolean
  readonly petCompletion: 'visible' | 'spoken'
}
const emptyBinding: PetBinding = { workspaceId: '', sessionId: '' }
const commandBase = { binding: bindingSchema, token: z.uuid() }
const expectedTarget = { ...commandBase, workspaceId: idSchema }
const petEvent = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('attach') }),
  z.object({ kind: z.literal('detach') }),
  z.object({ kind: z.literal('companion-message'), message: companionMessageSchema }),
  z.object({ kind: z.literal('catalogue'), shown: z.boolean() }),
  z.object({ kind: z.literal('bind'), ...commandBase, next: bindingSchema }),
  z.object({ kind: z.literal('open'), ...commandBase, messageId: z.uuid().optional() }),
  z.object({ kind: z.literal('observe'), ...commandBase }),
  z.object({ kind: z.literal('new'), ...expectedTarget }),
  z.object({ kind: z.literal('send'), ...expectedTarget, text: z.string().trim().min(1).max(32_000) }),
  z.object({ kind: z.literal('voice'), binding: bindingSchema,
    action: z.enum(['start', 'confirm', 'cancel', 'startMicrophone', 'stopMicrophone', 'startSpeaker', 'stopSpeaker', 'quiet', 'textOnly', 'end']) }),
])
type PetCommand = Extract<z.infer<typeof petEvent>, { kind: 'bind' | 'new' | 'send' }>
type PetVoiceCommand = Extract<z.infer<typeof petEvent>, { kind: 'voice' }>

/** Primary Client controls for the companion's Session-bound observation dialog. */
export interface PetObservationDialog {
  open(sessionId: SessionId, viewId: string): void
  close(sessionId: SessionId): void
}
type PetVoice = Pick<CompanionVoice, 'state' | 'start' | 'confirm' | 'setMicrophone' | 'setSpeaker'
  | 'stop' | 'settleStop' | 'announceCompletion' | 'announceObservation'>

type NoticeKind = 'bindingUnavailable' | 'sessionUnavailable' | 'workspaceUnavailable' | 'defaultUnavailable'
  | 'bindingChanged' | 'bindingFailed' | 'createFailed' | 'attachFailed' | 'createdUnbound' | 'created'
  | 'sendRejected' | 'sendUnknown' | 'sent'
interface Notice {
  readonly kind: NoticeKind
  readonly sessionId?: string
  readonly requestId?: string
}

interface OpenPet {
  readonly id: number
  readonly lifetime: AbortController
  readonly commands: Set<string>
  catalogue: boolean
  session?: PetSession
  reply?: PendingReply
  companionMessage?: CompanionMessage
  opened?: string
  completion?: AbortController
  observationSpeech?: AbortController
  quiet?: boolean
  voiceBinding?: PetBinding
  failedStop?: PetVoice
  failedDevices?: Set<'stopMicrophone' | 'stopSpeaker'>
  voiceIssue?: 'voiceSessionRequired' | 'voiceUnavailable' | 'petSaveFailed'
}

interface PendingReply extends PetReplyRequest {
  completion: 'pending' | 'handled'
  binding: PetBinding
  sessionId: SessionId | undefined
  requestId: SubmissionHandle['requestId'] | undefined
  delivery: PetDelivery
}

interface PetSession {
  readonly reference: SessionReference
  binding?: SessionBinding
  chat?: ObservableSnapshot<ChatSnapshot | undefined>
  identity?: ObservableSnapshot<unknown>
  unsubscribe?: () => void
  failed?: boolean
}

const attachFailure = z.object({
  rpcError: z.object({
    code: z.literal('session/workspace-attach-failed'), details: z.object({ sessionId: idSchema }),
  }),
})

function eligibleSessions(list: SessionListState, workspaces: WorkspaceSnapshot) {
  const archived = new Set(workspaces.archivedSessionIds)
  return list.ids.map(id => list.byId[id]).filter(row => row !== undefined).filter(row => row.origin !== 'subagent'
    && row.formatStatus !== 'migration-required' && !archived.has(row.id))
}

function ownerOf(id: SessionId, workspaces: readonly WorkspaceView[]): WorkspaceView | undefined {
  const owners = workspaces.filter(row => row.sessionIds.includes(id))
  return owners.length === 1 ? owners[0] : undefined
}

function latestMessage(chat: ChatSnapshot | undefined) {
  const node = chat?.legacy.nodes.findLast(candidate => (candidate.kind === 'user' || candidate.kind === 'assistant'
    || candidate.kind === 'steering') && candidate.messageId !== undefined)
  if (node === undefined || (node.kind !== 'user' && node.kind !== 'assistant' && node.kind !== 'steering')) return undefined
  const parts = node.kind === 'assistant' ? node.blocks.filter(block => block.kind === 'text').map(block => block.text)
    : node.content.filter(block => block.type === 'text').map(block => block.text)
  return { id: node.messageId, seq: node.seq, text: parts.join('\n').slice(0, 420) }
}

/** One pet's binding and transient view, backed by the original Profile and Chat projection. */
export class DesktopPetSessions {
  private readonly form
  private readonly sessionStatus
  private current: OpenPet | undefined
  private identity: Context['aevoraRoleCard'] | undefined
  private voice: PetVoice | undefined
  private notice: Notice | undefined
  private settled: string | undefined
  private busy = false
  private scheduled = false
  private theme: 'light' | 'dark' | 'azure-bloom' | 'aevora' | 'aevora-rain' | 'aevora-whale' | undefined
  private readonly unsubscribe: () => void
  private voiceRelease: Promise<void> | undefined
  private readonly announcements = new Set<Promise<void>>()

  private saving = false
  private readonly devices = createSnapshotStore<PetDevices>({
    windowId: undefined, ready: false, active: false, microphone: false, speaker: false,
    canEnable: false, stopping: false, unconfirmed: false, saving: false,
  })

  /** Device switches operate only on an existing voice session in the displayed pet window. */
  readonly controls: PetControls = {
    devices: this.devices,
    end: windowId => {
      const pet = this.current
      if (pet?.id !== windowId) return
      this.interruptVoice(pet, true)
      this.schedule()
    },
    device: (windowId, device, enabled) => {
      const pet = this.current
      if (pet?.id !== windowId || !pet.voiceBinding) return
      const action = device === 'microphone' ? enabled ? 'startMicrophone' : 'stopMicrophone'
        : enabled ? 'startSpeaker' : 'stopSpeaker'
      this.changeVoice(pet, { kind: 'voice', action, binding: pet.voiceBinding })
    },
    apply: (changes, revision, stop, windowId) => this.applyPreferences(changes, revision, stop, windowId),
  }

  private updateDevices(pet?: OpenPet, canEnable = false): void {
    const voice = pet?.voiceBinding && this.voice?.state.getSnapshot()
    const next: PetDevices = {
      windowId: pet?.id, active: !!pet?.voiceBinding || !!pet?.completion || !!pet?.observationSpeech,
      ready: voice?.phase === 'ready', microphone: !!voice?.microphone, speaker: !!voice?.speaker,
      canEnable, stopping: !!this.voiceRelease, unconfirmed: !!pet?.failedStop || !!pet?.failedDevices?.size,
      saving: this.saving,
    }
    const previous = this.devices.getSnapshot()
    if ((Object.keys(next) as (keyof PetDevices)[]).some(key => previous[key] !== next[key])) this.devices.set(next)
  }

  private async applyPreferences(changes: Partial<PetPreferences>, revision: number | undefined, stop: boolean, windowId?: number) {
    const pet = this.current
    const form = this.form.getSnapshot()
    if (windowId !== pet?.id || form.revision !== revision) return false
    if (stop && pet) {
      pet.quiet = true
      delete pet.companionMessage
      this.interruptVoice(pet, true)
      this.schedule()
    }
    if (revision === undefined || this.saving || form.status !== 'ready' || !form.value?.petEnabled || !form.writable) return false
    this.saving = true
    this.updateDevices(pet)
    const current = petPreferences(form.value)
    const next = { ...current, ...changes }
    const keys = petChanges(current, changes)
    try {
      const saved = !keys.length || await this.form.mutate(keys.map(key => ({
        op: 'set' as const, path: [key], value: next[key],
      })), revision)
      if (stop) await this.voiceRelease
      if (!saved || this.current !== pet || pet?.failedStop) return false
      if (pet && (stop || changes.petAnnouncements === true)) delete pet.quiet
      if (changes.petAnnouncements === true && this.voice?.state.getSnapshot().phase === 'quiet') {
        // Clear the inactive quiet indicator without starting a new voice run.
        this.voice.stop(false)
      }
      if (pet?.voiceIssue === 'petSaveFailed') delete pet.voiceIssue
      return true
    } catch (error) {
      this.ctx.logger.warn('desktop pet: preferences could not be confirmed', error)
      return false
    } finally {
      this.saving = false
      if (this.current) this.schedule()
      else this.updateDevices()
    }
  }

  /** @param ctx - Primary Client services. @param bridge - Local window relay.
   * @param completionText - Localized announcement sampled at completion.
   * @param observations - Desktop-only observation launcher for the bound Session.
   * @param revealCompanion - Select the saved discovery row once the target chat is open.
   */
  constructor(private readonly ctx: Context, private readonly bridge: DesktopPetBridge, private readonly completionText: () => string,
    private readonly observations?: PetObservationDialog,
    private readonly revealCompanion?: (message: CompanionMessage | undefined) => void) {
    this.form = ctx.configForms.get<DesktopPetSettings>('aevora-control')
    this.sessionStatus = ctx.get('uiSession')?.sessionStatus
    const changed = (): void => { this.schedule() }
    const disposers = [this.form.subscribe(() => { this.revealCompanion?.(undefined); changed() }),
      ctx.sessions.list.subscribe(changed), ctx.workspaces.list.subscribe(() => {
        // Stop before a later baseline can replace an error in the queued view update.
        if (this.current && ctx.workspaces.list.getSnapshot().state === 'error') this.interruptVoice(this.current)
        changed()
      }),
      bridge.subscribe((id, raw) => { this.receive(id, raw) })]
    if (this.sessionStatus !== undefined) disposers.push(this.sessionStatus.subscribe(changed))
    this.unsubscribe = () => { for (const dispose of disposers) dispose() }
  }

  /** @param active - Resolved main-window palette. Unknown themes use the ordinary pet styling. */
  setTheme(active: string | undefined): void {
    const theme = active === 'light' || active === 'dark' || active === 'azure-bloom' || active === 'aevora'
      || active === 'aevora-rain' || active === 'aevora-whale' ? active : undefined
    if (theme === this.theme) return
    this.theme = theme
    this.schedule()
  }

  /** @param identity - Optional Identity client service. @returns Remove this Identity observer. */
  useIdentity(identity: Context['aevoraRoleCard']): () => void {
    this.identity = identity
    const off = identity.subscribe(() => { this.schedule() })
    this.schedule()
    return () => { off(); this.identity = undefined; this.schedule() }
  }

  /** @param voice - Installed native voice. @returns Withdraw the companion's access and release its activity. */
  useVoice(voice: PetVoice): () => void {
    this.voice = voice
    const off = voice.state.subscribe(() => {
      const state = voice.state.getSnapshot()
      if (this.current !== undefined && this.current.voiceBinding !== undefined && (state.phase !== 'ready' || !state.speaker)) {
        this.cancelCompletion(this.current)
        this.current.observationSpeech?.abort()
      }
      this.schedule()
    })
    this.schedule()
    return () => {
      off()
      if (this.voice !== voice) return
      if (this.current !== undefined) {
        this.interruptVoice(this.current, true)
        delete this.current.failedStop
      }
      this.voice = undefined
      this.schedule()
    }
  }

  /**
   * Offer an observation from the trusted activity owner to the bound companion.
   * @param announcement - Retained summary and its original Session.
   * @param signal - Lifetime of this particular speech grant.
   * @returns When the announcement has settled or was declined.
   */
  announceObservation(announcement: ObservationAnnouncement, signal: AbortSignal): Promise<void> {
    return this.speakObservation(announcement.sessionId, announcement.summary, signal, false)
  }

  /**
   * Resolve the optional note from the exact completed reply to a retained frame.
   * @param sessionId - Session currently bound to the pet.
   * @param operationId - Retained frame's request identifier.
   * @returns A bounded share candidate from that reply.
   */
  reviewNote(sessionId: SessionId, operationId: string): string | undefined {
    const pet = this.current
    const session = pet?.session
    if (session?.reference.sessionId !== sessionId || pet?.quiet === true || this.form.getSnapshot().value?.petProactive === false) return undefined
    const chat = session.chat?.getSnapshot()
    const forRequest = (id: string) => projectPetReply({ token: id, title: '', sessionId, delivery: 'queued',
      requestId: `approved-image/${id}` as SubmissionHandle['requestId'],
    }, chat, false)
    const first = forRequest(operationId)
    const reply = first.phase === 'unfinished' ? forRequest(`${operationId}:review-retry`) : first
    if (reply.phase !== 'replied') return undefined
    const note = /^主动分享[：:][ \t]*([^\r\n]+)(?:\r?\n|$)/u.exec(reply.text ?? '')?.[1]?.trim()
    return note && note !== '无' && note.length <= 80 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(note) ? note : undefined
  }

  /**
   * Use the idle pet speaker for a note independently approved in the playback review.
   * @param sessionId - The pet's original Session.
   * @param summary - The exact note shown for native consent.
   * @param signal - Review, playback and foreground lifetime.
   * @returns Settlement of the one-shot output.
   */
  announceReview(sessionId: string, summary: string, signal: AbortSignal): Promise<void> {
    return this.speakObservation(sessionId, summary, signal, true)
  }

  private speakObservation(sessionId: string, summary: string, signal: AbortSignal, speakerOnly: boolean): Promise<void> {
    const pet = this.current
    const voice = this.voice
    const bound = pet?.session?.binding?.sessionId
    const settings = this.form.getSnapshot()
    if (signal.aborted || pet === undefined || voice === undefined || pet.quiet === true || this.busy
      || this.voiceRelease || pet.failedStop || this.ctx.workspaces.list.getSnapshot().state !== 'idle'
      || pet.observationSpeech !== undefined || bound === undefined || bound !== sessionId
      || settings.value?.petAnnouncements === false || settings.value?.petProactive === false
      || settings.status !== 'ready' || settings.value?.petEnabled !== true || settings.value.petBinding.sessionId !== sessionId
      || (!speakerOnly && (pet.voiceBinding === undefined || !sameBinding(pet.voiceBinding, settings.value.petBinding)))) {
      return Promise.resolve()
    }
    const cancellation = new AbortController()
    const lifetime = AbortSignal.any([signal, cancellation.signal, pet.lifetime.signal])
    pet.observationSpeech = cancellation
    const announcementTask = Promise.resolve().then(async () => {
      if (lifetime.aborted) return
      if (speakerOnly) await voice.announceCompletion(summary, lifetime)
      else await voice.announceObservation(bound, summary, lifetime)
    }).finally(() => {
      delete pet.observationSpeech
      this.announcements.delete(announcementTask)
      this.schedule()
    })
    this.announcements.add(announcementTask)
    this.schedule()
    return announcementTask
  }

  /** Withdraw local entry points and join releases started by this window.
   * @returns Settlement after companion voice and notifications have been released.
   */
  async dispose(): Promise<void> {
    this.unsubscribe()
    this.close()
    await Promise.allSettled([this.voiceRelease, ...this.announcements])
  }

  private close(): void {
    const pet = this.current
    this.current = undefined
    if (pet === undefined) return
    pet.lifetime.abort()
    this.releaseSession(pet)
    this.updateDevices()
  }

  private releaseSession(pet: OpenPet): void {
    this.releaseVoice(pet, true)
    const session = pet.session
    delete pet.session
    if (session !== undefined) this.observations?.close(session.reference.sessionId)
    session?.unsubscribe?.()
    session?.reference.release()
  }

  private interruptVoice(pet: OpenPet, retry = false): void {
    if (pet.reply) pet.reply.completion = 'handled'
    this.releaseVoice(pet, retry)
  }

  private releaseVoice(pet: OpenPet, retry = false): void {
    this.cancelCompletion(pet)
    pet.observationSpeech?.abort()
    const voice = this.voice
    const owned = pet.voiceBinding !== undefined
    delete pet.voiceBinding
    delete pet.failedDevices
    delete pet.voiceIssue
    if (!voice || this.voiceRelease || (!owned && !(retry && pet.failedStop === voice))) return
    delete pet.failedStop
    const release = this.stopVoice(pet, voice).finally(() => {
      this.voiceRelease = undefined
      this.schedule()
    })
    this.voiceRelease = release
  }

  private async stopVoice(pet: OpenPet, voice: PetVoice): Promise<void> {
    try {
      voice.stop(pet.quiet === true)
      await voice.settleStop()
    } catch (error) {
      if (this.voice === voice) pet.failedStop = voice
      this.ctx.logger.warn('desktop pet: voice release could not be confirmed', error)
    }
  }

  private cancelCompletion(pet: OpenPet): void {
    pet.completion?.abort()
    delete pet.completion
  }

  private receive(id: number, raw: unknown): void {
    const parsed = petEvent.safeParse(raw)
    if (!parsed.success) return
    const event = parsed.data
    if (event.kind === 'attach') {
      if (this.current?.id !== id) {
        this.close()
        this.current = { id, lifetime: new AbortController(), commands: new Set(), catalogue: false }
      }
      this.schedule()
      return
    }
    const pet = this.current
    if (pet?.id !== id) return
    if (event.kind === 'detach') { this.close(); return }
    if (event.kind === 'catalogue') { pet.catalogue = event.shown; this.schedule(); return }
    if (event.kind === 'companion-message') {
      const settings = this.form.getSnapshot().value
      if (!pet.quiet && settings?.petText !== 'off' && settings?.petProactive !== false
        && settings?.petBinding.sessionId === event.message.sessionId) {
        pet.companionMessage = event.message
        this.schedule()
      }
      return
    }
    if (event.kind === 'voice') { this.changeVoice(pet, event); return }
    if (event.kind === 'open' || event.kind === 'observe') {
      const binding = this.form.getSnapshot().value?.petBinding ?? emptyBinding
      if (!sameBinding(binding, event.binding)) { this.notice = { kind: 'bindingChanged' }; this.schedule(); return }
      const target = this.target(binding)
      if (target.workspaces.state !== 'idle' || target.session === undefined) {
        this.notice = { kind: 'sessionUnavailable' }
        this.schedule()
        return
      }
      if (event.kind === 'open') {
        const message = event.messageId === undefined ? undefined : pet.companionMessage
        if (event.messageId !== undefined && (message?.id !== event.messageId || message.sessionId !== target.session.id)) return
        try {
          this.ctx.uiWorkspace.openSession(target.session.id)
          this.revealCompanion?.(message)
          if (!this.busy) this.notice = undefined
          pet.opened = event.token
        } catch (error: unknown) {
          this.ctx.logger.warn('desktop pet: could not open the bound session', error)
          this.notice = { kind: 'sessionUnavailable' }
        }
        this.schedule()
      } else if (!this.busy && this.observations !== undefined && pet.session?.binding?.sessionId === target.session.id) {
        this.ctx.uiWorkspace.openSession(target.session.id)
        this.observations.open(target.session.id, event.token)
      }
      return
    }
    if (this.busy || pet.commands.has(event.token)) return
    pet.commands.add(event.token)
    const reply: PendingReply | undefined = event.kind === 'send' ? {
      token: event.token, title: event.text.replace(/\s+/g, ' ').slice(0, 96), binding: event.binding,
      sessionId: undefined, requestId: undefined, delivery: 'sending', completion: 'pending',
    } : undefined
    if (reply !== undefined) { this.cancelCompletion(pet); delete pet.companionMessage; pet.reply = reply }
    this.busy = true
    this.notice = undefined
    this.schedule()
    void this.run(pet, event).then((notice) => {
      this.notice = notice
      if (reply !== undefined) reply.delivery = notice?.kind === 'sent' ? 'queued' : notice?.kind === 'sendUnknown' ? 'unknown' : 'failed'
    }).catch(() => {
      this.notice = { kind: event.kind === 'bind' ? 'bindingFailed' : 'bindingUnavailable' }
      if (reply !== undefined) reply.delivery = 'failed'
    }).finally(() => { this.busy = false; this.settled = event.token; this.schedule() })
  }

  private changeVoice(pet: OpenPet, event: PetVoiceCommand): void {
    const form = this.form.getSnapshot()
    const binding = form.value?.petBinding ?? emptyBinding
    if (!sameBinding(binding, event.binding) || (pet.voiceBinding && !sameBinding(pet.voiceBinding, binding))) return
    const voice = this.voice
    const action = event.action
    delete pet.voiceIssue
    if (action === 'quiet' || action === 'textOnly') {
      const changes = action === 'textOnly' ? petPlan('quiet').changes
        : { ...petPlan('focus').changes, ...(form.value?.petText === 'off' && { petText: 'off' as const }) }
      void this.applyPreferences(changes, form.revision, true, pet.id).then(saved => {
        if (!saved && this.current === pet && !this.saving) {
          pet.voiceIssue = 'petSaveFailed'
          this.schedule()
        }
      })
    } else if (action === 'cancel' || action === 'end') {
      if (pet.voiceBinding || pet.failedStop) this.interruptVoice(pet, true)
    } else if (action === 'stopMicrophone' || action === 'stopSpeaker') {
      if (pet.voiceBinding && voice) {
        const microphone = action === 'stopMicrophone'
        try {
          if (microphone) voice.setMicrophone(false)
          else {
            this.cancelCompletion(pet)
            pet.observationSpeech?.abort()
            voice.setSpeaker(false)
          }
          if (voice.state.getSnapshot()[microphone ? 'microphone' : 'speaker']) (pet.failedDevices ??= new Set()).add(action)
          else pet.failedDevices?.delete(action)
        } catch (error) {
          (pet.failedDevices ??= new Set()).add(action)
          this.ctx.logger.warn('desktop pet: device release could not be confirmed', error)
        }
      }
    } else {
      const target = this.target(binding)
      const sessionId = target.session?.id
      const session = pet.session
      if (this.voiceRelease || pet.failedStop || pet.failedDevices?.size || this.saving) return
      if (!target.ready || form.status !== 'ready' || !form.writable || !form.value?.petEnabled || !voice || this.busy) {
        pet.voiceIssue = 'voiceUnavailable'
      } else if (!sessionId || !session?.binding || session.failed || session.reference.sessionId !== sessionId
        || session.binding.session.getSnapshot().removed) {
        pet.voiceIssue = 'voiceSessionRequired'
      } else if (action === 'start') {
        const { phase } = voice.state.getSnapshot()
        if (phase === 'idle' || phase === 'quiet') this.startVoice(pet, voice, sessionId, { ...binding })
      } else if (pet.voiceBinding) {
        if (action === 'confirm') voice.confirm(sessionId)
        else if (action === 'startMicrophone') voice.setMicrophone(true)
        else voice.setSpeaker(true)
      }
    }
    this.schedule()
  }

  private startVoice(pet: OpenPet, voice: PetVoice, sessionId: SessionId, binding: PetBinding): void {
    delete pet.quiet
    this.cancelCompletion(pet)
    pet.voiceBinding = binding
    voice.start(sessionId, (requestId, transcript) => {
      const reply: PendingReply = { binding, sessionId, requestId, token: requestId,
        title: transcript.replace(/\s+/g, ' ').slice(0, 96), delivery: 'sending', completion: 'handled' }
      if (this.current === pet && pet.voiceBinding === binding) {
        this.cancelCompletion(pet)
        pet.observationSpeech?.abort()
        delete pet.companionMessage
        pet.reply = reply
        this.schedule()
      }
      return (delivery) => { reply.delivery = delivery; this.schedule() }
    })
  }

  private target(binding: PetBinding) {
    const list = this.ctx.sessions.list.getSnapshot()
    const workspaces = this.ctx.workspaces.list.getSnapshot()
    const sessions = eligibleSessions(list, workspaces)
    const workspace = workspaces.items.find(row => row.workspaceId === binding.workspaceId)
    const session = sessions.find(row => row.id === binding.sessionId)
    const owner = session === undefined ? undefined : ownerOf(session.id, workspaces.items)
    const destination = binding.workspaceId === '' ? owner : workspace
    const validSession = session !== undefined && (binding.workspaceId === '' || workspace?.sessionIds.includes(session.id))
    const ready = list.phase === 'ready' && workspaces.phase === 'ready' && workspaces.state === 'idle'
    return { ready, workspaces, sessions, workspace, destination, session: validSession ? session : undefined }
  }

  private schedule(): void {
    if (this.current === undefined || this.scheduled) return
    this.scheduled = true
    queueMicrotask(() => {
      this.scheduled = false
      const pet = this.current
      if (pet !== undefined) this.publish(pet)
    })
  }

  private publish(pet: OpenPet): void {
    const form = this.form.getSnapshot()
    const binding = form.value?.petBinding ?? emptyBinding
    const automatic = !pet.quiet && form.value?.petAnnouncements !== false
    const proactive = !pet.quiet && form.value?.petProactive !== false
    const text = form.value?.petText ?? 'all'
    if (!automatic || form.value?.petCompletion !== 'spoken') this.cancelCompletion(pet)
    if (!automatic || !proactive) pet.observationSpeech?.abort()
    if (!proactive || text === 'off') delete pet.companionMessage
    const target = this.target(binding)
    if (pet.companionMessage && pet.companionMessage.sessionId !== target.session?.id) delete pet.companionMessage
    const catalogueReady = target.ready
    const unavailable = form.status === 'unavailable' || (form.status === 'ready' && (!form.writable || !form.value?.petEnabled))
    if (unavailable || target.workspaces.state === 'error' || pet.session?.failed
      || pet.session?.binding?.session.getSnapshot().removed || (pet.voiceBinding && !sameBinding(pet.voiceBinding, binding))) {
      this.interruptVoice(pet)
    }
    if (catalogueReady) this.followSession(pet, target.session?.id)
    const session = pet.session
    const usable = catalogueReady && session?.binding !== undefined && !session.failed && !session.binding.session.getSnapshot().removed
    const identity = usable ? this.identity?.effective(session.identity?.getSnapshot()) : undefined
    const selectionProblem = binding.workspaceId !== '' && target.workspace === undefined ? 'workspaceUnavailable'
      : binding.sessionId !== '' && (target.session === undefined || session?.failed === true) ? 'sessionUnavailable' : undefined
    const status = unavailable ? 'unavailable'
      : catalogueReady && form.status === 'ready' ? 'ready' : 'loading'
    const showCatalog = status === 'ready' && pet.catalogue
    const pending = pet.reply
    const adopted = pending?.binding.sessionId === '' && pending.binding.workspaceId === binding.workspaceId
      && pending.sessionId === binding.sessionId
    if (pending !== undefined && ((!sameBinding(pending.binding, binding) && !adopted)
      || (pending.requestId !== undefined && catalogueReady && target.session === undefined))) {
      this.cancelCompletion(pet)
      delete pet.reply
    }
    const chat = usable ? session.chat?.getSnapshot() : undefined
    const waiting = target.session !== undefined
      && this.sessionStatus?.getSnapshot().get(target.session.id)?.pendingInteraction !== undefined
    const reply = pet.reply === undefined ? undefined
      : projectPetReply(pet.reply, session?.reference.sessionId === pet.reply.sessionId ? chat : undefined, waiting)
    if (reply?.phase === 'replied' && pet.reply?.completion === 'pending') {
      pet.reply.completion = 'handled'
      if (automatic && !pet.failedStop && !this.voiceRelease && form.status === 'ready'
        && form.value?.petCompletion === 'spoken' && this.voice !== undefined) {
        const completion = new AbortController()
        pet.completion = completion
        const release = this.voice.announceCompletion(this.completionText(), completion.signal).catch((error: unknown) => {
          if (!completion.signal.aborted) console.warn('desktop pet: completion notification stopped', error)
        }).finally(() => {
          if (pet.completion === completion) delete pet.completion
          this.announcements.delete(release)
          this.schedule()
        })
        this.announcements.add(release)
      }
    }
    const final = reply?.phase === 'replied' || reply?.phase === 'stopped' || reply?.phase === 'unfinished'
    const important = reply?.phase === 'waiting' || reply?.phase === 'failed' || reply?.phase === 'unknown'
      || reply?.phase === 'blocked' || reply?.phase === 'checkSession'
    const visible = important || text === 'all' || (text === 'results' && final)
    this.updateDevices(pet, usable && status === 'ready' && !this.busy && !this.saving)
    void this.bridge.publish(pet.id, {
      status, binding, theme: this.theme, busy: this.busy, settled: this.settled, notice: this.notice,
      catalogue: showCatalog, opened: pet.opened,
      selectionProblem: catalogueReady ? selectionProblem : undefined,
      destination: target.destination === undefined ? undefined : { id: target.destination.workspaceId, title: target.destination.title },
      sessionTitle: target.session?.displayTitle,
      sessionReady: usable,
      observationReady: usable && this.observations !== undefined,
      identity,
      latest: usable ? latestMessage(chat) : undefined,
      reply: pet.companionMessage === undefined ? (!visible && reply
        ? { token: reply.token, sessionId: reply.sessionId, phase: reply.phase, hidden: true } : reply) : {
        token: pet.companionMessage.id, messageId: pet.companionMessage.id, sessionId: pet.companionMessage.sessionId,
        title: pet.companionMessage.speaker, text: pet.companionMessage.text, phase: 'replied', companion: true,
      },
      voice: this.voiceRelease || pet.failedStop ? undefined
        : !automatic && !proactive && !pet.voiceBinding ? { phase: 'quiet', microphone: false, listening: false, speaker: false }
        : pet.voiceBinding === undefined ? undefined : this.voice?.state.getSnapshot(),
      textOnly: !pet.quiet && !automatic && !proactive && text === 'all' && !pet.voiceBinding,
      saving: this.saving,
      voiceIssue: this.voiceRelease ? 'voiceStopping' : pet.failedStop ? 'voiceStopFailed'
        : pet.failedDevices?.size ? 'deviceStopFailed' : pet.voiceIssue,
      suggestions: showCatalog ? target.sessions.map(row => ({
        id: row.id, title: row.displayTitle, current: row.retainedBy.mainView !== undefined,
      })) : [],
      workspaces: showCatalog ? target.workspaces.items.map(row => ({
        id: row.workspaceId, title: row.title, sessions: row.sessionIds,
      })) : [],
    }).catch((error: unknown) => { if (!pet.lifetime.signal.aborted) console.warn('desktop pet: could not update view', error) })
  }

  private followSession(pet: OpenPet, id: SessionId | undefined): void {
    if (pet.session?.reference.sessionId === id) return
    this.releaseSession(pet)
    if (id === undefined) return
    const reference = this.ctx.sessions.retain(id, { source: 'aevoraPet', signal: pet.lifetime.signal })
    const session: PetSession = { reference }
    pet.session = session
    void reference.ready.then((binding) => {
      if (pet.session !== session || pet.lifetime.signal.aborted) return
      session.binding = binding
      session.chat = this.ctx.uiConversation.binding(binding).target('chat')
      session.identity = binding.session.projections.faceOf('aevoraIdentity')
      const changed = (): void => { this.schedule() }
      const off = [session.chat.subscribe(changed), session.identity.subscribe(changed), binding.session.subscribe(changed)]
      session.unsubscribe = () => { for (const dispose of off) dispose() }
    }).catch(() => { session.failed = true }).finally(() => { this.schedule() })
  }

  private async run(pet: OpenPet, action: PetCommand): Promise<Notice | undefined> {
    const form = this.form.getSnapshot()
    const binding = form.value?.petBinding ?? emptyBinding
    const target = this.target(binding)
    if (!sameBinding(binding, action.binding)) return { kind: 'bindingChanged' }
    if (!target.ready) {
      return { kind: 'bindingUnavailable' }
    }
    if (!form.writable) return { kind: 'bindingUnavailable' }
    if (action.kind === 'bind') {
      const next = this.target(action.next)
      if (action.next.workspaceId !== '' && next.workspace === undefined) return { kind: 'workspaceUnavailable' }
      if (action.next.sessionId !== '' && next.session === undefined) return { kind: 'sessionUnavailable' }
      if (!sameBinding(binding, action.next)) this.releaseVoice(pet)
      return await this.save(action.next, form.revision) ? undefined : { kind: 'bindingFailed' }
    }
    if (binding.sessionId !== '' && target.session === undefined) return { kind: 'sessionUnavailable' }
    if (action.kind === 'send' && target.session !== undefined) return this.send(pet, target.session.id, binding, action)
    if (action.workspaceId !== (target.destination?.workspaceId ?? '')) return { kind: 'bindingChanged' }
    const signal = pet.lifetime.signal
    const destination = target.destination ?? (sameBinding(binding, emptyBinding)
      ? await this.ctx.workspaces.initializeDefault(signal) : undefined)
    if (destination === undefined) return { kind: sameBinding(binding, emptyBinding) ? 'defaultUnavailable' : 'workspaceUnavailable' }
    if (signal.aborted) return undefined
    if (!sameBinding(binding, this.form.getSnapshot().value?.petBinding ?? emptyBinding)) return { kind: 'bindingChanged' }
    if (action.kind === 'new') this.releaseVoice(pet)
    let sessionId: SessionId
    try {
      sessionId = await this.ctx.sessions.create({ workspaceId: destination.workspaceId })
    } catch (error) {
      const failure = attachFailure.safeParse(error)
      return failure.success ? { kind: 'attachFailed', sessionId: failure.data.rpcError.details.sessionId } : { kind: 'createFailed' }
    }
    if (this.current !== pet) return { kind: 'createdUnbound', sessionId }
    const nextBinding = { workspaceId: binding.workspaceId, sessionId }
    const reply = pet.reply
    if (action.kind === 'send' && reply?.token === action.token) reply.sessionId = sessionId
    let saved: boolean
    try { saved = await this.save(nextBinding, form.revision) }
    catch { return { kind: 'createdUnbound', sessionId } }
    if (!saved) return { kind: 'createdUnbound', sessionId }
    if (action.kind === 'send' && this.current === pet) return this.send(pet, sessionId, nextBinding, action)
    return { kind: 'created', sessionId }
  }

  private save(binding: PetBinding, revision: number | undefined): Promise<boolean> {
    return this.form.mutate([{ op: 'set', path: ['petBinding'], value: { ...binding } }], revision)
  }

  private async send(pet: OpenPet, sessionId: SessionId, binding: PetBinding,
    action: Extract<PetCommand, { kind: 'send' }>): Promise<Notice> {
    const signal = pet.lifetime.signal
    return this.ctx.sessions.using(sessionId, { source: 'aevoraPet', signal }, async (reference) => {
      const { session } = await reference.ready
      const state = session.getSnapshot()
      if (signal.aborted || state.removed || state.subagent !== null) return { kind: 'sessionUnavailable' }
      const current = this.form.getSnapshot()
      if (!current.writable || current.status !== 'ready') return { kind: 'bindingUnavailable' }
      if (!sameBinding(binding, current.value?.petBinding ?? emptyBinding)) return { kind: 'bindingChanged' }
      pet.observationSpeech?.abort()
      const submission = session.beginSubmission({ mode: 'queue', text: action.text, attachments: [] })
      const reply = pet.reply
      if (reply?.token === action.token) {
        reply.binding = binding
        reply.sessionId = sessionId
        reply.requestId = submission.requestId
        this.schedule()
      }
      try {
        const result = await session.prompt([{ type: 'text', text: action.text }], 'queue', signal, submission.requestId)
        if (result.ok) return { kind: 'sent', sessionId }
        if (result.error.code !== 'gateway/internal') return { kind: 'sendRejected', sessionId }
      } catch { submission.abandon() }
      return { kind: 'sendUnknown', sessionId, requestId: submission.requestId }
    })
  }
}
