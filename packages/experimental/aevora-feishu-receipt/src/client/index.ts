/** Feishu receipt contribution for the conversation turn footer. @module */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { en, zh } from './locales.ts'
import { FeishuReceipt } from './Receipt.tsx'

/** Client services for the receipt contribution. */
export const inject = ['slots', 'locale']

/**
 * Register the receipt in the existing conversation turn footer.
 * @param ctx - context of the Client plugin.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('feishuReceipt', { en, zh }), 'Feishu receipt locale')
  ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
    name: 'conversation.chat.turnTail', id: 'aevora-feishu-receipt', locale: 'feishuReceipt',
  }, FeishuReceipt))
}
