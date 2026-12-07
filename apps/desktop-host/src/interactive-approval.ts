/** Carry local approval requests over the Desktop Host's private parent-process IPC. */

import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { ApprovalOutcome, InteractiveApprovalResponder } from '@deepseek-ai/dsh-user-approval'

/**
 * Connect the approval service to its owning Electron shell for the Host lifetime.
 * @param ctx - running Desktop Profile context.
 */
export function installDesktopInteractiveApproval(ctx: Context): void {
  ctx.inject(['approval'], (scope) => {
    if (!process.connected || process.send === undefined) return
    scope.effect(() => {
      const lifetime = new AbortController()
      const release = scope.approval.registerInteractiveResponder((preview, signal) => {
        return answerOnDesktop(preview, AbortSignal.any([lifetime.signal, signal]))
      })
      process.once('disconnect', release)
      return () => {
        process.off('disconnect', release)
        release()
        lifetime.abort()
      }
    }, 'Desktop interactive approval')
  })
}

const answerOnDesktop: InteractiveApprovalResponder = async (preview, cancellation) => {
  const send = process.send?.bind(process)
  if (!process.connected || send === undefined) return 'unavailable'
  if (cancellation.aborted) return 'cancelled'
  const id = randomUUID()
  const result = Promise.withResolvers<ApprovalOutcome>()
  const cancel = () => {
    result.resolve('cancelled')
    if (process.connected) send({ type: 'interactive-approval-cancel', id }, () => { /* The parent also enforces its deadline. */ })
  }
  const receive = (message: unknown) => {
    if (message === null || typeof message !== 'object' || !('type' in message)
      || message.type !== 'interactive-approval-result' || !('id' in message) || message.id !== id || !('outcome' in message)) return
    const { outcome } = message
    if (outcome === 'allowed-once' || outcome === 'rejected' || outcome === 'cancelled' || outcome === 'unavailable') result.resolve(outcome)
  }
  const disconnect = () => { result.resolve('unavailable') }
  process.on('message', receive)
  process.once('disconnect', disconnect)
  cancellation.addEventListener('abort', cancel, { once: true })
  try {
    send({ type: 'interactive-approval', id, ...preview }, (error) => { if (error !== null) result.resolve('unavailable') })
    return await result.promise
  } finally {
    process.off('message', receive)
    process.off('disconnect', disconnect)
    cancellation.removeEventListener('abort', cancel)
  }
}
