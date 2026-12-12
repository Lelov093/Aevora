/** Owns the companion's use of the primary Client microphone and speaker. */
import type { ClientRemote, SessionId } from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { VoiceOutput } from '@deepseek-ai/dsh-client-ui-voice/client'
import type { SpeechSelection } from '@deepseek-ai/dsh-experimental-speech-to-text/types'
import type { createChatConsent } from './chat-consent.ts'
import type { CompanionInput, ContinuousState, ContinuousVoice } from './continuous.ts'
import type { SpeechReadiness } from './readiness.ts'
import { VoicePlaybackReporter } from './playback-reporter.ts'

type VoiceIssue = 'busy' | 'resources' | 'changed' | 'failed' | 'capture'
type PlaybackIssue = 'playbackFailed' | 'playbackTimeout' | 'playbackConnection'
type Submission = CompanionInput['submitted']

/** Device state for the companion, without audio buffers or provider credentials. */
export interface CompanionVoiceState {
  readonly phase: 'idle' | 'consent' | 'preparing' | 'ready' | 'quiet'
  readonly microphone: boolean
  readonly listening: boolean
  /** Quantized microphone level sampled only during listening. */
  readonly level?: number | undefined
  readonly speaker: boolean
  readonly issue?: VoiceIssue | undefined
  readonly playbackIssue?: PlaybackIssue | undefined
}

interface Selection {
  readonly selection: SpeechSelection
  readonly sampleRate: number
}

interface StartVoice {
  readonly sessionId: SessionId
  readonly selected: Selection
  readonly submitted: Submission
}

interface VoiceRun extends StartVoice {
  readonly activity: AbortController
  readonly reporter: VoicePlaybackReporter
  offPlayback?: () => void
  offReply?: () => void
  output?: Promise<void>
  offOutput?: () => void
  input?: { mode: ContinuousVoice; off: () => void }
  inputRelease?: Promise<void>
}

const idle: CompanionVoiceState = { phase: 'idle', microphone: false, listening: false, speaker: false }

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Native voice controlled by a companion retaining its own Session. */
    voiceCompanion: CompanionVoice
  }
}

/** Keeps one output lease while starting and stopping the existing continuous microphone. */
export class CompanionVoice {
  /** Transient listening, playback and preparation feedback. */
  readonly state = createSnapshotStore<CompanionVoiceState>(idle)
  private consentRequest: StartVoice | undefined
  private run: VoiceRun | undefined
  private stopping: VoiceRun | undefined
  private releasing: Promise<void> | undefined

  /** @param output - Primary Client speaker. @param readiness - Installed recognition providers.
   * @param consent - Native continuous chat consent. @param nativeBusy - Composer capture reservation.
   * @param voiceTurns - Native playback receipt service.
   * @param createInput - Factory using the same Client, Session and selected microphone as the composer.
   */
  constructor(private readonly output: VoiceOutput, private readonly readiness: ObservableSnapshot<SpeechReadiness>,
    private readonly consent: ReturnType<typeof createChatConsent>, private readonly nativeBusy: () => boolean,
    private readonly voiceTurns: Pick<ClientRemote['voiceTurns'], 'observePlayback'>,
    private readonly createInput: (session: SessionId, selected: Selection, input: CompanionInput) => ContinuousVoice) {}

  /** Whether the original composer must leave the device to the companion. */
  get occupied(): boolean { return this.run !== undefined || this.stopping !== undefined || this.releasing !== undefined }

  /** @param sessionId - Retained Session. @param submitted - Observer for native voice prompt admissions. */
  start(sessionId: SessionId, submitted: Submission): void {
    if (this.run !== undefined) return
    this.consentRequest = undefined
    if (this.occupied || this.nativeBusy()) { this.state.set({ ...idle, issue: 'busy' }); return }
    const selected = this.selected()
    if (selected === undefined) { this.state.set({ ...idle, issue: 'resources' }); return }
    const request = { sessionId, selected, submitted }
    if (!this.consent.has(selected.selection.providerId)) {
      this.consentRequest = request
      this.state.set({ ...idle, phase: 'consent' })
      return
    }
    this.activate(request)
  }

  /** @param sessionId - Session named by the visible consent request. */
  confirm(sessionId: SessionId): void {
    const request = this.consentRequest
    if (request === undefined) return
    this.consentRequest = undefined
    if (request.sessionId !== sessionId || !this.matches(request.selected)) {
      this.state.set({ ...idle, issue: 'changed' }); return
    }
    if (this.occupied || this.nativeBusy()) { this.state.set({ ...idle, issue: 'busy' }); return }
    this.consent.confirm(request.selected.selection.providerId, false)
    this.activate(request)
  }

