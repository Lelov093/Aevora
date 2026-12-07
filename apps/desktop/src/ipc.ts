/** Typed preload operations exposed only by the Electron shell. */

import type { DesktopKeyboardApi, DesktopShortcutsApi } from '@deepseek-ai/dsh-client-shortcuts/protocol'
import type { IpcMainInvokeEvent } from 'electron'
import type { DesktopBrowserBridge } from '@deepseek-ai/dsh-client-ui-sidebar-browser/types'
import type { DesktopFileDrag } from '@deepseek-ai/dsh-util-file-drag'
import type { ExternalObservationBridge } from './external-observation-protocol.ts'

/** IPC channel names kept private to the desktop application bundle. */
export const DESKTOP_IPC = {
  shortcutsInput: 'dsh-desktop:shortcuts-input',
  shortcutsCloseWindow: 'dsh-desktop:shortcuts-close-window',
  shortcutsGet: 'dsh-desktop:shortcuts-get',
  shortcutsEdit: 'dsh-desktop:shortcuts-edit',
  shortcutsChanged: 'dsh-desktop:shortcuts-changed',
  shortcutsRecording: 'dsh-desktop:shortcuts-recording',
  boot: 'dsh-desktop:boot',
  enterWorkspace: 'dsh-desktop:enter-workspace',
  onboardingActive: 'dsh-desktop:onboarding-active',
  onboardingApiKey: 'dsh-desktop:onboarding-api-key',
  bootFailed: 'dsh-desktop:boot-failed',
  browserAcquire: 'dsh-desktop:browser-acquire',
  browserRelease: 'dsh-desktop:browser-release',
  browserOpenRequested: 'dsh-desktop:browser-open-requested',
  directoryPick: 'dsh-desktop:directory-pick',
  petOpen: 'dsh-desktop:pet-open',
  petCopy: 'dsh-desktop:pet-copy',
  petClose: 'dsh-desktop:pet-close',
  petConnect: 'dsh-desktop:pet-connect',
  petCommand: 'dsh-desktop:pet-command',
  petLayout: 'dsh-desktop:pet-layout',
  petDrag: 'dsh-desktop:pet-drag',
  petPlacement: 'dsh-desktop:pet-placement',
  petEvent: 'dsh-desktop:pet-event',
  petPrimary: 'dsh-desktop:pet-primary',
  petPublish: 'dsh-desktop:pet-publish',
  petSnapshot: 'dsh-desktop:pet-snapshot',
  observationList: 'dsh-desktop:observation-list',
  observationStart: 'dsh-desktop:observation-start',
  observationStop: 'dsh-desktop:observation-stop',
  observationState: 'dsh-desktop:observation-state',
  textCompanionStart: 'dsh-desktop:text-companion-start',
  textCompanionState: 'dsh-desktop:text-companion-state',
  textCompanionPause: 'dsh-desktop:text-companion-pause',
  textCompanionStop: 'dsh-desktop:text-companion-stop',
  textCompanionAsk: 'dsh-desktop:text-companion-ask',
  observationPairAudio: 'dsh-desktop:observation-pair-audio',
  observationStopAudio: 'dsh-desktop:observation-stop-audio',
  observationKeyFrameRequest: 'dsh-desktop:observation-key-frame-request',
  observationKeyFrameRead: 'dsh-desktop:observation-key-frame-read',
  observationKeyFrameRetain: 'dsh-desktop:observation-key-frame-retain',
  observationKeyFrameSend: 'dsh-desktop:observation-key-frame-send',
  observationKeyFrameModelCancel: 'dsh-desktop:observation-key-frame-model-cancel',
  observationKeyFrameDiscard: 'dsh-desktop:observation-key-frame-discard',
  edgeReviewStart: 'dsh-desktop:edge-review-start',
  edgeTabFrame: 'dsh-desktop:edge-tab-frame',
  edgeReviewState: 'dsh-desktop:edge-review-state',
  edgeReviewStop: 'dsh-desktop:edge-review-stop',
  edgeReviewSpeech: 'dsh-desktop:edge-review-speech',
  fileDragPrepare: 'dsh-desktop:file-drag-prepare',
  fileDragCancel: 'dsh-desktop:file-drag-cancel',
  fileDragStart: 'dsh-desktop:file-drag-start',
  fileDragRelease: 'dsh-desktop:file-drag-release',
  deviceInfo: 'dsh-desktop:device-info',
  localeBootstrap: 'dsh-desktop:locale-bootstrap',
  localeChanged: 'dsh-desktop:locale-changed',
  updatesStatus: 'dsh-desktop:updates-status',
  updatesOpen: 'dsh-desktop:updates-open',
  updatesPresentation: 'dsh-desktop:updates-presentation',
  nativeThemeSet: 'dsh-desktop:native-theme-set',
  windowFullscreen: 'dsh-desktop:window-fullscreen',
  windowsAppearance: 'dsh-desktop:windows-appearance',
  windowsMenu: 'dsh-desktop:windows-menu',
} as const

