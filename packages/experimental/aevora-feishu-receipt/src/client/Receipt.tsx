/** Read-only Feishu receipt in the initiating conversation turn. @module */

import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-experimental-aevora-feishu/receipt'
import type { ReceiptKey } from './locales.ts'
import css from './receipt.module.css'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap { feishuReceipt: ReceiptKey }
}

type ReceiptProps = Pick<PropsRuntime<'conversation.chat.turnTail'>, 'turn' | 'useProjection'> & PropsLocale<'feishuReceipt'>

/**
 * Render the published receipt only in the turn that initiated the operation.
 * @param props - original turn and the Session's projection reader.
 * @returns a receipt or null before any dispatch checkpoint.
 */
export function FeishuReceipt({ turn, useProjection, t }: ReceiptProps) {
  const receipt = useProjection('aevora-feishu/outbound')
  if (receipt == null || turn.turn !== receipt.turn) return null
  const { outcome } = receipt
  return <details className={css.receipt}>
    <summary>{t(outcome.status)}</summary>
    <dl className={css.facts}>
      <dt>{t('recipient')}</dt><dd>{receipt.recipient}</dd>
      <dt>{t('testCode')}</dt><dd>{receipt.testCode}</dd>
      <dt>{t('operation')}</dt><dd>{receipt.operationId}</dd>
      {outcome.status === 'created' && <>
        <dt>{t('message')}</dt><dd>{outcome.messageId}</dd>
        <dt>{t('createdAt')}</dt><dd>{new Date(outcome.createdAt).toISOString()}</dd>
      </>}
      {outcome.status === 'rejected' && <><dt>{t('reason')}</dt><dd>{outcome.code}</dd></>}
      <dt>{t('observedAt')}</dt><dd>{new Date(outcome.observedAt).toISOString()}</dd>
    </dl>
    {outcome.status === 'unknown' && <p>{t('verify')}</p>}
  </details>
}