  /** Toggle capture from the current device state. */
  toggleMicrophone(): void { this.setMicrophone(!this.state.getSnapshot().microphone) }

  /** @param enabled - Requested capture state. Repeating a stop must never acquire the device. */
  setMicrophone(enabled: boolean): void {
    const run = this.run
    const state = this.state.getSnapshot()
    if (run === undefined || state.phase !== 'ready' || enabled === (run.input !== undefined)) return
    if (!enabled) {
      this.releaseInput(run)
      this.state.set({ ...state, microphone: false, listening: false, level: undefined })
      return
    }
    if (!this.matches(run.selected)) { this.stop(false, 'changed'); return }
    this.state.set({ ...state, phase: 'preparing' })
    void Promise.resolve(run.inputRelease).then(() => { if (this.run === run) this.openInput(run) })
  }

  /** Toggle playback without changing capture. */
  toggleSpeaker(): void { this.setSpeaker(!this.state.getSnapshot().speaker) }

  /** @param enabled - Requested playback state. Disabling also drops queued speech. */
  setSpeaker(enabled: boolean): void {
    const state = this.state.getSnapshot()
    if (this.run !== undefined && state.phase === 'ready' && enabled !== state.speaker && this.output.setCompanionSpeaker(enabled)) {
      this.state.set({ ...state, speaker: enabled })
    }
  }

  /** @param text - Localized completion notice. @param signal - Companion notification lifetime.
   * @returns After the existing audio owner settles the notice.
   */
  announceCompletion(text: string, signal: AbortSignal): Promise<void> {
    const voice = this.state.getSnapshot()
    if (this.nativeBusy() || (voice.phase !== 'idle' && !(voice.phase === 'ready' && voice.speaker))) return Promise.resolve()
    return this.output.announceCompletion(text, signal)
  }

  /**
   * Use the speaker already authorized for this companion Session.
   * @param sessionId - Session owning the retained observation.
   * @param summary - Approved text for one brief announcement.
   * @param signal - Lifetime of the observation and its pet binding.
   * @returns Settlement of the announcement when the speaker is available.
   */
  announceObservation(sessionId: SessionId, summary: string, signal: AbortSignal): Promise<void> {
    const run = this.run
    const voice = this.state.getSnapshot()
    if (run?.sessionId !== sessionId || signal.aborted || voice.phase !== 'ready' || !voice.speaker || this.nativeBusy()) {
      return Promise.resolve()
    }
    return this.output.announceCompletion(summary, AbortSignal.any([signal, run.activity.signal]))
  }

  /** @param sessionId - Session whose native voice activity was cancelled. */
  cancelSession(sessionId: SessionId): void { if (this.run?.sessionId === sessionId) this.stop() }

  /** @param quiet - Keep the inactive quiet indicator. @param issue - Reason for ending the activity. */
  stop(quiet = false, issue?: VoiceIssue): void {
    this.consentRequest = undefined
    const run = this.run ?? this.stopping
    this.run = undefined
    if (run !== undefined) {
      // Retain the owner for retry if a device throws during synchronous shutdown.
      this.stopping = run
      run.offOutput?.()
      run.offReply?.()
      run.activity.abort()
      try {
        this.releaseInput(run)
      } finally {
        if (run.output !== undefined) this.output.stop('companion', quiet ? 'quiet' : 'voice-ended')
      }
      run.offPlayback?.()
      const release = Promise.allSettled([run.output, run.inputRelease, this.output.settleStop(), run.reporter.settled()]).then(() => {})
      this.stopping = undefined
      this.releasing = release
      void release.then(() => { if (this.releasing === release) this.releasing = undefined })
    }
    this.state.set({ ...idle, phase: quiet ? 'quiet' : 'idle', issue })
  }

  /** @returns Settlement of an already requested release, without stopping the active run. */
  settleStop(): Promise<void> { return this.releasing ?? Promise.resolve() }

  /** Stop the activity and join releases owned by this controller. */
  async dispose(): Promise<void> { this.stop(); await this.settleStop() }

  private selected(): Selection | undefined {
    const { connected, catalog } = this.readiness.getSnapshot()
    if (!connected || catalog === null) return undefined
    const provider = catalog.providers.find(item => item.id === catalog.selection.providerId)
    if (provider?.streaming === undefined || !['ready', 'standby', 'waking'].includes(provider.preparation.phase)) return undefined
    return { selection: catalog.selection, sampleRate: provider.streaming.sampleRate }
  }

