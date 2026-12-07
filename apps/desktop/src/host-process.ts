/** Electron Node-mode child lifecycle for the shared Web application. */

import { spawn, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'
import type { PlatformSession } from '@deepseek-ai/dsh-deepseek-account'
import { desktopNodeEnvironment } from './node-environment.ts'
import type { ExternalWindowImage, TextCompanionAnswer, TextCompanionHost, TextCompanionRequest } from './external-observation-protocol.ts'
import type { DesktopCompanionMessage } from './ipc.ts'

interface ReadyEvent {
  readonly type: 'ready'
  readonly url: string
  readonly injections?: readonly unknown[] | undefined
}

interface FatalEvent {
  readonly type: 'fatal'
  readonly message: string
  /** The Host's complete inspected error: stack, enumerable properties, cause chain. */
  readonly diagnostic?: string
}

interface PlatformSessionEvent {
  readonly type: 'platform-session'
  readonly session: PlatformSession | null
}

type InteractiveApprovalRequest = { readonly type: 'interactive-approval'; readonly id: string; readonly detail: string; readonly expiresAt: number }
type InteractiveApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'

type DesktopHostEvent = ReadyEvent | FatalEvent | PlatformSessionEvent | { readonly type: 'shutdown-complete' } | {
  readonly type: 'aevora-companion-message'
  readonly message: DesktopCompanionMessage
} | {
  readonly type: 'aevora-observation-availability'
  readonly available: boolean
} | {
  readonly type: 'file-drag-resource'
  readonly requestId: number
  readonly resource: { readonly path: string; readonly sha256: string; readonly size: number } | null
  readonly error?: string
} | {
  readonly type: 'update-tasks'
  readonly requestId: number
  readonly active: boolean
  readonly error?: string
} | {
  readonly type: 'quit-inspection'
  readonly requestId: number
  readonly activeTasks: boolean
  readonly scheduledTasks: boolean
  readonly error?: string
} | {
  readonly type: 'aevora-key-frame-result'
  readonly requestId: number
  readonly status: 'ready' | 'unavailable' | 'retained' | 'unknown' | 'accepted'
  readonly title?: string
  readonly modelLabel?: string
  readonly error?: never
} | ({ readonly type: 'aevora-text-companion-result'; readonly requestId: number; readonly error?: never } & TextCompanionAnswer)
  | InteractiveApprovalRequest | { readonly type: 'interactive-approval-cancel'; readonly id: string }

type KeyFrameHostRequest =
  | { readonly type: 'aevora-key-frame-prepare'; readonly frameId: string; readonly sessionId: string; readonly capturedAt: number }
  | ({ readonly type: 'aevora-key-frame-retain'; readonly frameId: string } & ExternalWindowImage)
  | { readonly type: 'aevora-key-frame-prepare-model'; readonly frameId: string; readonly sessionId: string; readonly question: string }
  | { readonly type: 'aevora-key-frame-send'; readonly frameId: string }

/** Correlated answer to one shell control request. */
type DesktopHostControlResponse = Extract<DesktopHostEvent, { readonly requestId: number }>

/** What quitting now would affect, as reported by the Host. */
export interface DesktopQuitInspection {
  readonly activeTasks: boolean
  readonly scheduledTasks: boolean
}

/** Quit inspection deadline; a slower Host counts as unknown work and the shell asks before quitting. */
export const QUIT_INSPECTION_DEADLINE_MS = 2_000

const MAX_HOST_DIAGNOSTIC_CHARS = 64 * 1024

function isDesktopHostEvent(message: unknown): message is DesktopHostEvent {
  if (typeof message !== 'object' || message === null || !('type' in message)) return false
  const candidate = message as Record<string, unknown>
  switch (candidate.type) {
    case 'shutdown-complete':
      return true
    case 'ready':
      return typeof candidate.url === 'string'
    case 'aevora-observation-availability':
      return typeof candidate.available === 'boolean'
    case 'aevora-companion-message': {
      const message = candidate.message
      return typeof message === 'object' && message !== null
        && 'id' in message && typeof message.id === 'string' && /^[0-9a-f-]{36}$/u.test(message.id)
        && ['sessionId', 'speaker', 'text'].every((key) => {
          const field: unknown = Object.getOwnPropertyDescriptor(message, key)?.value
          return typeof field === 'string' && field.length > 0 && field.length <= 256
        })
    }
    case 'platform-session': {
      const session = candidate.session
      if (session === null) return true
      if (typeof session !== 'object' || !('origin' in session) || !('token' in session)
        || typeof session.origin !== 'string' || typeof session.token !== 'string' || session.token.length === 0) return false
      if (!('userId' in session) || (session.userId !== null
        && (typeof session.userId !== 'string' || session.userId.length === 0))) return false
      if ('embeddedPageDist' in session && typeof session.embeddedPageDist !== 'string') return false
      if ('requestHeaders' in session && (typeof session.requestHeaders !== 'object' || session.requestHeaders === null
        || Array.isArray(session.requestHeaders)
        || Object.entries(session.requestHeaders).some(([name, value]) => typeof value !== 'string'
          || name !== name.toLowerCase() || /[\r\n]/.test(value)
          || ['authorization', 'x-dsh-auth-token', 'host', 'content-length', 'transfer-encoding', 'connection', 'content-type'].includes(name)))) return false
      try {
        const url = new URL(session.origin)
        return url.origin === session.origin && !url.username && !url.password
          && (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
      } catch { return false }
    }
    case 'fatal':
      return typeof candidate.message === 'string' && (candidate.diagnostic === undefined || typeof candidate.diagnostic === 'string')
    case 'interactive-approval':
      return typeof candidate.id === 'string' && /^[0-9a-f-]{36}$/.test(candidate.id)
        && typeof candidate.detail === 'string' && candidate.detail.length > 0 && candidate.detail.length <= 2048
        && typeof candidate.expiresAt === 'number' && Number.isSafeInteger(candidate.expiresAt)
    case 'interactive-approval-cancel':
      return typeof candidate.id === 'string' && /^[0-9a-f-]{36}$/.test(candidate.id)
    case 'update-tasks':
      return Number.isSafeInteger(candidate.requestId) && typeof candidate.active === 'boolean'
        && (candidate.error === undefined || typeof candidate.error === 'string')
    case 'file-drag-resource': {
      const resource = candidate.resource
      return Number.isSafeInteger(candidate.requestId) && (candidate.error === undefined || typeof candidate.error === 'string')
        && (resource === null || (typeof resource === 'object' && 'path' in resource && typeof resource.path === 'string'
          && 'sha256' in resource && typeof resource.sha256 === 'string' && /^[a-f0-9]{64}$/u.test(resource.sha256)
          && 'size' in resource && typeof resource.size === 'number' && Number.isSafeInteger(resource.size) && resource.size >= 0))
    }
    case 'quit-inspection':
      return Number.isSafeInteger(candidate.requestId) && typeof candidate.activeTasks === 'boolean'
        && typeof candidate.scheduledTasks === 'boolean' && (candidate.error === undefined || typeof candidate.error === 'string')
    case 'aevora-key-frame-result':
      return Number.isSafeInteger(candidate.requestId) && candidate.error === undefined
        && (candidate.status === 'ready'
          ? typeof candidate.title === 'string' && candidate.title.length > 0
          && (candidate.modelLabel === undefined || typeof candidate.modelLabel === 'string')
          : candidate.status === 'unavailable' || candidate.status === 'retained'
            || candidate.status === 'unknown' || candidate.status === 'accepted')
    case 'aevora-text-companion-result':
      return Number.isSafeInteger(candidate.requestId) && candidate.error === undefined
        && (candidate.status === 'ready'
          ? typeof candidate.title === 'string' && candidate.title.length > 0
          && (candidate.model === undefined || typeof candidate.model === 'string')
          && (candidate.evidence === undefined || typeof candidate.evidence === 'string' && candidate.evidence.length <= 9000)
          : (candidate.status === 'accepted' || candidate.status === 'unavailable' || candidate.status === 'unknown')
            && (candidate.comparisonReady === undefined || typeof candidate.comparisonReady === 'boolean'))
    default:
      return false
  }
}

async function exitsWithin(exit: Promise<void>, milliseconds: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => { resolve(false) }, milliseconds)
    timer.unref()
  })
  try {
    return await Promise.race([exit.then(() => true), timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/** Browser authentication URL reported by the running Web application. */
export interface DesktopHostReady {
  readonly url: string
  readonly injections?: readonly unknown[] | undefined
}

/** The child has exited, but task teardown did not finish successfully. */
export class DesktopHostUncleanExitError extends Error {}

/**
 * A Host failure reported over IPC before the process exited. `message` is what
 * the Host chose to show; `diagnostic` is its complete inspected error, kept
 * separately so a crash report can print it verbatim instead of a string escaped
 * inside another error's properties.
 */
export class DesktopHostFatalError extends Error {
  readonly #diagnostic: string | undefined

  /**
   * @param message - The Host's failure message.
   * @param diagnostic - The Host's inspected error, when the Host supplied one.
   */
  constructor(message: string, diagnostic: string | undefined) {
    super(message)
    this.#diagnostic = diagnostic
  }

  /** The Host's inspected error; a getter so `util.inspect` of this error does not repeat it as an escaped property. */
  get diagnostic(): string | undefined { return this.#diagnostic }
}

/** One Web backend running under the Electron executable in Node mode. */
export class DesktopHostProcess {
  private child: ChildProcess | undefined
  private readyResolve!: (ready: DesktopHostReady) => void
  private readyReject!: (error: Error) => void
  private readonly readyPromise = new Promise<DesktopHostReady>((resolve, reject) => {
    this.readyResolve = resolve
    this.readyReject = reject
  })
  private exitPromise: Promise<void> | undefined
  private stderr = ''
  private failureReported = false
  private stopping = false
  private shutdownCompleted = false
  private interactiveApproval?: { readonly id: string; readonly controller: AbortController }
  private nextControlId = 1
  private readonly controlRequests = new Map<number, {
    resolve: (response: DesktopHostControlResponse) => void
    reject: (error: Error) => void
  }>()

  /**
   * @param node - Absolute Electron executable in Node mode.
   * @param runtimeDir - Immutable packages carried by the current application.
   * @param projectDir - Desktop plugin profile and child working directory.
   * @param inspectPort - Optional loopback inspector port for workspace development.
   * @param environment - Environment inherited by the Host and its plugin subprocesses.
   * @param onFailure - Receives the first unexpected child failure, including after readiness.
   * @param primaryRuntime - Optional bundled dependency payload; when supplied, missing sibling
   *   `office-skills` resources fail Host startup.
   * @param packageManager - Bundled pnpm entry and Node launcher directory, scoped to package operations.
   * @param onPlatformSession - Private credential updates for embedded Platform views.
   * @param confirmInteractive - Confirms an exact action on the owning primary window.
   * @param onObservationAvailability - Availability of the Profile's observation owner, withdrawn on Host loss.
   * @param onCompanionMessage - A committed companion message for the local window.
   */
  constructor(
    private readonly node: string,
    private readonly runtimeDir: string,
    private readonly projectDir: string,
    private readonly inspectPort?: number,
    private readonly environment: NodeJS.ProcessEnv = process.env,
    private readonly onFailure?: (error: Error) => void,
    private readonly primaryRuntime?: string,
    private readonly packageManager?: { readonly pnpm: string; readonly nodeBin: string },

    private readonly onPlatformSession?: (session: PlatformSession | null) => void,
    private readonly confirmInteractive?: (detail: string, signal: AbortSignal) => Promise<InteractiveApprovalOutcome>,
    private readonly onObservationAvailability?: (available: boolean) => void,
    private readonly onCompanionMessage?: (message: DesktopCompanionMessage) => void,
  ) {}

  /**
   * Start this child once and await its Web application URL.
   * @returns Ready facts supplied by the child after application startup.
   */
  async start(): Promise<DesktopHostReady> {
    if (this.child !== undefined) return this.readyPromise
    const entry = join(this.runtimeDir, 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'index.js')
    const child = spawn(this.node, [
      '--expose-internals',
      ...(this.inspectPort === undefined ? [] : [`--inspect=127.0.0.1:${String(this.inspectPort)}`]),
      entry,
      this.runtimeDir,
      this.projectDir,
      this.primaryRuntime ?? join(this.runtimeDir, '..', 'runtime', 'primary-runtime'),
      ...this.packageManager === undefined ? [] : [this.packageManager.pnpm, this.packageManager.nodeBin],
    ], {
      cwd: this.projectDir,
      env: desktopNodeEnvironment(this.node, undefined, this.environment),
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    })
    this.child = child
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => { this.stderr = (this.stderr + chunk).slice(-MAX_HOST_DIAGNOSTIC_CHARS) })
    child.stdout?.pipe(process.stdout)
    child.on('message', (message: unknown) => {
      if (!isDesktopHostEvent(message)) {
        this.fail(new Error('dsh desktop host sent an invalid IPC event'))
        child.kill('SIGTERM')
        return
      }
      if (message.type === 'ready') this.readyResolve({ url: message.url, injections: message.injections })
      else if (message.type === 'platform-session') this.onPlatformSession?.(message.session)
      else if (message.type === 'aevora-observation-availability') {
        this.onObservationAvailability?.(message.available && !this.stopping && !this.failureReported)
      }
      else if (message.type === 'aevora-companion-message') {
        if (!this.stopping && !this.failureReported) this.onCompanionMessage?.(message.message)
      }
      else if (message.type === 'interactive-approval') void this.answerInteractive(child, message)
      else if (message.type === 'interactive-approval-cancel') {
        if (this.interactiveApproval?.id === message.id) this.interactiveApproval.controller.abort()
      }
      else if (message.type === 'shutdown-complete') {
        if (this.stopping) this.shutdownCompleted = true
        else this.fail(new Error('dsh desktop host acknowledged an unrequested shutdown'))
      }
      else if (message.type === 'fatal') this.fail(new DesktopHostFatalError(message.message, message.diagnostic))
      else {
        const request = this.controlRequests.get(message.requestId)
        if (message.error === undefined) request?.resolve(message)
        else request?.reject(new Error(message.error))
      }
    })
    child.once('error', (error) => { this.fail(error) })
    child.once('disconnect', () => {
      this.interactiveApproval?.controller.abort()
      this.onObservationAvailability?.(false)
    })
    this.exitPromise = new Promise<void>((resolve) => {
      child.once('close', (code) => {
        const suffix = this.stderr.trim() === '' ? '' : `: ${this.stderr.trim()}`
        if (code !== 0 && code !== null) this.fail(new Error(`dsh desktop host exited with ${String(code)}${suffix}`))
        else this.fail(new Error(`dsh desktop host stopped${suffix}`))
        resolve()
      })
    })
    return this.readyPromise
  }

  private async answerInteractive(child: ChildProcess, request: InteractiveApprovalRequest): Promise<void> {
    const deadline = request.expiresAt - Date.now()
    let outcome: InteractiveApprovalOutcome = 'unavailable'
    if (!this.stopping && !this.failureReported && this.interactiveApproval === undefined && this.confirmInteractive !== undefined
      && deadline > 0 && deadline <= 2_147_483_647) {
      const controller = new AbortController()
      this.interactiveApproval = { id: request.id, controller }
      const timeout = setTimeout(() => { controller.abort() }, deadline)
      try {
        outcome = await this.confirmInteractive(request.detail, controller.signal)
        if (controller.signal.aborted || Date.now() >= request.expiresAt) outcome = 'cancelled'
      } catch (_error) {
        outcome = 'unavailable'
      } finally {
        clearTimeout(timeout)
        delete this.interactiveApproval
      }
    }
    if (child.connected) child.send({ type: 'interactive-approval-result', id: request.id, outcome }, () => { /* The Host observes its deadline or disconnect. */ })
  }

  /**
   * Inspect active work or lock request admission for update handoff.
   * @param action - Read-only inspection, admission lock, or recovery unlock.
   * @returns Whether live tasks would be affected. Locking drains admitted API requests before inspecting tasks;
   * an unanswered drain fails at the control-request deadline without authorizing installation.
   */
  async updateTasks(action: 'inspect' | 'lock' | 'unlock'): Promise<boolean> {
    const response = await this.control({ type: 'update-tasks', action }, 10_000, 'desktop update: task inspection timed out', 'desktop update')
    if (response.type !== 'update-tasks') throw new Error('desktop update: Host answered with a different control response')
    return response.active
  }

  /**
   * Ask the Host what quitting now would interrupt.
   * @returns Active tasks and armed scheduled reminders; rejects when the Host is unavailable or misses
   * {@link QUIT_INSPECTION_DEADLINE_MS}, and the shell then asks before quitting.
   */
  async inspectQuit(): Promise<DesktopQuitInspection> {
    const response = await this.control({ type: 'quit-inspection' }, QUIT_INSPECTION_DEADLINE_MS, 'desktop quit: inspection timed out', 'desktop quit')
    if (response.type !== 'quit-inspection') throw new Error('desktop quit: Host answered with a different control response')
    return { activeTasks: response.activeTasks, scheduledTasks: response.scheduledTasks }
  }

  /**
   * @param address - Session-scoped file reference.
   * @param signal - preparation cancellation.
   * @returns privately authorized local resource, or null when nonlocal.
   */
  async resolveDragResource(address: string, signal?: AbortSignal): Promise<
    { readonly path: string; readonly sha256: string; readonly size: number } | null
  > {
    const response = await this.control({ type: 'file-drag-resource', address }, 12_000, 'File drag authorization timed out', 'file drag', signal)
    if (response.type !== 'file-drag-resource') throw new Error('Host returned a different control response')
    return response.resource
  }

  /**
   * Reserve one frame for the live Session before presenting native approval.
   * @param frameId - immutable Desktop preview.
   * @param capturedAt - capture time in epoch milliseconds.
   * @param sessionId - selected ordinary Session.
   * @param signal - preview and confirmation lifetime.
   * @returns Host display title, or null if the destination is unavailable.
   */
  async prepareKeyFrame(frameId: string, capturedAt: number, sessionId: string, signal: AbortSignal): Promise<string | null> {
    const answer = await this.control({ type: 'aevora-key-frame-prepare', frameId, sessionId, capturedAt },
      2_000, 'Session unavailable for a key frame', 'key frame', signal)
    return answer.type === 'aevora-key-frame-result' && answer.status === 'ready' ? answer.title ?? null : null
  }

  /**
   * Submit the prepared frame after the native retain decision.
   * @param frameId - exact frame that was prepared and approved.
   * @param image - bytes held by the shell for that frame.
   * @param signal - preview lifetime.
   * @returns Host retention outcome. A missing acknowledgment rejects with unknown outcome.
   */
  async retainKeyFrame(frameId: string, image: ExternalWindowImage, signal: AbortSignal): Promise<'retained' | 'unavailable' | 'unknown'> {
    const answer = await this.control({ type: 'aevora-key-frame-retain', frameId, ...image },
      10_000, 'Key frame retention could not be confirmed', 'key frame', signal)
    return answer.type === 'aevora-key-frame-result' && answer.status !== 'ready' && answer.status !== 'accepted'
      ? answer.status : 'unknown'
  }

  /**
   * Release a prepared frame or revoke its uncommitted use.
   * @param frameId - opaque Desktop preview id.
   */
  cancelKeyFrame(frameId: string): void {
    const child = this.child
    if (child?.connected) child.send({ type: 'aevora-key-frame-cancel', frameId }, () => {
      // Disconnect and preview expiry revoke the Host reservation independently.
    })
  }

  /**
   * Resolve a retained frame's live Session and selected model before native approval.
   * @param frameId - retained frame operation id.
   * @param sessionId - selected Session.
   * @param question - exact submitted question.
   * @param signal - lifetime of the approval request.
   * @returns canonical Session and model names, or null if the request is unavailable.
   */
  async prepareKeyFrameModel(frameId: string, sessionId: string, question: string, signal: AbortSignal): Promise<{
    readonly title: string
    readonly modelLabel: string
  } | null> {
    const answer = await this.control({ type: 'aevora-key-frame-prepare-model', frameId, sessionId, question },
      2_000, 'The retained frame is unavailable', 'key frame model', signal)
    return answer.type === 'aevora-key-frame-result' && answer.status === 'ready'
      && answer.title !== undefined && answer.modelLabel !== undefined
      ? { title: answer.title, modelLabel: answer.modelLabel } : null
  }

  /**
   * Admit the exact approved frame and question to the ordinary Session inbox.
   * @param frameId - prepared and approved operation.
   * @param signal - approval request lifetime.
   * @returns native inbox acknowledgment, or the reason it could not be established.
   */
  async sendKeyFrame(frameId: string, signal: AbortSignal): Promise<'accepted' | 'unavailable' | 'unknown'> {
    const answer = await this.control({ type: 'aevora-key-frame-send', frameId },
      12_000, 'Key-frame prompt admission could not be confirmed', 'key frame model', signal)
    return answer.type === 'aevora-key-frame-result' && answer.status !== 'ready' && answer.status !== 'retained'
      ? answer.status : 'unknown'
  }

  /**
   * Revoke an in-progress model approval for one retained frame.
   * @param frameId - prepared operation identity.
   */
  cancelKeyFrameModel(frameId: string): void {
    const child = this.child
    if (child?.connected) child.send({ type: 'aevora-key-frame-cancel-model', frameId }, () => {
      // The Host also revokes pending approval on expiry or disconnect.
    })
  }

  /** @returns The text companionship controls bound to this exact child process. */
  textCompanionship(): TextCompanionHost {
    return {
      request: async (request, signal) => {
        const deadline = request.action === 'send-question' ? 12_000 : 4_000
        const response = await this.control({ type: 'aevora-text-companion', ...request }, deadline,
          'Window companionship could not be confirmed', 'window companionship', signal)
        return response.type === 'aevora-text-companion-result' ? response : { status: 'unknown' }
      },
      release: (activityId, action) => { this.releaseTextCompanionship(activityId, action) },
    }
  }

  private releaseTextCompanionship(activityId: string, action: Parameters<TextCompanionHost['release']>[1]): void {
    const child = this.child
    if (child?.connected) child.send({ type: 'aevora-text-companion-release', activityId, action }, () => {
      // The Host also revokes the activity on expiry, unload, or disconnect.
    })
  }

  private async control(
    request: { readonly type: 'update-tasks'; readonly action: 'inspect' | 'lock' | 'unlock' } | { readonly type: 'quit-inspection' }
      | { readonly type: 'file-drag-resource'; readonly address: string } | KeyFrameHostRequest
      | ({ readonly type: 'aevora-text-companion' } & TextCompanionRequest),
    deadlineMs: number, deadlineMessage: string, operation: string, signal?: AbortSignal,
  ): Promise<DesktopHostControlResponse> {
    const child = this.child
    if (child === undefined || !child.connected || this.failureReported || this.stopping) {
      throw new Error(`${operation}: Host is unavailable`)
    }
    signal?.throwIfAborted()
    const requestId = this.nextControlId++
    let timer: ReturnType<typeof setTimeout> | undefined
    const abort = (): void => {
      if (request.type === 'file-drag-resource' && child.connected) child.send({ type: 'file-drag-cancel', requestId }, (_error) => {
        // The request still rejects locally if the Host has disconnected.
      })
      if (request.type === 'aevora-key-frame-prepare-model' || request.type === 'aevora-key-frame-send') {
        this.cancelKeyFrameModel(request.frameId)
      } else if ('frameId' in request) {
        this.cancelKeyFrame(request.frameId)
      }
      if (request.type === 'aevora-text-companion') {
        this.releaseTextCompanionship(request.activityId, request.action === 'sample' ? 'pause'
          : request.action === 'prepare-question' || request.action === 'send-question' ? 'cancel-question' : 'stop')
      }
      const reason: unknown = signal?.reason
      this.controlRequests.get(requestId)?.reject(reason instanceof Error ? reason : new Error(deadlineMessage))
    }
    try {
      return await new Promise<DesktopHostControlResponse>((resolve, reject) => {
        this.controlRequests.set(requestId, { resolve, reject })
        timer = setTimeout(abort, deadlineMs)
        signal?.addEventListener('abort', abort, { once: true })
        child.send({ ...request, requestId }, (error) => { if (error !== null) reject(error) })
      })
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      this.controlRequests.delete(requestId)
    }
  }

  /**
   * Request teardown and await child exit, escalating termination when needed.
   * @param requireGraceful - Reject update handoff after forced termination or unsuccessful child exit.
   * @returns Completion of owned process teardown. DesktopHostUncleanExitError confirms exit but refuses installation;
   * other failures do not confirm exit.
   */
  async stop(requireGraceful = false): Promise<void> {
    const child = this.child
    if (child === undefined) return
    this.stopping = true
    this.interactiveApproval?.controller.abort()
    this.onPlatformSession?.(null)
    this.onObservationAvailability?.(false)
    if (child.connected) child.send({ type: 'shutdown' }, (error) => { if (error !== null) this.fail(error) })
    const exited = this.exitPromise ?? Promise.resolve()
    const graceful = await exitsWithin(exited, 10_000)
    if (!graceful) child.kill('SIGTERM')
    if (!await exitsWithin(exited, 5_000)) {
      child.kill('SIGKILL')
      if (!await exitsWithin(exited, 5_000)) {
        throw new Error('dsh desktop host did not exit after SIGKILL')
      }
    }
    this.child = undefined
    if (requireGraceful && (!graceful || child.exitCode !== 0 || !this.shutdownCompleted)) {
      // This diagnostic reaches expandable UI; arbitrary plugin stderr can contain credentials.
      throw new DesktopHostUncleanExitError(`desktop update: Host did not complete graceful task teardown (exit ${String(child.exitCode)}, signal ${String(child.signalCode)}, shutdown acknowledged ${String(this.shutdownCompleted)}, graceful deadline exceeded ${String(!graceful)})`)
    }
  }

  private fail(error: Error): void {
    this.interactiveApproval?.controller.abort()
    this.onPlatformSession?.(null)
    this.onObservationAvailability?.(false)
    this.readyReject(error)
    for (const request of this.controlRequests.values()) request.reject(error)
    this.controlRequests.clear()
    if (!this.failureReported && !this.stopping) {
      this.failureReported = true
      try { this.onFailure?.(error) } catch (listenerError) {
        console.error('desktop host failure listener failed', listenerError)
      }
    }
  }
}
