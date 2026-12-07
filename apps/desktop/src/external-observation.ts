/** Owns the local selection, expiration, and provider teardown for the Desktop. */
import { randomUUID } from 'node:crypto'
import type {
  EdgeAudioPairing, EdgeReviewState, ExternalObservationState, ExternalWindowImage, ExternalWindowOption, KeyFrameFailure,
  KeyFrameRetentionResult, TextCompanionAnswer, TextCompanionHost, TextCompanionQuestionResult, TextCompanionState,
} from './external-observation-protocol.ts'
import { openEdgeTabAudio, type EdgeTabAudio, type EdgeTabPlaybackSource } from './edge-tab-audio.ts'
import { openEdgeReview, type EdgeReview } from './edge-review.ts'
import type { ExternalWindow, ExternalWindowProvider } from './external-window-provider.ts'

const ACTIVITY_MS = 5 * 60_000
const SWITCH_WINDOW_MS = 60_000
const INTERVAL_MS = 500
const CAPTURE_TIMEOUT_MS = 4_500
const KEY_FRAME_PREVIEW_MS = 60_000

interface Activity {
  readonly purpose: 'observation' | 'key-frame' | 'text'
  readonly window: ExternalWindow
  readonly provider: ExternalWindowProvider
  readonly cancellation: AbortController
  readonly expires: number
  readonly foregroundBy: number
  readonly text?: TextCompanion
  readonly edgeFrame?: true
  timer?: ReturnType<typeof setTimeout>
  audio?: EdgeTabAudio
  audioPending?: AbortController
  frames: number
  started: boolean
}

interface TextCompanion {
  readonly id: string
  readonly viewId: string
  readonly sessionId: string
  readonly host: TextCompanionHost
  readonly window: string
  readonly expiresAt: number
  readonly lifetime: AbortController
  readonly edge: boolean
  phase: 'waiting' | 'observing' | 'paused'
  samples: number
  comparisonReady?: boolean
  lastText?: string
  question?: AbortController
}

interface KeyFramePreview {
  readonly id: string
  readonly window: ExternalWindow
  readonly capturedAt: number
  readonly image: ExternalWindowImage
  readonly timer: ReturnType<typeof setTimeout>
  readonly lifetime: AbortController
  retention: 'ready' | 'pending' | 'used'
}

interface KeyFrameRetention {
  prepare(id: string, capturedAt: number, signal: AbortSignal): Promise<string | null>
  confirm(window: string, title: string, signal: AbortSignal): Promise<boolean>
  commit(id: string, image: ExternalWindowImage, signal: AbortSignal): Promise<'retained' | 'unavailable' | 'unknown'>
  cancel(id: string): void
}

/** One live observation authorized by the primary window. */
export class DesktopExternalObservation {
  private readonly inventory = new Map<string, ExternalWindow>()
  private provider?: Promise<ExternalWindowProvider>
  private pending?: { readonly purpose: Activity['purpose']; readonly controller: AbortController; readonly viewId: string | undefined }
  private activity?: Activity
  private edgeReview?: EdgeReview
  private edgeReviewPending?: AbortController
  private textCompanion?: TextCompanion
  private keyFrame?: KeyFramePreview
  private keyFrameFailure?: KeyFrameFailure
  private readonly lifetime = new AbortController()
  private enabled?: AbortController
  private readonly operations = new Set<Promise<unknown>>()
  private closing?: Promise<void>

  /**
   * @param openProvider - opens the local provider only when requested.
   */
  constructor(private readonly openProvider: () => Promise<ExternalWindowProvider>) {}

  /** Current Host activation lifetime for native decisions that use retained observations. */
  get activation(): AbortSignal | undefined { return this.enabled?.signal }

  /**
   * Apply the Host's Loader availability without starting observation. Revocation drops pending selection and previews.
   * @param available - Whether the observation entry is active in the current Host.
   */
  setAvailable(available: boolean): void {
    if (available && !this.lifetime.signal.aborted) {
      this.enabled ??= new AbortController()
      return
    }
    const previous = this.enabled
    delete this.enabled
    previous?.abort()
    this.inventory.clear()
    this.stop()
  }

