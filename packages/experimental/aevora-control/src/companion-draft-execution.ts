/** Owned work and cleanup observations for one synthetic draft. */
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { SessionId } from '@deepseek-ai/dsh-session'
import { z } from 'zod'

/** Identity used to reconcile a dispatched synthetic draft. */
export type DraftOperationId = Branded<'AevoraDraftOperationId'>

const cleanup = z.enum(['pending', 'cleared', 'unconfirmed'])
const result = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('unknown') }),
  z.object({ kind: z.literal('undispatched') }),
  z.object({ kind: z.literal('observed'), stopReason: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/u) }),
])
const resource = z.object({ cleanup, result })

/** Durable local preparation and the owned resources that could have been dispatched. */
export const syntheticExecutionSchema = z.object({
  operationId: z.uuid().transform(id => brandString<DraftOperationId>(id)),
  preparedAt: z.int().nonnegative(),
  work: resource.optional(),
  delegation: resource.extend({ childId: z.string().min(1).transform(SessionId) }).optional(),
})

/** Durable stop decision. Its generation is the grant revision committed with the pause. */
export const syntheticStopSchema = z.object({
  generation: z.int().positive(),
  pausedAt: z.int().nonnegative(),
  scheduleCleanup: cleanup,
})

/** Terminal observation and cleanup are independent. */
export type DraftResourceReceipt = z.infer<typeof resource>
/** Stored execution of one scheduled synthetic draft. */
export type DraftExecution = z.infer<typeof syntheticExecutionSchema>

/** An exact activation with caller-owned results and teardown. */
export interface SyntheticDraftHandle {
  /** Settles with the terminal reason once the executor has a result. */
  readonly result: Promise<{ readonly stopReason: string }>
  /** Cancel and release this activation. On success, its result has settled. */
  dispose(): Promise<void>
}

type StartResource = (signal: AbortSignal) => SyntheticDraftHandle | Promise<SyntheticDraftHandle>
type Clearance = Exclude<DraftResourceReceipt['cleanup'], 'pending'>

/** A local draft description. Only the provided start callbacks can launch work. */
export interface SyntheticDraftPlan {
  readonly text: string
  readonly work?: StartResource
  readonly delegation?: {
    readonly childId: SessionId
    /** Takes ownership of startup until it returns the exact child activation. */
    readonly start: (signal: AbortSignal) =>
      (SyntheticDraftHandle & { readonly childId: SessionId }) | Promise<SyntheticDraftHandle & { readonly childId: SessionId }>
  }
}

/** One resource retained until its exact teardown is confirmed. */
export interface LiveDraftResource {
  /** Current result, including observations made while cancellation was pending. */
  result(): DraftResourceReceipt['result']
  /** Cancel and report whether this handle was released. Concurrent calls join the same teardown. */
  clear(): Promise<Clearance>
}

/**
 * Own a resource from the first startup call through settlement and teardown.
 * @param start - Start callback for this occurrence only.
 * @param signal - Aborted when the activity is stopped or disposed.
 * @param canStart - Recheck the exact activity before starting this resource.
 * @param save - Persist a verified terminal result.
 * @param warn - Report startup, result or teardown failure for this resource.
 * @returns Exact ownership handle. Failed startup and failed teardown leave cleanup unconfirmed.
 */
export function startDraftResource(
  start: StartResource,
  signal: AbortSignal,
  canStart: () => boolean,
  save: (result: DraftResourceReceipt['result']) => Promise<void>,
  warn: (phase: 'startup' | 'result' | 'receipt' | 'cleanup', error: unknown) => void,
): LiveDraftResource {
  let outcome: DraftResourceReceipt['result'] = { kind: 'unknown' }
  let clearing: Promise<Clearance> | undefined
  const handle = new Promise<SyntheticDraftHandle | undefined>((resolve) => {
    if (signal.aborted || !canStart()) {
      outcome = { kind: 'undispatched' }
      resolve(undefined)
    } else {
      resolve(start(signal))
    }
  })
  const observed = handle.then(async (resource) => {
    if (resource !== undefined) {
      try {
        const settled = await resource.result
        outcome = result.parse({ kind: 'observed', stopReason: settled.stopReason })
      } catch (error: unknown) {
        warn('result', error)
        return
      }
    }
    try {
      await save(outcome)
    } catch (error: unknown) {
      warn('receipt', error)
    }
  }, (error: unknown) => { warn('startup', error) })

  async function clear(): Promise<Clearance> {
    const resource = await handle.catch(() => null)
    if (resource === null) return 'unconfirmed'
    if (resource !== undefined) {
      try {
        await resource.dispose()
      } catch (error: unknown) {
        warn('cleanup', error)
        return 'unconfirmed'
      }
    }
    await observed
    return 'cleared'
  }

  return {
    result: () => outcome,
    clear: () => {
      clearing ??= clear().then((status) => {
        if (status === 'unconfirmed') clearing = undefined
        return status
      })
      return clearing
    },
  }
}
