/** Owns the approved sampling activity and its writes to a live Session. */
import { randomUUID } from 'node:crypto'
import type { Branded } from '@deepseek-ai/dsh-brand'
import { appendPluginRecord, type Session, type SessionId, type SessionSeq } from '@deepseek-ai/dsh-session'
import type { ObservationAccess, ObservationSelection } from './observation-access.ts'
import type { ObservationImportance, ObservationSharingLevel, ObservationSpeechGrant } from './observation-sharing.ts'

/** One observation activity within the current Profile. */
export type ObservationActivityId = Branded<'ObservationActivityId'>

/** Native identity of the exact window selected by the Desktop owner. */
export interface ObservationWindow {
  readonly hwnd: bigint
  readonly pid: number
}

/** A live Session and the window instance selected for it. */
export interface WindowObservationTarget {
  readonly session: Session
  readonly window: ObservationWindow
}

/** One playback occurrence announced by the paired tab, including replays of the same video. */
export interface EdgePlaybackItem {
  readonly revision: number
  readonly videoId: string
  readonly signal: AbortSignal
  readonly audioChunks: number
}

/** Live identities supplied after the window and tab-audio approvals. */
export interface PairedEdgePlayback {
  readonly window: ObservationWindow
  readonly tab: { readonly windowId: number; readonly tabId: number }
  readonly signal: AbortSignal
  current(): EdgePlaybackItem | undefined
  subscribe(listener: () => void): () => void
}

/** Media interval and modality verified by the approved fragment reader. */
export interface EdgePlaybackEvidence {
  readonly tab: PairedEdgePlayback['tab']
  readonly item: EdgePlaybackItem
  readonly modality: 'window' | 'tab-audio' | 'playback-metadata'
  readonly startMs: number
  readonly endMs: number
}

/** Summary whose source and interval belong to an independently verified Edge playback occurrence. */
export type EdgePlaybackFragment = WindowObservationEvidence & { readonly edge: EdgePlaybackEvidence }

/** One sample from the approved source, reduced to the text the grant permits keeping. */
export interface WindowObservationEvidence {
  readonly window: ObservationWindow
  readonly capturedAt: number
  readonly summary: string
  readonly edge?: EdgePlaybackEvidence
  /** Sharing judgment supplied by the trusted observer. An absent judgment keeps the sample silent. */
  readonly importance?: ObservationImportance
}

/** Edge watch approvals and a reader that can verify a fragment's playback interval. */
export interface EdgePlaybackGrant extends Omit<WindowObservationGrant, 'read'> {
  readonly source: PairedEdgePlayback
  /**
   * Read a fragment belonging to the selected occurrence before interpreting it.
   * @param window - The approved native window.
   * @param item - The occurrence selected before acquisition.
   * @param signal - Revoked on playback change or loss of either grant.
   * @returns The independently verified source, interval and authorized summary.
   */
  readonly read: (window: ObservationWindow, item: EdgePlaybackItem, signal: AbortSignal) => Promise<EdgePlaybackFragment | undefined>
}

/** One window's approved watch over successive playback occurrences. */
export interface EdgePlaybackWatch extends Pick<WindowObservationActivity, 'requestSample' | 'stop'> {
  readonly signal: AbortSignal
}

/** Consent, lifetime, and reads supplied by the trusted window and Session owner. */
export interface WindowObservationGrant extends WindowObservationTarget {
  /** Revoked immediately on pause, focus loss, window replacement, or a Session switch. */
  readonly signal: AbortSignal
  readonly expiresAt: number
  /** Byte limit on the complete JSON record payload, including source metadata. */
  readonly maxRecordBytes: number
  /** Separate consent to speak an approved observation. */
  readonly speech?: ObservationSpeechGrant
  /** Resolves the currently admitted Session and window instance synchronously. */
  readonly currentTarget: () => WindowObservationTarget | undefined
  /**
   * Read one window and prepare its approved summary.
   * @param window - Exact instance the Host authorized.
   * @param signal - Ends with this activity or its grant.
   * @returns The actual source and approved evidence, or undefined if no sample can be kept.
   */
  readonly read: (window: ObservationWindow, signal: AbortSignal) => Promise<WindowObservationEvidence | undefined>
}

/** Controls for the activity created by one grant. */
export interface WindowObservationActivity extends ObservationActivityIdentity {
  readonly signal: AbortSignal
  /**
   * Request one sample. Repeated requests while a read is pending leave one follow-up slot.
   * @returns Whether the current activity accepted the request.
   */
  requestSample(): boolean
  /**
   * Set how readily this activity speaks. A lower level cancels a pending ordinary share.
   * @param level - The live activity's sharing preference.
   * @returns Whether the current speech grant accepted the change.
   */
  setSharingLevel(level: ObservationSharingLevel): boolean
  /** Revoke this activity and drop any queued read. */
  stop(): void
}