  private matches(expected: Selection): boolean {
    const current = this.selected()
    return current?.sampleRate === expected.sampleRate && current.selection.providerId === expected.selection.providerId
      && current.selection.language === expected.selection.language
  }

  private activate(request: StartVoice): void {
    const run: VoiceRun = { ...request, activity: new AbortController(),
      reporter: new VoicePlaybackReporter(this.voiceTurns, request.sessionId) }
    this.run = run
    this.state.set({ ...idle, phase: 'preparing' })
    this.openInput(run)
  }

  private openInput(run: VoiceRun): void {
    if (!this.matches(run.selected)) { this.stop(false, 'changed'); return }
    try {
      const mode = this.createInput(run.sessionId, run.selected, {
        signal: run.activity.signal, submitted: run.submitted, reporter: run.reporter,
        updateLevel: (level) => {
          if (this.run !== run || run.input === undefined) return
          const state = this.state.getSnapshot()
          if (state.listening && state.level !== level) this.state.set({ ...state, level })
        },
        armOutput: () => {
          if (run.output !== undefined) return run.output
          run.output = this.output.arm(run.sessionId, 'companion').then(() => {
            if (this.run !== run) return
            run.offPlayback = this.output.playback.subscribe(() => { run.reporter.observe(this.output.playback.getSnapshot()) })
            run.offReply = this.output.replies.subscribe(() => { this.observeReply(run) })
            this.state.set({ ...this.state.getSnapshot(), speaker: true })
          })
          run.offOutput = this.output.mode.subscribe(() => {
            const output = this.output.mode.getSnapshot()
            if (this.run !== run || (output.session === run.sessionId && (output.busy || output.enabled))) return
            if (run.input?.mode.state.getSnapshot().parallel) {
              run.offPlayback?.(); delete run.offPlayback
              run.offReply?.(); delete run.offReply
              this.state.set({ ...this.state.getSnapshot(), speaker: false, playbackIssue: 'playbackFailed' })
            } else this.stop(false, 'failed')
          })
          return run.output
        },
      })
      run.input = { mode, off: mode.state.subscribe(() => { this.observe(run, mode.state.getSnapshot()) }) }
      mode.start()
    } catch (_failure) { this.stop(false, 'failed') }
  }

  private observe(run: VoiceRun, input: ContinuousState): void {
    if (this.run !== run) return
    if (input.phase === 'paused') {
      const output = this.output.mode.getSnapshot()
      if (run.offPlayback !== undefined && output.enabled && output.session === run.sessionId) {
        this.releaseInput(run)
        this.state.set({ ...this.state.getSnapshot(), phase: 'ready', microphone: false, listening: false,
          issue: input.reason === 'busy' || input.reason === 'resources' || input.reason === 'changed' ? input.reason : 'capture' })
        return
      }
      const issue = input.reason === 'busy' || input.reason === 'resources' || input.reason === 'changed' ? input.reason
        : input.reason === 'stopped' ? undefined : 'failed'
      this.stop(false, issue)
      return
    }
    const state = this.state.getSnapshot()
    const listening = input.phase === 'listening' || input.phase === 'deciding'
    if (input.phase === 'preparing' && state.phase === 'preparing') return
    const next: CompanionVoiceState = { ...state, phase: 'ready', microphone: true, listening,
      level: listening && state.listening ? state.level : undefined, issue: undefined }
    if (state.phase !== next.phase || state.microphone !== next.microphone || state.listening !== next.listening) this.state.set(next)
  }

  private observeReply(run: VoiceRun): void {
    if (this.run !== run) return
    const reply = this.output.replies.getSnapshot()
    const state = this.state.getSnapshot()
    if (reply?.outcome === 'pending' && state.playbackIssue) this.state.set({ ...state, playbackIssue: undefined })
    if (reply?.outcome !== 'failed' && reply?.outcome !== 'retried') return
    const reason = reply.diagnostic?.reason
    const playbackIssue = reason === 'timeout' ? 'playbackTimeout' : reason === 'network' ? 'playbackConnection' : 'playbackFailed'
    this.state.set({ ...state, playbackIssue })
  }

  private releaseInput(run: VoiceRun): void {
    const input = run.input
    if (input === undefined) return
    input.off()
    run.inputRelease = input.mode.dispose()
    delete run.input
  }
}
