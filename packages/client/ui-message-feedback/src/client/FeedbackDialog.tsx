/** Edit the explanation attached to a saved reply rating. */

import { Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import { feedbackErrorKey } from './locales.ts'
import type { FeedbackDialogProps } from './slots.ts'
import css from './FeedbackDialog.module.css'

/** @param props - Session-owned draft and save actions. @returns The current overlay. */
export function FeedbackDialog({ useDialog, edit, submit, dismiss, t }: FeedbackDialogProps) {
  const { target, text, submitting, failure } = useDialog(state => state)
  if (target?.kind !== 'message') {
    return <Modal open={target !== null} title={t('aevora.feedback.title')}
      description={t('aevora.feedback.pending')} closeLabel={t('close')} onClose={dismiss} />
  }
  return <Modal open title={t('aevora.rating.title')} closeLabel={t('close')} onClose={dismiss}
    className={css.dialog ?? ''} description={t('dialog.hint')}>
    <form className={css.form} onSubmit={event => { event.preventDefault(); void submit() }}>
      <textarea aria-label={t('dialog.detail')} className={css.detail} data-modal-autofocus
        value={text} rows={3} disabled={submitting} onChange={event => edit({ text: event.currentTarget.value })} />
      {failure && <div role="status" className={css.failure}>{t(feedbackErrorKey(failure))}</div>}
      <button type="submit" className={css.submit} disabled={submitting}>{t('dialog.save')}</button>
    </form>
  </Modal>
}
