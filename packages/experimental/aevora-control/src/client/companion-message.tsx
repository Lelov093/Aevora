/** Render local companion text as its own Chat row. */
import type { Context } from '@deepseek-ai/cordis'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ConversationNodeDefinitionInput } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { z } from 'zod'
import { COMPANION_MESSAGE_RECORD, companionMessageSchema, discoveryQuote, type CompanionMessage } from '../companion-message.ts'
import { Button } from './QqControls.tsx'
import type { AevoraControlKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    /** Committed text from a local companion send. */
    'aevora-companion-message': CompanionMessage
  }
}

const companionMessageEvent = z.object({
  type: z.literal(COMPANION_MESSAGE_RECORD),
  ignorable: z.literal(true),
  data: companionMessageSchema,
})

const companionMessageNode: ConversationNodeDefinitionInput<CompanionMessage> = {
  kind: 'aevora-companion-message',
  target: 'chat',
  match: {
    [COMPANION_MESSAGE_RECORD]: (event) => {
      const parsed = companionMessageEvent.safeParse(event)
      return parsed.success ? { id: parsed.data.data.id, role: 'start' } : null
    },
  },
  start: (_context, match) => companionMessageSchema.parse(match.event.data),
  update: context => context.state,
  buildViewNode: (context): ChatNode<'aevora-companion-message'> | null => {
    if (context.start === undefined || context.state === undefined) return null
    return {
      id: context.id, key: context.key, kind: 'aevora-companion-message', target: 'chat',
      anchorSeq: context.start.event.seq, location: { kind: 'session' }, visibility: 'visible', data: context.state,
    }
  },
}

/**
 * @param ctx - Client scope for the conversation timeline and keyed Chat renderer.
 * @param focus - One pending desktop navigation to a saved discovery.
 * @param t - Labels for actions on a reading discovery.
 */
export function installCompanionMessageRow(ctx: Context, focus: SnapshotStore<CompanionMessage | undefined>,
  t: (key: AevoraControlKey) => string): void {
  function CompanionMessageRow({ node }: { readonly node: ChatNode<'aevora-companion-message'> }) {
    const message = node.data
    const article = useRef<HTMLElement>(null)
    const target = useSyncExternalStore(focus.subscribe, focus.getSnapshot)
    useEffect(() => {
      if (target?.id !== message.id || target.sessionId !== message.sessionId || !article.current) return
      article.current.scrollIntoView({ block: 'nearest' })
      article.current.focus({ preventScroll: true })
      if (focus.getSnapshot() === target) focus.set(undefined)
    }, [message.id, message.sessionId, target])

    function quote(): void {
      const binding = ctx.get('sessions')?.binding(message.sessionId)
      const input = binding && ctx.get('conversation')?.input.for(binding.ctx)
      if (input?.insertQuote(discoveryQuote(message))) input.focus()
    }
    return <article ref={article} tabIndex={-1} aria-label={message.speaker}>
      <header>{message.speaker}</header>
      <p>{message.text}</p>
      {message.reading && <Button onClick={quote}>{t('readingShareQuote')}</Button>}
    </article>
  }

  ctx.slots.inject('conversation.chat.node', function* () {
    yield ctx.uiConversation.events.register(companionMessageNode)
    yield ctx.slots.register({ name: 'conversation.chat.node', key: 'aevora-companion-message' }, CompanionMessageRow)
  })
}