  /**
   * Enumerate selectable windows without capturing their contents.
   * @returns Opaque selection rows for the primary Desktop.
   */
  async list(): Promise<readonly ExternalWindowOption[]> {
    const activation = this.activation
    if (activation === undefined) return []
    let sources: readonly ExternalWindow[]
    try {
      const provider = await this.getProvider()
      if (this.activation !== activation) return []
      const signal = AbortSignal.any([activation, AbortSignal.timeout(5000)])
      sources = await this.track(provider.list(signal))
    } catch (error: unknown) {
      if (this.activation !== activation) return []
      throw error
    }
    if (this.activation !== activation) return []
    this.inventory.clear()
    return sources.map((window) => {
      const id = randomUUID()
      this.inventory.set(id, window)
      return { id, label: window.label, ...window.edge ? { edge: true as const } : {} }
    })
  }

  /**
   * Confirm an inventory entry through the native Desktop before starting the activity.
   * @param id - Row from the most recent inventory.
   * @param confirm - Foreground native confirmation for the chosen label.
   * @returns Whether this activity was authorized and remains current.
   */
  async start(id: string, confirm: (label: string, signal: AbortSignal) => Promise<boolean>): Promise<boolean> {
    return this.authorize(id, (window, signal) => confirm(window.label, signal), 'observation')
  }

  /**
   * Request one raster frame for a short-lived local preview.
   * @param id - window selected from the current inventory.
   * @param confirm - foreground native confirmation for one local preview.
   * @returns whether the selection was authorized; capture waits for that window to become foreground.
   */
  async requestKeyFrame(id: string, confirm: (label: string, signal: AbortSignal) => Promise<boolean>): Promise<boolean> {
    return this.authorize(id, (window, signal) => confirm(window.label, signal), 'key-frame')
  }

  /**
   * Start companionship after consent to selected-window input and Session retention.
   * @param viewId - Dialog lifetime presented by the primary Client.
   * @param windowId - Row from the current native inventory.
   * @param sessionId - The pet's retained ordinary Session.
   * @param host - The current Desktop Host connection.
   * @param confirm - Native consent for the canonical Session and selected window.
   * @returns Whether this selection was granted and bound to the Host.
   */
  async startTextCompanion(viewId: string, windowId: string, sessionId: string, host: TextCompanionHost,
    confirm: (label: string, title: string, signal: AbortSignal, edge: boolean) => Promise<boolean>): Promise<boolean> {
    const id = randomUUID()
    let started = false
    try {
      started = await this.authorize(windowId, async (window, signal) => {
        const answer = await this.track(host.request({ activityId: id, action: 'prepare', sessionId }, signal))
        return answer.status === 'ready' && !signal.aborted && await confirm(window.label, answer.title, signal, window.edge)
      }, 'text', {
        viewId,
        open: async (window, expiresAt, signal) => {
          const reply = await this.track(host.request({ activityId: id, action: 'start', hwnd: window.hwnd.toString(), pid: window.pid,
            expiresAt, ...window.edge ? { edge: true } : {} }, signal))
          return reply.status === 'accepted' && !signal.aborted
            ? { id, viewId, sessionId, host, window: window.label, expiresAt, lifetime: new AbortController(),
              edge: window.edge, phase: 'waiting', samples: 0 }
            : undefined
        },
      })
      return started
    } catch (_error: unknown) {
      return false
    } finally {
      if (!started) host.release(id, 'stop')
    }
  }

  /** @param viewId - Owning Session dialog. @returns Text observation progress without contents. */
  textState(viewId: string): TextCompanionState {
    const text = this.textCompanion
    if (text?.viewId !== viewId) return { phase: 'idle' }
    if (Date.now() >= text.expiresAt) { this.stop(); return { phase: 'idle' } }
    const audio = this.activity?.audio
    return { phase: text.phase, window: text.window, samples: text.samples, ...text.edge ? {
      edge: { comparisonReady: text.comparisonReady === true,
        ...audio !== undefined && !audio.closed && audio.playback === undefined ? { pairing: audio.pairing } : {} },
    } : {} }
  }

  /** @param viewId - Dialog requesting a pause of its exact text capture. */
  pauseTextCompanion(viewId: string): void {
    const active = this.activity
    if (active?.text?.viewId === viewId) this.pauseText(active)
  }

  /** @param viewId - Dialog ending its capture and any pending confirmation. */
  stopTextCompanion(viewId: string): void {
    if (this.pending?.viewId === viewId || this.textCompanion?.viewId === viewId) this.stop()
  }