interface ObservationActivityIdentity {
  readonly activityId: ObservationActivityId
  readonly generation: number
  readonly grantRevision: number
}

/** Exact live activity identity and its observed window. */
export interface LiveWindowObservation extends ObservationActivityIdentity {
  readonly window: ObservationWindow
  readonly playback?: EdgePlaybackPosition
}

/** Current occurrence and its immediate predecessor within one authorized watch. */
export interface EdgePlaybackPosition {
  readonly watchId: ObservationActivityId
  readonly current: EdgePlaybackItem
  readonly signal: AbortSignal
  readonly previous?: EdgePlaybackItem
}

interface EdgePlaybackAdmission {
  readonly source: PairedEdgePlayback
  readonly position: EdgePlaybackPosition
}

interface ActiveObservation {
  readonly activityId: ObservationActivityId
  readonly generation: number
  readonly grant: WindowObservationGrant
  readonly selection: ObservationSelection
  readonly playback?: EdgePlaybackAdmission
  sequence: number
  reading: boolean
  queued: boolean
  sharingLevel: ObservationSharingLevel
  speech?: { readonly importance: ObservationImportance; readonly cancellation: AbortController }
}

interface ObservationRecordBase extends ObservationActivityIdentity {
  readonly sessionId: SessionId
  readonly sequence: number
  readonly window: { readonly hwnd: string; readonly pid: number }
  readonly capturedAt: number
  readonly summary: string
}

type WindowObservationRecord = ObservationRecordBase & (
  | { readonly source: 'window-text' }
  | {
    readonly source: 'edge-playback'
    readonly playback: {
      readonly watchId: ObservationActivityId
      readonly revision: number
      readonly videoId: string
      readonly modality: EdgePlaybackEvidence['modality']
      readonly startMs: number
      readonly endMs: number
    }
  }
)

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    /** One approved window summary committed to its original Session. */
    'plugin:aevora-control/window-observed': WindowObservationRecord
  }
}

/** Schedules and admits window evidence under the Profile's observation authorization. */
export class WindowObservationActivities {
  private active?: ActiveObservation
  private edgeWatch?: {
    readonly session: Session
    readonly stop: () => void
  }
  private generation = 0
  private closed = false
  private readonly pending = new Set<Promise<void>>()

  /**
   * @param access - Shared Profile owner for window permissions.
   * @param isLive - Checks that the Session store still contains this exact instance.
   * @param onFailure - Reports an unexpected acquisition or append failure without exposing the sample.
   * @param onSpeechFailure - Reports an announcement failure while observation remains available.
   */
  constructor(
    private readonly access: ObservationAccess,
    private readonly isLive: (session: Session) => boolean,
    private readonly onFailure: () => void,
    private readonly onSpeechFailure: () => void,
  ) {}

  /**
   * Bind one approved target and enqueue the initial read.
   * @param grant - Granted source and record allowance, with the owning selection's lifetime.
   * @returns The activity while the target is current, or undefined when it cannot be started.
   */
  start(grant: WindowObservationGrant): WindowObservationActivity | undefined {
    if (!this.canStart(grant)) return undefined
    this.edgeWatch?.stop()
    return this.startActivity(grant)
  }

