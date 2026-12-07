/** Native window owned by the Windows Desktop shell. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { BrowserWindow, ipcMain, screen, type IpcMainInvokeEvent, type Point, type WebContents, type WebFrameMain } from 'electron'
import { DESKTOP_IPC, DESKTOP_PET_PAGE, type DesktopCompanionMessage, type DesktopPetCopy, type DesktopPetLayout } from './ipc.ts'
import type { DesktopLocale } from './locale.ts'
import { petSessionCopy } from './pet-copy.ts'
import { PET_AVATAR_RADIUS, placeDesktopPet } from './pet-placement.ts'

interface DesktopPetWindowOptions {
  readonly preload: string
  readonly userData: string
  readonly locale: () => DesktopLocale
  readonly available: () => boolean
  readonly returnToMain: () => void
  readonly assertPrimarySender: (event: IpcMainInvokeEvent) => BrowserWindow
  readonly readinessChanged: () => void
}

const COMMANDS: ReadonlySet<unknown> = new Set(['bind', 'new', 'send', 'open', 'voice', 'observe'])
const CHANNELS = [DESKTOP_IPC.petCopy, DESKTOP_IPC.petClose,
  DESKTOP_IPC.petConnect, DESKTOP_IPC.petCommand, DESKTOP_IPC.petLayout, DESKTOP_IPC.petDrag,
  DESKTOP_IPC.petPrimary, DESKTOP_IPC.petPublish]

interface PetEntry {
  readonly id: number
  readonly window: BrowserWindow
  readonly opened: Promise<boolean>
  connected: boolean
  layout: DesktopPetLayout
  replyVisible: boolean
  placement: ReturnType<typeof placeDesktopPet>
  dragAnchor: Point | undefined
  openingSession?: string
  companion?: {
    readonly message: DesktopCompanionMessage
    forwarded: boolean
    visible: boolean
  }
}

function loadPosition(path: string): Point | undefined {
  try {
    const saved: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (typeof saved === 'object' && saved !== null && 'x' in saved && 'y' in saved &&
      typeof saved.x === 'number' && Number.isInteger(saved.x) && Math.abs(saved.x) < 2 ** 31 &&
      typeof saved.y === 'number' && Number.isInteger(saved.y) && Math.abs(saved.y) < 2 ** 31) return { x: saved.x, y: saved.y }
    throw new Error('expected integer screen coordinates')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('desktop pet: using the default position', error)
    return undefined
  }
}

function needsBackgroundUpdates(snapshot: unknown): boolean {
  if (typeof snapshot !== 'object' || snapshot === null) return false
  const voice = 'voice' in snapshot ? snapshot.voice : undefined
  if (typeof voice === 'object' && voice !== null && 'phase' in voice && (voice.phase === 'preparing' || voice.phase === 'ready')) return true
  const reply = 'reply' in snapshot ? snapshot.reply : undefined
  return typeof reply === 'object' && reply !== null && 'phase' in reply
    && (reply.phase === 'thinking' || reply.phase === 'replying')
}

/** Owns one pet window and accepts actions only from its current local main frame. */
export class DesktopPetWindow {
  private current: PetEntry | undefined
  private primary: WebFrameMain | undefined
  private backgroundContents: { readonly contents: WebContents; readonly throttled: boolean } | undefined
  private disposed = false
  private readonly positionFile: string
  private preferredPosition: Point | undefined
  private positionSaved = Promise.resolve(true)
  private readonly onDisplayChange = (): void => {
    if (this.current !== undefined) this.place(this.current)
  }

