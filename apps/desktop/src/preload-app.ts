/** Origin-scoped boot, native directory selection, host paths of picked files, and update presentation with native confirmation actions. */

import type { DesktopShortcutInput, ShortcutConfigSnapshot, ShortcutSaveResult } from '@deepseek-ai/dsh-client-shortcuts/protocol'
import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import { DESKTOP_IPC, SCHEME, type DshDesktopProductApi, type DesktopUpdatePresentation } from './ipc.ts'
import { PLATFORM_IPC } from './platform-ipc.ts'
import { markDocumentPlatform, syncWindowFullscreen } from './preload-platform.ts'
import { syncNativeTheme } from './preload-theme.ts'
import { syncWindowsAppearance } from './preload-windows.ts'
import { installMandatoryUpdateOverlay } from './preload-mandatory-overlay.ts'
import { createDesktopBrowserBridge } from './preload-browser.ts'
import type { FileDragHandle } from '@deepseek-ai/dsh-util-file-drag'

function createProductApi(): DshDesktopProductApi {
  const petAvailability = new Set<() => void>()
  let petAvailable = false
  const updatePetAvailability = (value: boolean): void => {
    if (petAvailable === value) return
    petAvailable = value
    for (const listener of petAvailability) listener()
  }
  return {
    protocolVersion: 1,
    browser: createDesktopBrowserBridge(),
    fileDrag: {
      prepare: (source, requestId) => ipcRenderer.invoke(DESKTOP_IPC.fileDragPrepare, source, requestId) as
        Promise<FileDragHandle | undefined>,
      cancel: (requestId) => { void ipcRenderer.invoke(DESKTOP_IPC.fileDragCancel, requestId).catch((_error: unknown) => {
        // Main-process shutdown cancels any remaining preparations.
      }) },
      start: handle => ipcRenderer.invoke(DESKTOP_IPC.fileDragStart, handle) as Promise<boolean>,
      release: (handle) => { void ipcRenderer.invoke(DESKTOP_IPC.fileDragRelease, handle).catch((_error: unknown) => {
        // Main-process shutdown also releases every prepared file.
      }) },
    },
    deviceInfo: () => ipcRenderer.invoke(DESKTOP_IPC.deviceInfo) as Promise<string>,
    keyboard: {
      closeWindow: revision => ipcRenderer.invoke(DESKTOP_IPC.shortcutsCloseWindow, revision) as Promise<void>,
      subscribe: (listener) => {
        const handle = (_event: Electron.IpcRendererEvent, input: DesktopShortcutInput): void => {
          if (input.kind === 'iframe') {
            const element = document.activeElement
            if (!(element instanceof HTMLIFrameElement) || !element.isConnected
              || !element.matches('iframe[data-sidebar-browser-frame], iframe[data-html-preview]')) return
            if (input.frameName === '' || element.name !== input.frameName) return
          }
          if (input.kind === 'webview') {
            const element = document.activeElement
            if (element?.matches('webview[data-sidebar-browser-frame]') !== true || !element.isConnected
              || input.frameName === '' || element.getAttribute('name') !== input.frameName) return
          }
          listener(input)
        }
        ipcRenderer.on(DESKTOP_IPC.shortcutsInput, handle)
        return () => { ipcRenderer.off(DESKTOP_IPC.shortcutsInput, handle) }
      },
    },
    ...(process.platform !== 'win32' ? {} : {
      openDesktopPet: () => ipcRenderer.invoke(DESKTOP_IPC.petOpen) as Promise<boolean>,
      desktopPet: {
        available: () => petAvailable,
        subscribeAvailability(listener) {
          petAvailability.add(listener)
          return () => { petAvailability.delete(listener) }
        },
        subscribe(listener) {
          let subscribed = true
          const handle = (_event: Electron.IpcRendererEvent, id: number, action: unknown): void => { listener(id, action) }
          ipcRenderer.on(DESKTOP_IPC.petEvent, handle)
          void ipcRenderer.invoke(DESKTOP_IPC.petPrimary, true).then(() => {
            if (subscribed) updatePetAvailability(true)
          }).catch(console.error)
          return () => {
            if (!subscribed) return
            subscribed = false
            ipcRenderer.off(DESKTOP_IPC.petEvent, handle)
            updatePetAvailability(false)
            void ipcRenderer.invoke(DESKTOP_IPC.petPrimary, false).catch(console.error)
          }
        },
        publish: (id, snapshot) => ipcRenderer.invoke(DESKTOP_IPC.petPublish, id, snapshot) as Promise<void>,
      },
      externalObservation: {
        textCompanion: {
          start: (viewId, id, sessionId) => ipcRenderer.invoke(DESKTOP_IPC.textCompanionStart, viewId, id, sessionId),
          state: viewId => ipcRenderer.invoke(DESKTOP_IPC.textCompanionState, viewId),
          pause: viewId => ipcRenderer.invoke(DESKTOP_IPC.textCompanionPause, viewId),
          stop: viewId => ipcRenderer.invoke(DESKTOP_IPC.textCompanionStop, viewId),
          ask: (viewId, question) => ipcRenderer.invoke(DESKTOP_IPC.textCompanionAsk, viewId, question),
        },
        edgeReview: {
          capture: (id, videoId) => ipcRenderer.invoke(DESKTOP_IPC.edgeTabFrame, id, videoId),
          start: (id, sessionId, videoId, summary) => ipcRenderer.invoke(DESKTOP_IPC.edgeReviewStart, id, sessionId, videoId, summary),
          state: () => ipcRenderer.invoke(DESKTOP_IPC.edgeReviewState),
          stop: () => ipcRenderer.invoke(DESKTOP_IPC.edgeReviewStop),
          subscribe: (listener) => {
            const handle = (_event: IpcRendererEvent, message: Parameters<typeof listener>[0]): void => { listener(message) }
            ipcRenderer.on(DESKTOP_IPC.edgeReviewSpeech, handle)
            return () => { ipcRenderer.off(DESKTOP_IPC.edgeReviewSpeech, handle) }
          },
        },
        list: () => ipcRenderer.invoke(DESKTOP_IPC.observationList),
        start: id => ipcRenderer.invoke(DESKTOP_IPC.observationStart, id),
        stop: () => ipcRenderer.invoke(DESKTOP_IPC.observationStop),
        state: () => ipcRenderer.invoke(DESKTOP_IPC.observationState),
        pairAudio: () => ipcRenderer.invoke(DESKTOP_IPC.observationPairAudio),
        stopAudio: () => ipcRenderer.invoke(DESKTOP_IPC.observationStopAudio),
        requestKeyFrame: id => ipcRenderer.invoke(DESKTOP_IPC.observationKeyFrameRequest, id),
        readKeyFrame: id => ipcRenderer.invoke(DESKTOP_IPC.observationKeyFrameRead, id),
        retainKeyFrame: (id, sessionId) => ipcRenderer.invoke(DESKTOP_IPC.observationKeyFrameRetain, id, sessionId),
        sendKeyFrame: (id, sessionId, question) => ipcRenderer.invoke(DESKTOP_IPC.observationKeyFrameSend, id, sessionId, question),
        cancelKeyFrameModel: id => ipcRenderer.invoke(DESKTOP_IPC.observationKeyFrameModelCancel, id),
        discardKeyFrame: () => ipcRenderer.invoke(DESKTOP_IPC.observationKeyFrameDiscard),
      },
    }),
    shortcuts: {
      get: definitions => ipcRenderer.invoke(DESKTOP_IPC.shortcutsGet, definitions) as Promise<ShortcutConfigSnapshot>,
      edit: (edit, revision) => ipcRenderer.invoke(DESKTOP_IPC.shortcutsEdit, edit, revision) as Promise<ShortcutSaveResult>,
      recording: active => ipcRenderer.invoke(DESKTOP_IPC.shortcutsRecording, active) as Promise<void>,
      subscribe(listener) {
        const handle = (_event: Electron.IpcRendererEvent, snapshot: ShortcutConfigSnapshot): void => { listener(snapshot) }
        ipcRenderer.on(DESKTOP_IPC.shortcutsChanged, handle)
        return () => { ipcRenderer.off(DESKTOP_IPC.shortcutsChanged, handle) }
      },
    },
    updates: {
      status: () => ipcRenderer.invoke(DESKTOP_IPC.updatesStatus) as Promise<DesktopUpdatePresentation>,
      open: () => ipcRenderer.invoke(DESKTOP_IPC.updatesOpen) as Promise<void>,
      subscribe(listener) {
        const handle = (_event: Electron.IpcRendererEvent, state: DesktopUpdatePresentation): void => { listener(state) }
        ipcRenderer.on(DESKTOP_IPC.updatesPresentation, handle)
        return () => { ipcRenderer.off(DESKTOP_IPC.updatesPresentation, handle) }
      },
    },
  }
}