  /**
   * Follow the verified occurrences in one paired Edge tab within a single window grant.
   * @param grant - Existing native window selection, paired tab and approved fragment reader.
   * @returns Controls for the watch, or undefined if its initial approvals are unusable.
   */
  startEdgeWatch(grant: EdgePlaybackGrant): EdgePlaybackWatch | undefined {
    const { source, session } = grant
    const approved = (): boolean => !source.signal.aborted && source.window === grant.window && this.canStart(grant)
    if (!approved()) return undefined
    this.edgeWatch?.stop()
    if (this.active !== undefined) this.stop(this.active)
    if (!approved()) return undefined
    const remaining = grant.expiresAt - Date.now()
    if (remaining <= 0) return undefined
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, source.signal, grant.signal, AbortSignal.timeout(remaining)])
    const watchId = randomUUID() as ObservationActivityId
    let item: EdgePlaybackItem | undefined
    let activity: WindowObservationActivity | undefined
    let unsubscribe: (() => void) | undefined
    const stop = (): void => {
      if (this.edgeWatch !== watch) return
      delete this.edgeWatch
      controller.abort()
      unsubscribe?.()
      activity?.stop()
    }
    const watch = { session, stop }
    const sync = (): void => {
      if (this.edgeWatch !== watch) return
      if (signal.aborted || !this.matches(grant)) { stop(); return }
      const next = source.current()
      if (next === item) return
      const previous = item !== undefined && next?.revision === item.revision + 1 ? item : undefined
      item = next
      activity?.stop()
      activity = undefined
      if (next === undefined || next.signal.aborted || this.edgeWatch !== watch) return
      const occurrence = new AbortController()
      const position: EdgePlaybackPosition = {
        watchId, current: next, signal: AbortSignal.any([signal, next.signal, occurrence.signal]),
        ...previous === undefined ? {} : { previous },
      }
      const started = this.startActivity({
        ...grant, signal: position.signal,
        currentTarget: () => this.edgeWatch === watch && source.current() === next ? grant.currentTarget() : undefined,
        read: (window, readSignal) => grant.read(window, next, readSignal),
      }, { source, position })
      if (started === undefined) { stop(); return }
      activity = started
      started.signal.addEventListener('abort', () => {
        occurrence.abort()
        if (this.edgeWatch === watch && source.current() === next) stop()
      }, { once: true })
    }
    this.edgeWatch = watch
    signal.addEventListener('abort', stop, { once: true })
    try {
      unsubscribe = source.subscribe(sync)
      if (signal.aborted) { unsubscribe(); return undefined }
      sync()
    } catch (error: unknown) {
      stop()
      throw error
    }
    return this.edgeWatch === watch ? { signal, stop, requestSample: () => activity?.requestSample() ?? false } : undefined
  }

  private canStart(grant: Omit<WindowObservationGrant, 'read'>): boolean {
    const remaining = grant.expiresAt - Date.now()
    return Number.isSafeInteger(grant.maxRecordBytes) && grant.maxRecordBytes > 0
      && Number.isInteger(remaining) && remaining > 0 && remaining <= 2_147_483_647 && this.matches(grant)
  }

  private startActivity(grant: WindowObservationGrant, playback?: EdgePlaybackAdmission): WindowObservationActivity | undefined {
    if (!this.canStart(grant)) return undefined
    const generation = ++this.generation
    const previous = this.active
    delete this.active
    previous?.selection.stop()
    if (generation !== this.generation || !this.matches(grant)) return undefined

    const selection = this.access.open({ ...grant, ...playback === undefined ? {} : { tab: playback.source.tab } }, grant.expiresAt)
    if (selection.signal.aborted || generation !== this.generation || !this.matches(grant)
      || (playback !== undefined && !selection.allow({ kind: 'tab-audio', source: playback.source.tab }))) {
      selection.stop()
      return undefined
    }
    const activity: ActiveObservation = {
      activityId: randomUUID() as ObservationActivityId, generation, grant, selection,
      sequence: 0, reading: false, queued: false, sharingLevel: 'normal',
      ...playback === undefined ? {} : { playback },
    }
    this.active = activity
    selection.signal.addEventListener('abort', () => { this.invalidate(activity) }, { once: true })
    if (!this.request(activity)) return undefined
    return {
      activityId: activity.activityId, generation, grantRevision: selection.revision, signal: selection.signal,
      requestSample: () => this.request(activity),
      setSharingLevel: level => this.setSharingLevel(activity, level),
      stop: () => { this.stop(activity) },
    }
  }

  /**
   * Inspect the activity while it still belongs to this live Session and selected window.
   * @param session - Session instance whose current activity is requested.
   * @returns Its current activity and native target, when still valid.
   */
  current(session: Session): LiveWindowObservation | undefined {
    const activity = this.active
    if (activity?.grant.session !== session || !this.isCurrent(activity)) return undefined
    return {
      activityId: activity.activityId, generation: activity.generation,
      grantRevision: activity.selection.revision, window: activity.grant.window,
      ...activity.playback === undefined ? {} : { playback: activity.playback.position },
    }
  }

  /**
   * Revoke the activity if its Session instance is being released.
   * @param session - Session detached from the live store.
   */
  stopSession(session: Session): void {
    if (this.edgeWatch?.session === session) this.edgeWatch.stop()
    const activity = this.active
    if (activity?.grant.session === session) this.stop(activity)
  }

  /** Revoke active work and await all readers, including ones that return after cancellation. */
  async dispose(): Promise<void> {
    this.closed = true
    this.edgeWatch?.stop()
    if (this.active !== undefined) this.stop(this.active)
    await Promise.allSettled(this.pending)
  }

  private matches(grant: Omit<WindowObservationGrant, 'read'>): boolean {
    if (this.closed || grant.signal.aborted || Date.now() >= grant.expiresAt || !this.isLive(grant.session)) return false
    const current = grant.currentTarget()
    return current?.session === grant.session && current.window === grant.window
  }

  private isCurrent(activity: ActiveObservation): boolean {
    return !activity.selection.signal.aborted && this.active === activity
      && this.generation === activity.generation && this.matches(activity.grant)
  }

  private invalidate(activity: ActiveObservation): void {
    activity.queued = false
    if (this.active !== activity) return
    delete this.active
    this.generation += 1
  }

  private stop(activity: ActiveObservation): void {
    this.invalidate(activity)
    activity.selection.stop()
  }

  private setSharingLevel(activity: ActiveObservation, level: ObservationSharingLevel): boolean {
    const speech = activity.grant.speech
    if (!this.isCurrent(activity) || speech === undefined || speech.signal.aborted) return false
    activity.sharingLevel = level
    if (level === 'low' && activity.speech?.importance === 'worth-sharing') activity.speech.cancellation.abort()
    return true
  }

  private request(activity: ActiveObservation): boolean {
    if (!this.isCurrent(activity)) {
      this.stop(activity)
      return false
    }
    if (activity.reading) {
      activity.queued = true
      return true
    }
    activity.reading = true
    const task = this.sample(activity).catch((_error: unknown) => {
      if (this.active !== activity) return
      this.stop(activity)
      this.onFailure()
    }).finally(() => {
      this.pending.delete(task)
      activity.reading = false
      if (activity.queued) {
        activity.queued = false
        this.request(activity)
      }
    })
    this.pending.add(task)
    return true
  }

  private async sample(activity: ActiveObservation): Promise<void> {
    const { grant, selection, playback } = activity
    const { session, window } = grant
    const tab = playback?.source.tab
    const use = tab === undefined ? { kind: 'window', source: window } as const : { kind: 'tab-audio', source: tab } as const
    await selection.acquire({ session, window, ...tab === undefined ? {} : { tab } }, use, (signal) => {
      if (this.isCurrent(activity)) return grant.read(window, signal)
      this.stop(activity)
      return Promise.resolve(undefined)
    }, (evidence) => {
      this.commit(activity, evidence)
      return undefined
    })
  }

  private commit(activity: ActiveObservation, evidence: WindowObservationEvidence | undefined): void {
    const { grant, selection } = activity
    const { session, window } = grant
    if (!this.isCurrent(activity)) {
      this.stop(activity)
      return
    }
    if (evidence === undefined || evidence.window.hwnd !== window.hwnd || evidence.window.pid !== window.pid
      || !Number.isSafeInteger(evidence.capturedAt) || evidence.capturedAt < 0 || !evidence.summary.trim()) return

    const base: ObservationRecordBase = {
      sessionId: session.id, activityId: activity.activityId, generation: activity.generation,
      grantRevision: selection.revision, sequence: activity.sequence + 1,
      window: { hwnd: window.hwnd.toString(), pid: window.pid },
      capturedAt: evidence.capturedAt, summary: evidence.summary,
    }
    const edge = activity.playback
    const fragment = evidence.edge
    let record: WindowObservationRecord
    if (edge === undefined) {
      if (fragment !== undefined) return
      record = { ...base, source: 'window-text' }
    } else {
      const { watchId, current } = edge.position
      if (fragment?.item !== current || fragment.tab !== edge.source.tab
        || !Number.isSafeInteger(fragment.startMs) || fragment.startMs < 0
        || !Number.isSafeInteger(fragment.endMs) || fragment.endMs < fragment.startMs
        || (fragment.modality === 'tab-audio' && current.audioChunks === 0)) return
      record = { ...base, source: 'edge-playback', playback: {
        watchId, revision: current.revision, videoId: current.videoId,
        modality: fragment.modality, startMs: fragment.startMs, endMs: fragment.endMs,
      } }
    }
    if (Buffer.byteLength(JSON.stringify(record)) > grant.maxRecordBytes) return
    if (!this.isCurrent(activity)) {
      this.stop(activity)
      return
    }
    const seq = appendPluginRecord(session, 'plugin:aevora-control/window-observed', record)
    activity.sequence = record.sequence
    this.announce(activity, seq, evidence)
  }

  private announce(activity: ActiveObservation, seq: SessionSeq, evidence: WindowObservationEvidence): void {
    const { importance, summary } = evidence
    const { session, speech: grant } = activity.grant
    if (grant === undefined || importance === undefined || activity.speech !== undefined
      || (activity.sharingLevel === 'low' && importance === 'worth-sharing')) return
    const cancellation = new AbortController()
    const signal = AbortSignal.any([activity.selection.signal, grant.signal, cancellation.signal])
    if (signal.aborted) return
    activity.speech = { importance, cancellation }
    const task = Promise.resolve().then(async () => {
      if (signal.aborted || !this.isCurrent(activity)) return
      await grant.announce({ sessionId: session.id, seq, summary }, signal)
    }).catch((_error: unknown) => {
      if (!signal.aborted) this.onSpeechFailure()
    }).finally(() => {
      delete activity.speech
      this.pending.delete(task)
    })
    this.pending.add(task)
  }
}