/** Desktop release update state rendered by desktop-owned UI. */
export type DesktopUpdatePreparationFailureKind = 'stop-failed' | 'tasks-changed' | 'tasks-unavailable' | 'fullscreen-timeout'

export interface DesktopUpdateState {
  readonly phase: 'idle' | 'checking' | 'available' | 'downloading' | 'verifying' | 'installing' | 'ready' | 'error'
  readonly version?: string
  readonly message?: string
  /** Main-owned diagnostics without subprocess output or credentials; hidden until expanded. */
  readonly technicalDetails?: string
  readonly percent?: number
  readonly failedOperation?: 'check' | 'download' | 'install'
  /** Main-owned preparation cause; UI wording is selected by the active locale. */
  readonly preparationFailure?: DesktopUpdatePreparationFailureKind
}

/** Classified failure copy selected by the Web locale without exposing raw updater diagnostics. */
export type DesktopUpdateFailureKind =
  | 'check'
  | 'check-network'
  | 'download'
  | 'download-network'
  | 'install'
  | 'install-network'
  | 'stop-failed'
  | 'tasks-changed'
  | 'tasks-unavailable'
  | 'fullscreen-timeout'

/** Semantic status content; actions open main-process confirmation dialogs only. */
export interface DesktopUpdatePresentation {
  readonly phase: DesktopUpdateState['phase']
  readonly version?: string
  readonly percent?: number
  readonly failure?: DesktopUpdateFailureKind
}

/** Product documents cannot supply update versions, package URLs, or installation authorization. */
export interface DshDesktopProductApi {
  readonly protocolVersion: 1
  readonly browser: DesktopBrowserBridge
  /**
   * Open the Windows desktop pet from the owned application frame. Absent on other platforms.
   * @returns Whether the pet window is open.
   */
  openDesktopPet?(): Promise<boolean>
  readonly desktopPet?: DesktopPetClientBridge
  readonly externalObservation?: ExternalObservationBridge
  readonly fileDrag: DesktopFileDrag
  readonly keyboard: DesktopKeyboardApi
  readonly shortcuts: DesktopShortcutsApi
  /**
   * Local machine description for the feedback questionnaire.
   * @returns `name=value` fields separated by `; `, with no hostname, user name, or serial number.
   */
  deviceInfo(): Promise<string>
  readonly updates: {
    status(): Promise<DesktopUpdatePresentation>
    open(): Promise<void>
    subscribe(listener: (state: DesktopUpdatePresentation) => void): () => void
  }
}

/** Scheme of Desktop-owned application documents. */
export const SCHEME = 'dsh-app'

/** Local document allowed to invoke the pet's window actions. */
export const DESKTOP_PET_PAGE = `${SCHEME}://shell/pet.html`

/** Localized names for the controls of the isolated pet window. */
export interface DesktopPetCopy {
  readonly language: string
  readonly actions: string
  readonly returnToMain: string
  readonly close: string
  readonly session: Readonly<Record<string, string>>
}

/** Lower controls of the native companion window. */
export type DesktopPetLayout = 'idle' | 'text' | 'details' | 'voice' | 'collapsed'

/** Durable companion text carried from the local Host to its desktop pet. */
export interface DesktopCompanionMessage {
  readonly id: string
  readonly sessionId: string
  readonly speaker: string
  readonly text: string
}

/** Native placement relative to the pet document, in device-independent pixels. */
export interface DesktopPetPlacement {
  readonly avatarX: number
  readonly avatarY: number
  readonly dockAbove: boolean
  readonly panelBelow: boolean
  readonly panelGap: number
  readonly panelHeight: number
}

/** The latest pointer position, the last position to save, or a cancelled gesture. */
export type DesktopPetDrag = 'move' | 'drop' | 'cancel'

/** Narrow relay between the local pet page and the primary Client's Session services. */
export interface DesktopPetClientBridge {
  /** @returns Whether the active Profile has a ready pet controller. */
  available(): boolean
  /** @param listener - Entry availability observer. @returns Unsubscribe function. */
  subscribeAvailability(listener: () => void): () => void
  /** @param listener - Consumer of events for the current pet window. @returns Unsubscribe function. */
  subscribe(listener: (id: number, event: unknown) => void): () => void
  /** @param id - Pet instance receiving the snapshot. @param snapshot - Display data. */
  publish(id: number, snapshot: object): Promise<void>
}

/**
 * Reject IPC outside the allowed Desktop document origins.
 * @param event - IPC caller whose frame URL supplies the origin.
 * @param hostnames - Desktop document hosts allowed for this operation.
 */
export function assertDesktopSender(event: IpcMainInvokeEvent, hostnames: readonly string[]): void {
  const senderFrame = event.senderFrame
  if (senderFrame === null) throw new Error('dsh desktop: rejected IPC without a sender frame')
  const url = new URL(senderFrame.url)
  if (url.protocol !== `${SCHEME}:` || !hostnames.includes(url.hostname)) {
    throw new Error('dsh desktop: rejected IPC from an unowned renderer')
  }
}