if (location.protocol === `${SCHEME}:` && location.hostname === 'app') {
  contextBridge.exposeInMainWorld('dshOnboarding', {
    hasApiKey: () => ipcRenderer.invoke(DESKTOP_IPC.onboardingApiKey) as Promise<boolean>,
    setActive: (active: boolean) => { ipcRenderer.send(DESKTOP_IPC.onboardingActive, active) },
  })
  ipcRenderer.on(DESKTOP_IPC.enterWorkspace, () => {
    const body = document.body
    const previous = body.getAttribute('tabindex')
    body.tabIndex = -1
    body.focus({ preventScroll: true })
    if (previous === null) body.removeAttribute('tabindex')
    else body.setAttribute('tabindex', previous)
  })
  syncWindowsAppearance()
  if (process.platform === 'win32') installMandatoryUpdateOverlay()
  contextBridge.exposeInMainWorld('__DSH_DIRECTORY_PICKER__', {
    pick: () => ipcRenderer.invoke(DESKTOP_IPC.directoryPick) as Promise<string | null>,
  })
  // The composer cites dropped, picked, and pasted files and folders that
  // have a real path as `@path` references instead of uploading them; a
  // File without one (pasted bytes) answers '' and uploads as before.
  contextBridge.exposeInMainWorld('__DSH_HOST_PATHS__', {
    pathFor: (file: File) => webUtils.getPathForFile(file),
  })
  contextBridge.exposeInMainWorld('dshDesktopBoot', {
    ready: () => ipcRenderer.invoke(DESKTOP_IPC.boot) as Promise<unknown>,
    failed: (message: string) => ipcRenderer.invoke(DESKTOP_IPC.bootFailed, message) as Promise<void>,
  })
  contextBridge.exposeInMainWorld('dshPlatform', {
    open: (page: 'usage' | 'top-up', bounds: { x: number; y: number; width: number; height: number }) => ipcRenderer.invoke(PLATFORM_IPC.open, page, bounds),
    setBounds: (bounds: { x: number; y: number; width: number; height: number }) => ipcRenderer.invoke(PLATFORM_IPC.bounds, bounds),
    close: () => ipcRenderer.invoke(PLATFORM_IPC.close),
  })
}

markDocumentPlatform()
syncWindowFullscreen()
syncNativeTheme()
// Main-process IPC also verifies the owning window and top frame.
contextBridge.exposeInMainWorld('dshDesktop', location.protocol === `${SCHEME}:` && location.hostname === 'app' && process.isMainFrame ? createProductApi() : { protocolVersion: 1 })

if (location.protocol === `${SCHEME}:` && location.hostname === 'app') {
  contextBridge.exposeInMainWorld('__DSH_LOCALE__', {
    read: () => ipcRenderer.invoke(DESKTOP_IPC.localeBootstrap),
    onChange: (locale: string) => { ipcRenderer.send(DESKTOP_IPC.localeChanged, locale) },
  })
}