  /** @param options - Desktop user data, preload path, locale, workspace availability, and primary-window action. */
  constructor(private readonly options: DesktopPetWindowOptions) {
    this.positionFile = join(options.userData, 'desktop', 'companion-position.json')
    this.preferredPosition = loadPosition(this.positionFile)
    ipcMain.handle(DESKTOP_IPC.petCopy, (event): DesktopPetCopy => {
      this.ownedWindow(event)
      const { id, messages } = options.locale()
      return {
        language: id, actions: messages.petActions, returnToMain: messages.petReturn, close: messages.petClose, session: petSessionCopy(id),
      }
    })
    ipcMain.handle(DESKTOP_IPC.petClose, (event) => { this.ownedWindow(event).close() })
    ipcMain.handle(DESKTOP_IPC.petConnect, (event) => {
      this.ownedWindow(event)
      const entry = this.current
      if (entry === undefined || entry.connected) return
      entry.connected = true
      entry.window.webContents.send(DESKTOP_IPC.petPlacement, entry.placement.content)
      this.forward(entry, { kind: 'attach' })
      this.forwardCompanionMessage(entry)
    })
    ipcMain.handle(DESKTOP_IPC.petCommand, (event, command: unknown) => {
      this.ownedWindow(event)
      const entry = this.current
      if (entry === undefined || !this.options.available() || typeof command !== 'object' || command === null
        || !('kind' in command) || !COMMANDS.has(command.kind)) return false
      if (command.kind === 'open') {
        if (!('token' in command) || typeof command.token !== 'string' || command.token.length !== 36) return false
        if ('messageId' in command && (typeof command.messageId !== 'string' || command.messageId !== entry.companion?.message.id)) return false
        const delivered = this.forward(entry, command)
        if (delivered) entry.openingSession = command.token
        return delivered
      }
      const delivered = this.forward(entry, command)
      if (delivered && command.kind === 'observe') this.options.returnToMain()
      return delivered
    })
    ipcMain.handle(DESKTOP_IPC.petLayout, (event, mode: unknown, replyVisible: unknown, messageId?: unknown) => {
      this.ownedWindow(event)
      if (mode !== 'idle' && mode !== 'text' && mode !== 'details' && mode !== 'voice' && mode !== 'collapsed') {
        throw new Error('desktop pet: invalid layout')
      }
      if (typeof replyVisible !== 'boolean' || (messageId !== undefined && typeof messageId !== 'string')) {
        throw new Error('desktop pet: invalid reply visibility')
      }
      const entry = this.current
      if (entry === undefined) return
      if (entry.layout !== mode || entry.replyVisible !== replyVisible) {
        const catalogueChanged = (entry.layout === 'details') !== (mode === 'details')
        entry.layout = mode
        entry.replyVisible = replyVisible
        this.place(entry)
        if (catalogueChanged) this.forward(entry, { kind: 'catalogue', shown: mode === 'details' })
      }
      const companion = entry.companion
      if (replyVisible && companion !== undefined && companion.forwarded && !companion.visible &&
        messageId === companion.message.id && entry.window.isVisible()) {
        companion.visible = true
        console.info('desktop pet: companion message displayed', messageId)
      }
    })
    ipcMain.handle(DESKTOP_IPC.petDrag, (event, phase: unknown, grabX: unknown, grabY: unknown) => {
      this.ownedWindow(event)
      if (phase !== 'move' && phase !== 'drop' && phase !== 'cancel') throw new Error('desktop pet: invalid drag phase')
      if (typeof grabX !== 'number' || !Number.isFinite(grabX) || Math.abs(grabX) > PET_AVATAR_RADIUS ||
        typeof grabY !== 'number' || !Number.isFinite(grabY) || Math.abs(grabY) > PET_AVATAR_RADIUS) {
        throw new Error('desktop pet: invalid drag offset')
      }
      const entry = this.current
      if (entry === undefined) return false
      if (phase === 'cancel') {
        entry.dragAnchor = undefined
        this.place(entry)
        return true
      }
      const pointer = screen.getCursorScreenPoint()
      entry.dragAnchor = { x: Math.round(pointer.x - grabX), y: Math.round(pointer.y - grabY) }
      this.place(entry)
      if (phase === 'move') return true
      const anchor = entry.placement.anchor
      entry.dragAnchor = undefined
      this.preferredPosition = anchor
      this.positionSaved = this.positionSaved.then(async () => {
        await writeFileAtomic(this.positionFile, `${JSON.stringify(anchor)}\n`, { mode: 0o600, dirMode: 0o700 })
        return true
      }).catch((error: unknown) => {
        console.warn('desktop pet: position kept in memory because saving failed', error)
        return false
      })
      return this.positionSaved
    })
    ipcMain.handle(DESKTOP_IPC.petPrimary, (event, ready: unknown) => {
      const owner = options.assertPrimarySender(event)
      if (typeof ready !== 'boolean') throw new Error('desktop pet: invalid Client readiness')
      if (!ready) { this.disconnectPrimary(); return }
      this.primary = owner.webContents.mainFrame
      options.readinessChanged()
    })
    ipcMain.handle(DESKTOP_IPC.petPublish, (event, id: unknown, snapshot: unknown) => {
      options.assertPrimarySender(event)
      const entry = this.current
      if (entry?.connected && entry.id === id && this.primary === event.senderFrame) {
        if (entry.openingSession !== undefined && typeof snapshot === 'object' && snapshot !== null
          && 'opened' in snapshot && snapshot.opened === entry.openingSession) {
          delete entry.openingSession
          this.options.returnToMain()
        }
        this.followBackground(needsBackgroundUpdates(snapshot) ? event.sender : undefined)
        entry.window.webContents.send(DESKTOP_IPC.petSnapshot, snapshot)
      }
    })
  }

