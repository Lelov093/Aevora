/** Local application-facing controls for one external observation. */
export interface ExternalObservationState {
  readonly phase: 'idle' | 'waiting' | 'observing'
  readonly window?: string
  readonly frames: number
  readonly tabAudio: 'off' | 'waiting' | 'receiving'
  readonly audioChunks: number
  readonly audioLevel: number
  readonly keyFrame: KeyFrameState
}

/** Local preview status. The polling response carries no image bytes. */
export type KeyFrameState =
  | { readonly phase: 'idle' }
  | { readonly phase: 'failed'; readonly reason: KeyFrameFailure }
  | { readonly phase: 'waiting' | 'capturing'; readonly window: string }
  | { readonly phase: 'ready'; readonly window: string; readonly id: string }

/** The stage that ended a local preview attempt without publishing an image. */
export type KeyFrameFailure = 'window-not-reached' | 'foreground-lost' | 'capture-timeout' | 'capture-unavailable'

/** One bounded raster image held only for the authorized local preview. */
export interface ExternalWindowImage {
  readonly mediaType: 'image/png' | 'image/jpeg' | 'image/webp'
  readonly data: string
}

/** Local outcome of an independently approved Session write. */
export type KeyFrameRetentionResult =
  | { readonly status: 'declined' | 'unavailable' }
  | { readonly status: 'retained' | 'unknown'; readonly operationId: string }

/** Outcome of native approval and ordinary prompt admission for a retained frame. */
export type KeyFrameModelResult = 'declined' | 'unavailable' | 'accepted' | 'unknown'

/** Only current inventory entries can be selected. */
export interface ExternalWindowOption {
  readonly id: string
  readonly label: string
  readonly edge?: true
}

/** Local text companionship state for the dialog that owns its lifetime. */
export type TextCompanionState = { readonly phase: 'idle' } | {
  readonly phase: 'waiting' | 'observing' | 'paused'
  readonly window: string
  readonly samples: number
  readonly edge?: { readonly pairing?: EdgeAudioPairing; readonly comparisonReady: boolean }
}

/** Native approval and admission outcome for one observation question. */
export type TextCompanionQuestionResult = 'declined' | 'unavailable' | 'accepted' | 'unknown'

/** One request to the observation owner in the private Desktop Host process. */
export type TextCompanionRequest = { readonly activityId: string } & (
  | { readonly action: 'prepare'; readonly sessionId: string }
  | { readonly action: 'start'; readonly hwnd: string; readonly pid: number; readonly expiresAt: number; readonly edge?: true }
  | { readonly action: 'sample'; readonly hwnd: string; readonly pid: number; readonly capturedAt: number; readonly text: string }
  | ({ readonly action: 'edge-pair' } & EdgeTabIdentity)
  | ({ readonly action: 'edge-playback'; readonly revision: number; readonly videoId?: string } & EdgeTabIdentity)
  | ({ readonly action: 'edge-fragment'; readonly revision: number; readonly videoId: string; readonly capturedAt: number }
     & EdgeTabIdentity & EdgeFragmentInterval)
  | { readonly action: 'prepare-question'; readonly question: string }
  | { readonly action: 'send-question' }
)

/** Private Host receipt. A prepared question includes the evidence shown for approval. */
export type TextCompanionAnswer =
  | { readonly status: 'ready'; readonly title: string; readonly model?: string; readonly evidence?: string }
  | { readonly status: 'accepted' | 'unavailable' | 'unknown'; readonly comparisonReady?: boolean }

/** One bound Host connection for this selection. */
export interface TextCompanionHost {
  request(request: TextCompanionRequest, signal: AbortSignal): Promise<TextCompanionAnswer>
  release(activityId: string, action: 'pause' | 'stop' | 'cancel-question'): void
}

/** Commands scoped to one Session dialog in the trusted primary document. */
export interface TextCompanionBridge {
  start(viewId: string, windowId: string, sessionId: string): Promise<boolean>
  state(viewId: string): Promise<TextCompanionState>
  pause(viewId: string): Promise<void>
  stop(viewId: string): Promise<void>
  ask(viewId: string, question: string): Promise<TextCompanionQuestionResult>
}

/** One short-lived code issued for a single Edge tab connection. */
export interface EdgeAudioPairing {
  readonly port: number
  readonly code: string
}

/** Browser-assigned window and tab IDs fixed at pairing. */
export interface EdgeTabIdentity {
  readonly windowId: number
  readonly tabId: number
}

/** Two increasing positions in the same media timeline, in milliseconds. */
export interface EdgeFragmentInterval {
  readonly startMs: number
  readonly endMs: number
}

/** Playback state of the single visible player in the explicitly paired tab. */
export interface EdgeReviewPlayback {
  readonly player: string
  readonly positionMs: number
  readonly playing: boolean
}

/** A single cancellable note addressed to the original pet Session. */
export interface EdgeReviewSpeech {
  readonly id: string
  readonly sessionId: string
  readonly summary: string
}

/** Local playback and announcement admission. Playback samples are transient. */
export type EdgeReviewState = { readonly phase: 'idle' } | {
  readonly phase: 'pairing' | 'playing' | 'paused' | 'offered' | 'ended'
  readonly pairing?: EdgeAudioPairing
}

/** Playback verification of one approved key-frame answer. */
export interface EdgeReviewBridge {
  capture(windowId: string, videoId: string): Promise<EdgeAudioPairing | null>
  start(windowId: string, sessionId: string, videoId: string, summary: string): Promise<boolean>
  state(): Promise<EdgeReviewState>
  stop(): Promise<void>
  subscribe(listener: (message: EdgeReviewSpeech | null) => void): () => void
}

/** Narrow IPC surface exposed on the primary Desktop document. */
export interface ExternalObservationBridge {
  readonly textCompanion: TextCompanionBridge
  readonly edgeReview: EdgeReviewBridge
  list(): Promise<readonly ExternalWindowOption[]>
  start(id: string): Promise<boolean>
  stop(): Promise<void>
  state(): Promise<ExternalObservationState>
  pairAudio(): Promise<EdgeAudioPairing | null>
  stopAudio(): Promise<void>
  requestKeyFrame(id: string): Promise<boolean>
  readKeyFrame(id: string): Promise<ExternalWindowImage | null>
  retainKeyFrame(id: string, sessionId: string): Promise<KeyFrameRetentionResult>
  sendKeyFrame(id: string, sessionId: string, question: string): Promise<KeyFrameModelResult>
  cancelKeyFrameModel(id: string): Promise<void>
  discardKeyFrame(): Promise<void>
}
