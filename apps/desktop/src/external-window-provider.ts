/** Restricted paths to the CUA SDK used by the single-window verification. */
import type { CuaDriver } from '@trycua/cua-driver'
import type { ExternalWindowImage } from './external-observation-protocol.ts'
import { MAX_WINDOW_TEXT_LENGTH, readExternalWindowEditor } from './external-window-editor.ts'

const MAX_PREVIEW_BASE64_LENGTH = 2 * 1024 * 1024

/** Native window identity with an owner process. */
export interface ExternalWindowIdentity {
  readonly hwnd: bigint
  readonly pid: number
}

/** Named local window returned by the inventory. */
export interface ExternalWindow extends ExternalWindowIdentity {
  readonly label: string
  readonly edge: boolean
}

/** Editable text from one verified foreground window, or the reason the read was discarded. */
export type ExternalWindowTextSample = {
  readonly status: 'captured'
  readonly target: ExternalWindowIdentity
  /** Unix time in milliseconds when Desktop verified the returned sample. */
  readonly capturedAt: number
  readonly text: string
} | {
  readonly status: 'unavailable'
  readonly reason: 'cancelled' | 'foreground-lost' | 'target-mismatch' | 'source-unverified' | 'reader-unavailable' | 'text-unavailable'
}

/** Only the authorized observation operations used by Desktop. */
export interface ExternalWindowProvider {
  list(signal: AbortSignal): Promise<readonly ExternalWindow[]>
  isForeground(window: ExternalWindowIdentity): boolean
  frame(window: ExternalWindowIdentity, signal: AbortSignal): Promise<boolean>
  keyFrame(window: ExternalWindowIdentity, signal: AbortSignal): Promise<ExternalWindowImage | undefined>
  /**
   * Read one editor value after the Desktop has obtained consent to read window text.
   * @param window - The authorized native window identity.
   * @param signal - Lifetime of this read, including the caller's selection and deadline.
   * @returns The verified text while the window and the read are current, or an unavailable result.
   */
  readText(window: ExternalWindowIdentity, signal: AbortSignal): Promise<ExternalWindowTextSample>
  close(): Promise<void>
}

type WindowDriver = Pick<CuaDriver, 'callTool' | 'listWindows' | 'startSession'>

/**
 * Bind the Desktop observation operations to local window readers.
 * @param driver - The existing local CUA connection.
 * @param native - Foreground and window-rooted editor readers.
 * @param close - Releases the driver's native resources after the Desktop drains its reads.
 * @returns The Desktop-owned capture provider.
 */