  /**
   * Offer a committed local message to the pet window owned by this Desktop.
   * @param message - Message and exact destination already saved by the Host.
   * @returns After opening or reusing the pet and queuing its preview.
   */
  async presentCompanionMessage(message: DesktopCompanionMessage): Promise<void> {
    if (!await this.open()) return
    const entry = this.current
    if (entry === undefined || entry.companion?.message.id === message.id) return
    entry.companion = { message, forwarded: false, visible: false }
    this.forwardCompanionMessage(entry)
  }

  /** Whether the currently owned primary frame has a live pet controller. */
  get ready(): boolean { return this.primary !== undefined && !this.primary.detached }

  /**
   * Show or raise the pet without activating it. Concurrent requests share the same window load.
   * @returns Whether the window opened or was already open. A cancelled or failed load returns false.
   */
  async open(): Promise<boolean> {
    if (this.disposed || !this.ready || !this.options.available()) return false
    const current = this.current
    if (current !== undefined) {
      const opened = await current.opened
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- The primary frame can disconnect during opening.
      if (!opened || this.current !== current || !this.ready || !this.options.available()) return false
      if (!current.window.isVisible() || current.window.isMinimized()) current.window.showInactive()
      current.window.moveTop()
      return true
    }

    const placement = this.placement('idle', false)
    const window = new BrowserWindow({
      title: this.options.locale().messages.aboutProduct,
      ...placement.bounds,
      show: false,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      webPreferences: {
        preload: this.options.preload,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        devTools: false,
      },
    })
    const opening = Promise.withResolvers<boolean>()
    const entry: PetEntry = { id: window.id, window, opened: opening.promise,
      connected: false, layout: 'idle', replyVisible: false, placement, dragAnchor: undefined }
    this.current = entry
    screen.on('display-added', this.onDisplayChange)
    screen.on('display-removed', this.onDisplayChange)
    screen.on('display-metrics-changed', this.onDisplayChange)
    window.once('closed', () => {
      if (this.current === entry) this.detach(entry)
      opening.resolve(false)
    })
    const fail = (error: unknown): void => {
      if (this.current?.window !== window) return
      console.warn('desktop pet: window unavailable', error)
      this.close()
    }
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-frame-navigate', (event) => { event.preventDefault() })
    window.webContents.on('will-navigate', (event) => { event.preventDefault() })
    window.webContents.on('will-attach-webview', (event) => { event.preventDefault() })
    window.webContents.on('preload-error', (_event, _path, error) => { fail(error) })
    window.webContents.on('render-process-gone', (_event, details) => { fail(details.reason) })

    void window.loadURL(DESKTOP_PET_PAGE).then(() => {
      if (this.current?.window !== window) return
      if (!this.ready || !this.options.available()) { this.close(); return }
      window.showInactive()
      opening.resolve(true)
    }).catch(fail)
    return opening.promise
  }