  /**
   * Prepare and submit one question through its original Session and native confirmation.
   * @param viewId - Dialog that owns the retained observations.
   * @param question - User-authored text shown at native confirmation.
   * @param confirm - Approves the original Session, current model route, and pinned evidence.
   * @returns Admission receipt or its availability.
   */
  async askTextCompanion(viewId: string, question: string,
    confirm: (target: Extract<TextCompanionAnswer, { status: 'ready' }>, sessionId: string, signal: AbortSignal) => Promise<boolean>,
  ): Promise<TextCompanionQuestionResult> {
    const text = this.textCompanion
    if (text?.viewId !== viewId || text.question !== undefined || Date.now() >= text.expiresAt) return 'unavailable'
    const active = this.activity
    if (active?.text === text && !active.provider.isForeground(active.window)) this.pauseText(active)
    const cancellation = new AbortController()
    text.question = cancellation
    const signal = AbortSignal.any([text.lifetime.signal, cancellation.signal, AbortSignal.timeout(SWITCH_WINDOW_MS)])
    let sent = false
    try {
      const target = await this.track(text.host.request({ activityId: text.id, action: 'prepare-question', question }, signal))
      if (target.status !== 'ready' || target.model === undefined || target.evidence === undefined || signal.aborted) return 'unavailable'
      if (!await confirm(target, text.sessionId, signal)) return 'declined'
      signal.throwIfAborted()
      if (this.textCompanion !== text) return 'unavailable'
      sent = true
      const answer = await this.track(text.host.request({ activityId: text.id, action: 'send-question' }, signal))
      return answer.status === 'ready' ? 'unknown' : answer.status
    } catch (_error: unknown) {
      return sent ? 'unknown' : 'unavailable'
    } finally {
      if (!sent) text.host.release(text.id, 'cancel-question')
      delete text.question
    }
  }

  private async authorize(id: string, confirm: (window: ExternalWindow, signal: AbortSignal) => Promise<boolean>,
    purpose: Activity['purpose'], textStart?: { readonly viewId: string
      readonly open: (window: ExternalWindow, expiresAt: number, signal: AbortSignal) => Promise<TextCompanion | undefined> },
  ): Promise<boolean> {
    const target = this.inventory.get(id)
    if (target === undefined) return false
    this.stop()
    this.inventory.clear()
    const controller = new AbortController()
    const pending = { purpose, controller, viewId: textStart?.viewId }
    this.pending = pending
    const current = () => !controller.signal.aborted
    try {
      if (!await confirm(target, controller.signal) || !current()) return false
      const provider = await this.getProvider()
      if (!current()) return false
      const windows = await this.track(provider.list(AbortSignal.any([controller.signal, AbortSignal.timeout(5000)])))
      if (!current() || !windows.some(window =>
        window.hwnd === target.hwnd && window.pid === target.pid && window.label === target.label)) return false
      const now = Date.now()
      const expires = now + ACTIVITY_MS
      const text = textStart === undefined ? undefined : await textStart.open(target, expires, controller.signal)
      if (!current() || (textStart !== undefined && text === undefined)) return false
      const activity: Activity = {
        purpose, window: target, provider, cancellation: new AbortController(), expires,
        foregroundBy: now + SWITCH_WINDOW_MS, frames: 0, started: false,
        ...text === undefined ? {} : { text },
      }
      if (text?.edge) {
        const audio = await this.track(this.openEdgeCompanion(activity, text))
        if (!current()) { audio.stop(); return false }
        activity.audio = audio
      }
      if (text !== undefined) this.textCompanion = text
      this.activity = activity
      this.tick(activity)
      return true
    } finally {
      if (this.pending === pending) delete this.pending
    }
  }

  private openEdgeCompanion(active: Activity, text: TextCompanion): Promise<EdgeTabAudio> {
    const signal = active.cancellation.signal
    const { host, id } = text
    let playbackRevision = 0
    return openEdgeTabAudio(() => {
      try { return this.current(active) && active.provider.isForeground(active.window) }
      catch (_error: unknown) { return false }
    }, {
      pair: async source => (await host.request({ action: 'edge-pair', activityId: id, ...source.tab }, signal)).status === 'accepted',
      change: async (source, revision, item) => {
        playbackRevision = revision
        text.comparisonReady = false
        const result = await host.request({ action: 'edge-playback', activityId: id, ...source.tab, revision,
          ...item === undefined ? {} : { videoId: item.videoId },
        }, signal)
        return result.status === 'accepted'
      },
      fragment: async (source, item, interval) => {
        const result = await host.request({ action: 'edge-fragment', activityId: id, ...source.tab, ...interval,
          revision: item.revision, videoId: item.videoId, capturedAt: Date.now(),
        }, AbortSignal.any([signal, item.signal]))
        if (result.status !== 'accepted') return false
        text.samples += 1
        if (playbackRevision === item.revision) {
          text.comparisonReady = result.comparisonReady === true
        }
        return true
      },
    })
  }

