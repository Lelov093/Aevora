/** Window actions exposed to the local desktop pet document. */
import { contextBridge, ipcRenderer } from 'electron'
import { DESKTOP_IPC, DESKTOP_PET_PAGE, type DesktopPetCopy, type DesktopPetDrag, type DesktopPetLayout, type DesktopPetPlacement } from './ipc.ts'

if (process.isMainFrame && location.href === DESKTOP_PET_PAGE) {
  contextBridge.exposeInMainWorld('aevoraDesktopPet', {
    copy: () => ipcRenderer.invoke(DESKTOP_IPC.petCopy) as Promise<DesktopPetCopy>,
    close: () => ipcRenderer.invoke(DESKTOP_IPC.petClose) as Promise<void>,
    connect: () => ipcRenderer.invoke(DESKTOP_IPC.petConnect) as Promise<void>,
    command: (command: object) => ipcRenderer.invoke(DESKTOP_IPC.petCommand, command) as Promise<boolean>,
    layout: (mode: DesktopPetLayout, reply: boolean, messageId?: string) =>
      ipcRenderer.invoke(DESKTOP_IPC.petLayout, mode, reply, messageId) as Promise<void>,
    drag: (phase: DesktopPetDrag, grabX: number, grabY: number) =>
      ipcRenderer.invoke(DESKTOP_IPC.petDrag, phase, grabX, grabY) as Promise<boolean>,
    subscribePlacement(listener: (placement: DesktopPetPlacement) => void) {
      const handle = (_event: Electron.IpcRendererEvent, placement: DesktopPetPlacement): void => { listener(placement) }
      ipcRenderer.on(DESKTOP_IPC.petPlacement, handle)
      return () => { ipcRenderer.off(DESKTOP_IPC.petPlacement, handle) }
    },
    subscribe(listener: (snapshot: unknown) => void) {
      const handle = (_event: Electron.IpcRendererEvent, snapshot: unknown): void => { listener(snapshot) }
      ipcRenderer.on(DESKTOP_IPC.petSnapshot, handle)
      return () => { ipcRenderer.off(DESKTOP_IPC.petSnapshot, handle) }
    },
  })
}
