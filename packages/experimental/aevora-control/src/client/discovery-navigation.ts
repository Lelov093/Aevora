/** Shared navigation for a saved discovery selected from the pet or the companion inbox. */
import type { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { CompanionMessage } from '../companion-message.ts'
import { companionMessageEvent } from './companion-message.tsx'
import type { DiscoveryAddress, InboxDiscovery, ReadingInboxSnapshot } from '../reading-activity-types.ts'

/** A single navigation, cancelled by the next panel or Session selection. */
export interface DiscoveryTarget {
  id: string
  sessionId: SessionId
  seq?: number
  opened?: () => Promise<boolean>
}

/** Only the foreground row can acknowledge a share. List actions cannot mark it opened. */
export interface ReadingInboxApi {
  follow(signal: AbortSignal): AsyncIterable<ReadingInboxSnapshot | null>
  open(item: InboxDiscovery, signal: AbortSignal): Promise<boolean>
  later(item: InboxDiscovery): Promise<boolean>
}

function addressOf({ partnerId, sessionId, messageId }: DiscoveryAddress): DiscoveryAddress {
  return { partnerId, sessionId, messageId }
}

/** @param ctx - Reading Remote and native navigation services. @param focus - Target shared with the Chat row.
 * @returns Operations scoped to this reading service.
 */
export function discoveryNavigation(ctx: Context, focus = createSnapshotStore<DiscoveryTarget | undefined>(undefined)) {
  let request: AbortController | undefined
  const clear = () => {
    request?.abort()
    request = undefined
    focus.set(undefined)
  }
  ctx.effect(() => clear, 'aevora-control: pending discovery navigation')

  async function reveal(target: { sessionId: string; messageId: string }, fromInbox?: { partnerId: string; seq: number; signal: AbortSignal }): Promise<boolean> {
    clear()
    request = new AbortController()
    const signals = [request.signal, ctx.layout.beginNavigation()]
    if (fromInbox) signals.push(fromInbox.signal)
    const signal = AbortSignal.any(signals)
    const remote = ctx.remote.aevoraReadingActivities
    const { messageId, sessionId: id } = target
    const result = await remote.locateDiscovery({ messageId, sessionId: id })
    if (!result.ok || signal.aborted) return false
    if (result.value === null) {
      if (!fromInbox) focus.set({ id: messageId, sessionId: SessionId(id) })
      return false
    }
    const { partnerId, seq } = result.value
    if (fromInbox && (seq !== fromInbox.seq || partnerId !== fromInbox.partnerId)) return false
    const address = { partnerId, sessionId: id, messageId }
    const sessionId = SessionId(address.sessionId)
    return ctx.sessions.using(sessionId, { source: 'controllerOperation', signal }, async reference => {
      const binding = await reference.ready
      if (signal.aborted || binding.session.getSnapshot().openState !== 'open') return false
      await binding.session.loadThrough(SessionSeq(seq))
      if (signal.aborted || binding.session.getSnapshot().removed) return false
      const row = binding.eventSource.getSnapshot().entries.find(entry => entry.event.seq === seq)?.event
      const message = companionMessageEvent.safeParse(row).data?.data
      if (!message || message.id !== address.messageId || message.sessionId !== sessionId) return false
      if (fromInbox) ctx.uiWorkspace.openSession(sessionId)
      const destination: DiscoveryTarget = {
        id: message.id, sessionId, seq,
        opened: async () => {
          const saved = await remote.updateDiscovery(address, seq, 'opened')
          return saved.ok && saved.value
        },
      }
      focus.set(destination)
      ctx.layout.beginNavigation().addEventListener('abort', () => {
        if (focus.getSnapshot() === destination) focus.set(undefined)
      }, { once: true })
      return true
    })
  }

  function pet(message: CompanionMessage | undefined): void {
    if (!message) { clear(); return }
    void reveal({ sessionId: message.sessionId, messageId: message.id })
      .catch((error: unknown) => ctx.logger.warn('Could not reveal the saved discovery', error))
  }

  const api: ReadingInboxApi = {
    follow: signal => ctx.remote.aevoraReadingActivities.followInbox(signal),
    open: (item, signal) => reveal(item, { partnerId: item.partnerId, seq: item.seq, signal }),
    later: async item => {
      const result = await ctx.remote.aevoraReadingActivities.updateDiscovery(addressOf(item), item.seq,
        item.later ? 'remove-later' : 'later')
      return result.ok && result.value
    },
  }
  return { focus, api, pet }
}