  /** Stop the activity and discard any local key-frame preview. */
  stop(): void {
    this.stopEdgeReview()
    this.pending?.controller.abort()
    delete this.pending
    this.clearKeyFrame()
    const text = this.textCompanion
    if (text !== undefined) {
      delete this.textCompanion
      text.lifetime.abort()
      text.host.release(text.id, 'stop')
    }
    const active = this.activity
    if (active === undefined) return
    this.stopAudio()
    delete this.activity
    clearTimeout(active.timer)
    active.cancellation.abort()
  }

  /**
   * Open a temporary one-frame pairing that accepts only the confirmed public tab.
   * @param id - Fresh opaque window selection.
   * @param videoId - Exact public video admitted by the native consent.
   * @param confirm - Primary-window confirmation for one local preview.
   * @returns The pairing after consent and native window verification.
   */
  async requestEdgeTabFrame(id: string, videoId: string,
    confirm: (label: string, signal: AbortSignal) => Promise<boolean>): Promise<EdgeAudioPairing | null> {
    const window = this.inventory.get(id)
    if (this.activation === undefined || !window?.edge) return null
    this.stop()
    this.inventory.clear()
    const controller = new AbortController()
    const pending = { controller, purpose: 'key-frame' as const, viewId: undefined }
    this.pending = pending
    const { signal } = controller
    try {
      if (!await confirm(window.label, signal) || signal.aborted) return null
      const provider = await this.getProvider()
      const windows = await this.track(provider.list(signal))
      if (!windows.some(item => item.hwnd === window.hwnd && item.pid === window.pid && item.edge)) return null
      signal.throwIfAborted()
      const expires = Date.now() + SWITCH_WINDOW_MS
      const active: Activity = { purpose: 'key-frame', edgeFrame: true, window, provider, expires, foregroundBy: expires,
        cancellation: new AbortController(), frames: 0, started: false }
      const audio = await this.track(openEdgeTabAudio(() => {
        try { return this.current(active) && provider.isForeground(window) }
        catch (_error: unknown) { return false }
      }, {
        publicVideoId: videoId,
        accept: (image) => {
          if (!this.current(active)) return false
          delete this.activity
          clearTimeout(active.timer)
          active.cancellation.abort()
          this.publishPreview(window, image)
          return true
        },
      }))
      if (this.pending !== pending) { audio.stop(); return null }
      active.audio = audio
      this.activity = active
      this.tick(active)
      return audio.pairing
    } catch (_error: unknown) {
      return null
    } finally {
      if (this.pending === pending) delete this.pending
    }
  }

  /**
   * Authorize one play/pause review in the explicitly selected Edge window.
   * @param id - Fresh opaque window selection from the primary application.
   * @param videoId - Public video permitted by the review.
   * @param confirm - Primary-window consent for state readings and this announcement.
   * @param offer - Sends one note to the existing pet output and returns its cancellation.
   * @returns Whether a scoped extension pairing is ready.
   */
  async startEdgeReview(id: string, videoId: string, confirm: (label: string, signal: AbortSignal) => Promise<boolean>,
    offer: () => () => void): Promise<boolean> {
    const window = this.inventory.get(id)
    if (this.activation === undefined || !window?.edge) return false
    this.stop()
    this.inventory.clear()
    const selection = new AbortController()
    this.edgeReviewPending = selection
    try {
      const { signal } = selection
      if (!await confirm(window.label, signal) || signal.aborted) return false
      const provider = await this.getProvider()
      const windows = await this.track(provider.list(signal))
      if (!windows.some(item => item.hwnd === window.hwnd && item.pid === window.pid && item.edge)) return false
      signal.throwIfAborted()
      const review = await this.track(openEdgeReview(videoId, signal, () => {
        try { return provider.isForeground(window) }
        catch (_error: unknown) { return false }
      }, offer))
      if (this.edgeReviewPending !== selection) { review.stop(); return false }
      this.edgeReview = review
      return true
    } catch (_error: unknown) {
      return false
    } finally {
      if (this.edgeReviewPending === selection) delete this.edgeReviewPending
    }
  }

