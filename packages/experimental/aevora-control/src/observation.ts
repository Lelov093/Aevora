/** Loader entry for the Aevora Profile's window observation lifetime. */
import { Service, type Context } from '@deepseek-ai/cordis'
import type {} from './index.ts'
import { ObservationAccess } from './observation-access.ts'
import { WindowObservationActivities } from './window-observation.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Live authorization owner while the Profile's observation entry is enabled. */
    aevoraObservation: AevoraObservationService
  }
}

/** Owns window sampling and observation grants for one Loader activation. */
export class AevoraObservationService extends Service {
  static inject = ['aevoraControl', 'sessions']

  private readonly lifetime = new AbortController()

  /** Ends on disable, dependency loss or Profile shutdown. */
  readonly signal: AbortSignal = this.lifetime.signal

  /** Profile-local grants shared by the authorized observation paths. */
  readonly access: ObservationAccess = new ObservationAccess()

  /** Trusted Host entry for observing a window in its approved Session. */
  readonly windowObservations: WindowObservationActivities

  /** @param ctx - Loader scope with the control tab and live Session store. */
  constructor(ctx: Context) {
    super(ctx, 'aevoraObservation')
    this.windowObservations = new WindowObservationActivities(
      this.access,
      session => !this.signal.aborted && ctx.sessions.get(session.id) === session,
      () => { ctx.logger.warn('Aevora window observation stopped after a read or Session write failed.') },
      () => { ctx.logger.warn('Aevora could not play an observation announcement.') },
    )
    ctx.on('session/disposed', (session) => { this.windowObservations.stopSession(session) })
    ctx.effect(() => async () => {
      this.lifetime.abort()
      await Promise.all([this.windowObservations.dispose(), this.access.dispose()])
    }, 'aevora-observation: revoke and drain')
  }
}

export default AevoraObservationService