  /** Withdraw the pet and invalidate an outstanding load. */
  close(): void {
    const entry = this.current
    if (entry === undefined) return
    this.detach(entry)
    entry.window.destroy()
  }

  /** Drop the primary document's readiness when the Client or its renderer goes away. */
  disconnectPrimary(): void {
    if (this.primary === undefined) return
    this.primary = undefined
    this.close()
    this.options.readinessChanged()
  }

  /**
   * Close the pet and release IPC handlers before Desktop shutdown.
   * @returns Completion of any position write accepted before shutdown.
   */
  async dispose(): Promise<void> {
    if (!this.disposed) {
      this.disposed = true
      this.close()
      for (const channel of CHANNELS) ipcMain.removeHandler(channel)
      this.primary = undefined
    }
    await this.positionSaved
  }

  private detach(entry: PetEntry): void {
    this.current = undefined
    screen.off('display-added', this.onDisplayChange)
    screen.off('display-removed', this.onDisplayChange)
    screen.off('display-metrics-changed', this.onDisplayChange)
    this.followBackground(undefined)
    this.forward(entry, { kind: 'detach' })
  }

  private placement(mode: DesktopPetLayout, replyVisible: boolean, anchor = this.preferredPosition) {
    const display = anchor === undefined ? screen.getPrimaryDisplay() : screen.getDisplayNearestPoint(anchor)
    return placeDesktopPet(display.workArea, mode, replyVisible, anchor)
  }

  private place(entry: PetEntry): void {
    const prior = entry.placement
    const next = this.placement(entry.layout, entry.replyVisible, entry.dragAnchor)
    entry.placement = next
    const { x, y, width, height } = next.bounds
    if (prior.bounds.x !== x || prior.bounds.y !== y || prior.bounds.width !== width || prior.bounds.height !== height) {
      entry.window.setBounds(next.bounds)
    }
    const before = prior.content
    const after = next.content
    if (entry.connected && (before.avatarX !== after.avatarX || before.avatarY !== after.avatarY ||
      before.dockAbove !== after.dockAbove || before.panelBelow !== after.panelBelow ||
      before.panelGap !== after.panelGap || before.panelHeight !== after.panelHeight)) {
      entry.window.webContents.send(DESKTOP_IPC.petPlacement, after)
    }
  }

  private followBackground(contents: WebContents | undefined): void {
    const prior = this.backgroundContents
    if (prior?.contents === contents) return
    this.backgroundContents = undefined
    if (prior !== undefined && !prior.contents.isDestroyed()) prior.contents.setBackgroundThrottling(prior.throttled)
    if (contents === undefined) return
    // Voice and the Chat stream consume updates while the primary window is hidden.
    const throttled = contents.getBackgroundThrottling()
    this.backgroundContents = { contents, throttled }
    if (throttled) contents.setBackgroundThrottling(false)
  }

  private forward(entry: PetEntry, action: object): boolean {
    const frame = this.primary
    if (!entry.connected || frame === undefined || frame.detached || !frame.url.startsWith('dsh-app://app/')) return false
    try {
      frame.send(DESKTOP_IPC.petEvent, entry.id, action)
      return true
    } catch (_error) {
      this.disconnectPrimary()
      return false
    }
  }

  private forwardCompanionMessage(entry: PetEntry): void {
    const pending = entry.companion
    if (pending === undefined || pending.forwarded) return
    pending.forwarded = this.forward(entry, { kind: 'companion-message', message: pending.message })
  }

  private ownedWindow(event: IpcMainInvokeEvent): BrowserWindow {
    const window = this.current?.window
    if (window === undefined || window.isDestroyed() || event.sender !== window.webContents
      || event.senderFrame === null || event.senderFrame !== window.webContents.mainFrame
      || event.senderFrame.url !== DESKTOP_PET_PAGE) {
      throw new Error('desktop pet: rejected IPC from an unowned frame')
    }
    return window
  }
}