  /** @returns A playback review's local receipt and pending pairing. */
  readEdgeReview(): EdgeReviewState { return this.edgeReview?.read() ?? { phase: 'idle' } }

  /** Revoke a pending review, pairing and any outstanding note. */
  stopEdgeReview(): void {
    this.edgeReviewPending?.abort()
    delete this.edgeReviewPending
    this.edgeReview?.stop()
    delete this.edgeReview
  }

  /**
   * Read the matching completed preview without exposing bytes through polling.
   * @param id - exact preview identifier returned by state().
   * @returns the local image while this preview remains current, or null.
   */
  readKeyFrame(id: string): ExternalWindowImage | null {
    const preview = this.keyFrame
    return preview?.id === id && Date.now() < preview.capturedAt + KEY_FRAME_PREVIEW_MS ? preview.image : null
  }

  /**
   * Bind the foreground user's retention decision to one current local preview.
   * @param id - exact preview identifier.
   * @param retention - trusted Host carrier and native confirmation.
   * @returns The local outcome. After dispatch, unknown outcomes cannot be retried.
   */
  retainKeyFrame(id: string, retention: KeyFrameRetention): Promise<KeyFrameRetentionResult> {
    const preview = this.keyFrame
    if (preview?.id !== id || preview.retention !== 'ready' || Date.now() >= preview.capturedAt + KEY_FRAME_PREVIEW_MS) {
      return Promise.resolve({ status: 'unavailable' })
    }
    preview.retention = 'pending'
    return this.track(this.retainPreview(preview, retention))
  }

  private async retainPreview(preview: KeyFramePreview, retention: KeyFrameRetention): Promise<KeyFrameRetentionResult> {
    const { id, lifetime: { signal } } = preview
    let dispatched = false
    try {
      const title = await retention.prepare(id, preview.capturedAt, signal)
      if (title === null || signal.aborted) return { status: 'unavailable' }
      if (!await retention.confirm(preview.window.label, title, signal)) return { status: 'declined' }
      signal.throwIfAborted()
      if (Date.now() >= preview.capturedAt + KEY_FRAME_PREVIEW_MS) return { status: 'unavailable' }
      dispatched = true
      const status = await retention.commit(id, preview.image, signal)
      return status === 'unavailable' ? { status } : { status, operationId: id }
    } catch (_error: unknown) {
      return dispatched ? { status: 'unknown', operationId: id } : { status: 'unavailable' }
    } finally {
      preview.retention = dispatched ? 'used' : 'ready'
      retention.cancel(id)
    }
  }

  /** Cancel pending one-shot capture or remove its completed preview. */
  discardKeyFrame(): void {
    if (this.activity?.purpose === 'key-frame' || this.pending?.purpose === 'key-frame') this.stop()
    else this.clearKeyFrame()
  }

  private clearKeyFrame(): void {
    if (this.keyFrame !== undefined) {
      clearTimeout(this.keyFrame.timer)
      this.keyFrame.lifetime.abort()
    }
    delete this.keyFrame
    delete this.keyFrameFailure
  }

  /**
   * Authorize audio separately for the selected Edge window.
   * @param confirm - Native confirmation for one selected Edge tab's audio.
   * @returns Local pairing or null on refusal, unsupported target or staleness.
   */
  async pairAudio(confirm: (label: string, signal: AbortSignal) => Promise<boolean>): Promise<EdgeAudioPairing | null> {
    const active = this.activity
    if (active === undefined || active.purpose !== 'observation' || !active.window.edge) return null
    this.stopAudio()
    const pending = new AbortController()
    active.audioPending = pending
    const current = () => this.current(active) && !pending.signal.aborted
    try {
      if (!await confirm(active.window.label, pending.signal) || !current()) return null
      const audio = await openEdgeTabAudio(() => current() && active.provider.isForeground(active.window))
      if (!current()) { audio.stop(); return null }
      active.audio = audio
      return audio.pairing
    } finally {
      if (active.audioPending === pending && active.audio === undefined) delete active.audioPending
    }
  }

