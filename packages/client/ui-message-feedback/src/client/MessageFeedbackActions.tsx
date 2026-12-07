/** Store and display a local judgment on one assistant reply. */

import { useEffect, useState } from 'react'
import { IconDislikeOutlineRegular, IconLikeOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MessageFeedbackRating } from '@deepseek-ai/dsh-message-feedback/types'
import { feedbackErrorKey } from './locales.ts'
import type { MessageFeedbackActionProps } from './slots.ts'
import css from './MessageFeedbackActions.module.css'

/** @param props - The source reply, rating actions and copy. @returns The reply controls. */
export function MessageFeedbackActions({ messageId, ensure, current, rate, retract, openDialog, useFeedback, t }: MessageFeedbackActionProps) {
  const item = useFeedback(view => view.items.get(messageId))
  const [working, setWorking] = useState(false)
  const [failure, setFailure] = useState<string>()

  useEffect(() => { void ensure() }, [ensure])

  async function evaluate(rating: MessageFeedbackRating) {
    setWorking(true)
    setFailure(undefined)
    try {
      const loaded = await ensure()
      const result = !loaded.ok ? loaded : current(messageId)?.rating === rating
        ? await retract(messageId, rating) : await rate(messageId, rating)
      if (!result.ok) setFailure(result.error.code)
    } catch {
      setFailure('gateway/internal')
    } finally {
      setWorking(false)
    }
  }

  return <>
    {(['positive', 'negative'] as const).map(rating => {
      const active = item?.rating === rating
      const label = t(rating === 'positive' ? 'action.like' : 'action.dislike')
      const hint = active ? t(rating === 'positive' ? 'action.likeActive' : 'action.dislikeActive') : label
      return <Tooltip key={rating} label={hint} side="bottom">
        <button type="button" className={css.action} aria-label={label} aria-pressed={active}
          data-active={active ? '' : undefined} disabled={working} onClick={() => { void evaluate(rating) }}>
          {rating === 'positive' ? <IconLikeOutlineRegular /> : <IconDislikeOutlineRegular />}
        </button>
      </Tooltip>
    })}
    {item && <button type="button" className={css.detail} disabled={working}
      onClick={() => { openDialog(messageId, item.rating) }}>{t('dialog.detail')}</button>}
    {failure && <span role="status" className={css.failure}>{t(feedbackErrorKey(failure))}</span>}
  </>
}
