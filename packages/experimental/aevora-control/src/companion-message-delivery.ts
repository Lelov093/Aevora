/** Local Desktop transport for a companion message already saved in its chat. */
import type { CompanionMessage } from './companion-message.ts'

/**
 * Offer a durable message to the Desktop process once.
 * @param message - Message from the selected companion's chat.
 * @returns Whether IPC accepted the message, was unavailable, or reported an uncertain result.
 */
export function offerToDesktop(message: CompanionMessage): Promise<'queued' | 'unknown' | 'unavailable'> {
  const send = process.send?.bind(process)
  if (send === undefined || !process.connected) return Promise.resolve('unavailable')
  const { id, sessionId, speaker, text } = message
  return new Promise(resolve => {
    try {
      send({ type: 'aevora-companion-message', message: { id, sessionId, speaker, text } }, error => resolve(error === null ? 'queued' : 'unknown'))
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ERR_IPC_CHANNEL_CLOSED')) throw error
      resolve('unavailable')
    }
  })
}