  /**
   * Resolve playback metadata for the separately approved window and audio source.
   * @returns The exact selected window and its paired tab, once the pair is live.
   */
  edgePlaybackSource(): (EdgeTabPlaybackSource & { readonly window: ExternalWindow }) | undefined {
    const active = this.activity
    const source = active?.audio?.playback
    if (active === undefined || source === undefined || source.signal.aborted || !this.current(active)
      || !active.provider.isForeground(active.window)) return undefined
    return { ...source, window: active.window }
  }

  /** Stop the paired Edge audio while keeping window approval. */
  stopAudio(): void {
    const active = this.activity
    if (active === undefined) return
    active.audioPending?.abort()
    delete active.audioPending
    active.audio?.stop()
    delete active.audio
  }

  /**
   * @returns Metadata only. A completed local key frame has a separate, identifier-bound preview read.
   */
  state(): ExternalObservationState {
    const active = this.activity
    const observation = active?.purpose === 'observation' ? active : undefined
    const preview = this.keyFrame
    return {
      phase: observation === undefined ? 'idle' : observation.started ? 'observing' : 'waiting',
      ...observation === undefined ? {} : { window: observation.window.label },
      frames: observation?.frames ?? 0,
      tabAudio: observation?.audio === undefined || observation.audio.closed ? 'off' : observation.audio.chunks > 0 ? 'receiving' : 'waiting',
      audioChunks: observation?.audio?.chunks ?? 0,
      audioLevel: observation?.audio?.level ?? 0,
      keyFrame: active?.purpose === 'key-frame'
        ? { phase: active.started ? 'capturing' : 'waiting', window: active.window.label }
        : preview !== undefined && Date.now() < preview.capturedAt + KEY_FRAME_PREVIEW_MS
          ? { phase: 'ready', id: preview.id, window: preview.window.label }
          : this.keyFrameFailure !== undefined
            ? { phase: 'failed', reason: this.keyFrameFailure }
            : { phase: 'idle' },
    }
  }

  /** Stop the activity before shutting down the native backend. */
  async close(): Promise<void> {
    this.closing ??= this.closeOnce()
    await this.closing
  }

  private async closeOnce(): Promise<void> {
    this.lifetime.abort()
    this.setAvailable(false)
    const provider = this.provider
    await Promise.allSettled(this.operations)
    if (provider !== undefined) await (await provider).close()
  }

  private track<T>(operation: Promise<T>): Promise<T> {
    const settled = operation.finally(() => { this.operations.delete(settled) })
    this.operations.add(settled)
    return settled
  }

  private getProvider(): Promise<ExternalWindowProvider> {
    this.lifetime.signal.throwIfAborted()
    this.provider ??= this.openProvider().catch((error: unknown) => {
      delete this.provider
      throw error
    })
    return this.provider
  }

  private current(active: Activity): boolean {
    return this.activity === active && Date.now() < active.expires
  }

  private tick(active: Activity): void {
    if (!this.current(active)) { if (this.activity === active) this.stop(); return }
    if (active.edgeFrame === true) {
      if (active.audio?.closed === true || Date.now() + INTERVAL_MS >= active.expires) {
        this.stop()
        this.keyFrameFailure = 'capture-unavailable'
      } else active.timer = setTimeout(() => { this.tick(active) }, INTERVAL_MS)
      return
    }
    if (active.text?.edge) {
      const audio = active.audio
      if (audio === undefined || audio.closed) { this.pauseText(active); return }
      if (audio.playback === undefined) {
        if (Date.now() >= active.foregroundBy) { this.pauseText(active); return }
      } else {
        if (!active.provider.isForeground(active.window)) { this.pauseText(active); return }
        active.text.phase = 'observing'
      }
      active.timer = setTimeout(() => { this.tick(active) }, INTERVAL_MS)
      return
    }
    if (active.purpose === 'observation' && !active.started && active.audio !== undefined && !active.audio.closed && active.audio.chunks === 0) {
      if (Date.now() >= active.foregroundBy) this.stop()
      else active.timer = setTimeout(() => { this.tick(active) }, INTERVAL_MS)
      return
    }
    if (!active.provider.isForeground(active.window)) {
      if (active.started || Date.now() >= active.foregroundBy) {
        if (active.text !== undefined) this.pauseText(active)
        else this.stop()
        if (active.purpose === 'key-frame') this.keyFrameFailure = 'window-not-reached'
      }
      else active.timer = setTimeout(() => { this.tick(active) }, INTERVAL_MS)
      return
    }
    active.started = true
    if (active.text !== undefined) {
      active.text.phase = 'observing'
      void this.track(this.captureText(active, active.text))
      return
    }
    if (active.purpose === 'key-frame') {
      void this.track(this.captureKeyFrame(active))
      return
    }
    const signal = AbortSignal.any([active.cancellation.signal, AbortSignal.timeout(CAPTURE_TIMEOUT_MS)])
    const stopOnAbort = () => { if (this.activity === active) this.stop() }
    signal.addEventListener('abort', stopOnAbort, { once: true })
    const operation = active.provider.frame(active.window, signal)
      .then((captured) => {
        if (!this.current(active)) { if (this.activity === active) this.stop(); return }
        if (signal.aborted || !captured || !active.provider.isForeground(active.window)) { this.stop(); return }
        active.frames += 1
        active.timer = setTimeout(() => { this.tick(active) }, INTERVAL_MS)
      }).catch((_error: unknown) => { if (this.activity === active) this.stop() })
      .finally(() => { signal.removeEventListener('abort', stopOnAbort) })
    void this.track(operation)
  }

