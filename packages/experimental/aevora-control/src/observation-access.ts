/** Host lifetime and media permissions for observation of an existing local application. */

/** Stable identities assigned by the trusted Desktop and Session owners during selection. */
export interface ObservationTarget {
  /** Exact live Session instance, invalidated by its owner on unload. */
  readonly session: object
  /** Exact external window instance, including its lifetime. */
  readonly window: object
  /** Browser tab instance when browser media is separately authorized. */
  readonly tab?: object
  /** Combined owner lifetime, aborted on focus loss, source change, or Session release. */
  readonly signal: AbortSignal
}

/** Permission purpose and the exact object approved by the respective owner. */
export type ObservationUse =
  | { readonly kind: 'window'; readonly source: object }
  | { readonly kind: 'microphone'; readonly source: object }
  | { readonly kind: 'tab-audio'; readonly source: object }
  | { readonly kind: 'key-frame'; readonly source: object }

/** Host-only controls for one authorized selection. */
export interface ObservationSelection {
  /** Profile-local revision assigned when this selection replaces the previous grant. */
  readonly revision: number
  /** Ends with the target, deadline, grant replacement, or explicit stop. */
  readonly signal: AbortSignal
  /**
   * Admit a separate positive decision for the exact media source or key frame.
   * @param use - Descriptor built by the trusted consent owner. An exact frame version retains its identity across selections.
   * @returns Whether the decision still belongs to this live selection.
   */
  allow(use: Exclude<ObservationUse, { kind: 'window' }>): boolean
  /**
   * Acquire and synchronously commit data under the active target and media consent.
   * @param actual - Independently resolved identities of the source the provider will use.
   * @param use - Exact media source or key frame that the provider will access.
   * @param acquire - Provider operation which receives the combined cancellation lifetime.
   * @param commit - Synchronous submission with no additional await after the final permission check.
   * @returns Whether a current result was committed.
   */
  acquire<T>(
    actual: Pick<ObservationTarget, 'session' | 'window' | 'tab'>,
    use: ObservationUse,
    acquire: (signal: AbortSignal) => Promise<T>,
    commit: (value: T) => undefined,
  ): Promise<boolean>
  /**
   * Revoke a media permission and cancel associated provider work.
   * @param kind - Media requiring separate authorization.
   */
  revoke(kind: Exclude<ObservationUse['kind'], 'window'>): void
  /** Invalidate this selection and abort its operations. */
  stop(): void
}

/** A Profile owns at most one live external observation selection. */
export class ObservationAccess {
  private selection?: AbortController
  private revision = 0
  private readonly pending = new Set<Promise<boolean>>()
  private readonly usedFrames = new WeakSet<object>()
  private disposed = false

  /**
   * Accept a target selected and confirmed by the local Desktop user.
   * @param target - Host-owned identities and abort lifetime for the selection.
   * @param expiresAt - Absolute deadline in milliseconds.
   * @returns A Host-only capability for this selection.
   */
  open(target: ObservationTarget, expiresAt: number): ObservationSelection {
    if (this.disposed) throw new Error('Observation access is closed')
    const remaining = expiresAt - Date.now()
    if (!Number.isInteger(remaining) || remaining <= 0 || remaining > 2_147_483_647 || target.signal.aborted) {
      throw new Error('Observation selection is no longer current')
    }
    const { session, window, tab } = target
    const previous = this.selection
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, target.signal, AbortSignal.timeout(remaining)])
    const revision = ++this.revision
    this.selection = controller
    previous?.abort()
    const allowed = new Map<ObservationUse['kind'], { source: object; controller: AbortController }>([
      ['window', { source: window, controller: new AbortController() }],
    ])
    const usedFrames = this.usedFrames
    const acquiring = new Set<ObservationUse['kind']>()
    const current = () => this.selection === controller && !signal.aborted && Date.now() < expiresAt
    const matches = (actual: Pick<ObservationTarget, 'session' | 'window' | 'tab'>) =>
      actual.session === session && actual.window === window && actual.tab === tab
    const stop = () => {
      if (this.selection === controller) delete this.selection
      allowed.clear()
      controller.abort()
    }
    signal.addEventListener('abort', stop, { once: true })

    return {
      revision,
      signal,
      stop,
      revoke(kind) {
        const grant = allowed.get(kind)
        allowed.delete(kind)
        grant?.controller.abort()
      },
      allow(use) {
        if (!current() || (use.kind === 'tab-audio' && use.source !== tab)) return false
        if (use.kind === 'key-frame' && usedFrames.has(use.source)) return false
        const previous = allowed.get(use.kind)
        allowed.set(use.kind, { source: use.source, controller: new AbortController() })
        previous?.controller.abort()
        return true
      },
      acquire: <T>(actual: Pick<ObservationTarget, 'session' | 'window' | 'tab'>, use: ObservationUse,
        acquire: (signal: AbortSignal) => Promise<T>, commit: (value: T) => undefined) => {
        const { kind, source } = use
        const grant = allowed.get(kind)
        if (acquiring.has(kind) || grant?.source !== source || !current() || !matches(actual)
          || (kind === 'key-frame' && usedFrames.has(source))) return Promise.resolve(false)
        const dispatchSignal = AbortSignal.any([signal, grant.controller.signal])
        const approved = () => current() && !dispatchSignal.aborted && matches(actual) && allowed.get(kind) === grant
        acquiring.add(kind)
        const operation = Promise.resolve().then(async () => {
          if (!approved()) return false
          if (kind === 'key-frame') usedFrames.add(source)
          let value: T
          try {
            value = await acquire(dispatchSignal)
          } catch (error) {
            if (!approved()) return false
            throw error
          }
          if (!approved()) return false
          commit(value)
          return true
        }).finally(() => {
          acquiring.delete(kind)
          this.pending.delete(operation)
        })
        this.pending.add(operation)
        return operation
      },
    }
  }

  /** Cancel the current selection and wait for pending providers to settle. */
  async dispose(): Promise<void> {
    this.disposed = true
    this.selection?.abort()
    await Promise.allSettled(this.pending)
  }
}