export function createExternalWindowProvider(
  driver: WindowDriver,
  native: {
    readonly isForeground: ExternalWindowProvider['isForeground']
    readonly readEditor: typeof readExternalWindowEditor
  },
  close: ExternalWindowProvider['close'],
): ExternalWindowProvider {
  const { isForeground, readEditor } = native
  const readImage = async (window: ExternalWindowIdentity, signal: AbortSignal) => {
    signal.throwIfAborted()
    const hwnd = Number(window.hwnd)
    if (!Number.isSafeInteger(hwnd)) return undefined
    const response = await driver.callTool('get_window_state', JSON.stringify({
      pid: window.pid, window_id: hwnd,
      include_accessibility_tree: false, include_screenshot: true, max_dimension: 640,
    }), { signal })
    signal.throwIfAborted()
    if (response.isError) return undefined
    return response.images.find(item => item.dataBase64.length > 0)
  }
  return {
    async list(signal) {
      // Reopen the SDK transport session after inactivity before listing windows.
      await driver.startSession({}, { signal })
      const { windows } = await driver.listWindows({ onScreenOnly: true }, { signal })
      return windows.flatMap((item) => {
        if (item.pid === undefined || item.pid === process.pid || !item.isOnScreen) return []
        const edge = /^(msedge(?:\.exe)?|microsoft edge)$/iu.test(item.appName)
        const edgeTitle = item.title.replace(/(?:^| - )Microsoft Edge$/iu, '')
        return [{
          hwnd: item.windowId, pid: item.pid,
          label: edge ? ['Microsoft Edge', edgeTitle].filter(Boolean).join(' · ') : item.title || item.appName,
          edge,
        }]
      })
    },
    isForeground,
    async frame(window, signal) {
      return await readImage(window, signal) !== undefined
    },
    async keyFrame(window, signal) {
      const image = await readImage(window, signal)
      if (!image) return undefined
      const { mimeType: mediaType, dataBase64: data } = image
      if (mediaType !== 'image/png' && mediaType !== 'image/jpeg' && mediaType !== 'image/webp') return undefined
      if (data.length > MAX_PREVIEW_BASE64_LENGTH
        || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(data)) return undefined
      return { mediaType, data }
    },
    async readText(window, signal) {
      let response: string
      try {
        signal.throwIfAborted()
        if (!isForeground(window)) return { status: 'unavailable', reason: 'foreground-lost' }
        response = await readEditor(window, signal)
        signal.throwIfAborted()
      } catch (_error: unknown) {
        return { status: 'unavailable', reason: signal.aborted ? 'cancelled' : 'reader-unavailable' }
      }
      if (!isForeground(window)) return { status: 'unavailable', reason: 'foreground-lost' }
      let state: unknown
      try {
        state = JSON.parse(response)
      } catch (_error: unknown) {
        return { status: 'unavailable', reason: 'source-unverified' }
      }
      if (state === null || typeof state !== 'object' || !('hwnd' in state) || !('pid' in state) || !('text' in state)
        || typeof state.hwnd !== 'number' || !Number.isSafeInteger(state.hwnd) || typeof state.pid !== 'number'
        || !Number.isSafeInteger(state.pid) || Object.keys(state).length !== 3) {
        return { status: 'unavailable', reason: 'source-unverified' }
      }
      const target = { hwnd: BigInt(state.hwnd), pid: state.pid }
      if (target.hwnd !== window.hwnd || target.pid !== window.pid) return { status: 'unavailable', reason: 'target-mismatch' }
      const text = typeof state.text === 'string' && state.text.length <= MAX_WINDOW_TEXT_LENGTH ? state.text.trim() : ''
      if (!text) return { status: 'unavailable', reason: 'text-unavailable' }
      return { status: 'captured', target, capturedAt: Date.now(), text }
    },
    close,
  }
}

/**
 * Open the existing CUA backend and Windows foreground identity reader.
 * @returns The Desktop-owned capture provider.
 */
export async function openExternalWindowProvider(): Promise<ExternalWindowProvider> {
  if (process.platform !== 'win32') throw new Error('External observation requires Windows')
  const [{ CuaDriver }, { default: ffi }] = await Promise.all([import('@trycua/cua-driver'), import('koffi')])
  const user32 = ffi.load('user32.dll')
  const foreground = user32.func('uintptr_t __stdcall GetForegroundWindow()')
  const owner = user32.func('uint32_t __stdcall GetWindowThreadProcessId(uintptr_t hwnd, _Out_ uint32_t *pid)')
  const driver = CuaDriver.create(undefined) as CuaDriver
  return createExternalWindowProvider(driver, {
    isForeground(window) {
      const handle: unknown = foreground()
      if (typeof handle !== 'bigint' && (typeof handle !== 'number' || !Number.isSafeInteger(handle))) return false
      const hwnd = BigInt(handle)
      if (hwnd === 0n || hwnd !== window.hwnd) return false
      const pid = [0]
      return owner(hwnd, pid) !== 0 && pid[0] === window.pid
    },
    readEditor: readExternalWindowEditor,
  }, async () => {
    try { await driver.shutdown() }
    finally {
      driver.uniffiDestroy()
      user32.unload()
    }
  })
}