  private pauseText(active: Activity): void {
    const text = active.text
    if (this.activity !== active || text === undefined) return
    delete this.activity
    clearTimeout(active.timer)
    active.cancellation.abort()
    active.audio?.stop()
    text.question?.abort()
    text.phase = 'paused'
    text.host.release(text.id, 'pause')
  }

  private async captureText(active: Activity, text: TextCompanion): Promise<void> {
    const signal = AbortSignal.any([active.cancellation.signal, AbortSignal.timeout(CAPTURE_TIMEOUT_MS)])
    const pause = (): void => {
      clearInterval(watch)
      this.pauseText(active)
    }
    const watch = setInterval(() => {
      try {
        if (this.current(active) && active.provider.isForeground(active.window)) return
      } catch (_error: unknown) {
        // A failed foreground check revokes the selected read.
      }
      pause()
    }, INTERVAL_MS)
    signal.addEventListener('abort', pause, { once: true })
    try {
      const sample = await active.provider.readText(active.window, signal)
      if (signal.aborted || !this.current(active) || !active.provider.isForeground(active.window)) { pause(); return }
      if (sample.status === 'captured') {
        if (sample.target.hwnd !== active.window.hwnd || sample.target.pid !== active.window.pid) { pause(); return }
        if (sample.text !== text.lastText) {
          const answer = await text.host.request({ activityId: text.id, action: 'sample', hwnd: sample.target.hwnd.toString(),
            pid: sample.target.pid, capturedAt: sample.capturedAt, text: sample.text }, signal)
          signal.throwIfAborted()
          if (!this.current(active) || answer.status !== 'accepted') { pause(); return }
          text.lastText = sample.text
          text.samples += 1
        }
      } else if (sample.reason !== 'text-unavailable') { pause(); return }
      active.timer = setTimeout(() => { this.tick(active) }, INTERVAL_MS)
    } catch (_error: unknown) {
      pause()
    } finally {
      clearInterval(watch)
      signal.removeEventListener('abort', pause)
    }
  }

  private async captureKeyFrame(active: Activity): Promise<void> {
    let image: ExternalWindowImage | undefined
    let failure: KeyFrameFailure = 'capture-unavailable'
    const timeout = AbortSignal.timeout(CAPTURE_TIMEOUT_MS)
    const signal = AbortSignal.any([active.cancellation.signal, timeout])
    try {
      const captured = await active.provider.keyFrame(active.window, signal)
      if (!signal.aborted && this.current(active)) {
        if (active.provider.isForeground(active.window)) image = captured
        else failure = 'foreground-lost'
      }
    } catch (_error: unknown) {
      // Both a provider failure and an absent raster end the one-shot preview.
    }
    if (this.activity !== active) return
    this.stop()
    if (image === undefined) {
      this.keyFrameFailure = timeout.aborted ? 'capture-timeout' : failure
      return
    }
    this.publishPreview(active.window, image)
  }

  private publishPreview(window: ExternalWindow, image: ExternalWindowImage): void {
    this.keyFrame = {
      id: randomUUID(), window, capturedAt: Date.now(), image,
      lifetime: new AbortController(), retention: 'ready',
      timer: setTimeout(() => { this.clearKeyFrame() }, KEY_FRAME_PREVIEW_MS),
    }
  }
}
