/** The selected companion's saved discoveries and outstanding reading deliveries. */
import { useEffect, useRef, useState } from 'react'
import type { InboxDiscovery, ReadingInboxSnapshot } from '../reading-activity-types.ts'
import { useCompanionFeed } from './use-companion-feed.ts'
import { Button } from './AevoraControls.tsx'
import type { ReadingInboxApi } from './discovery-navigation.ts'
import type { AevoraControlKey } from './locales.ts'
import css from './ReadingInbox.module.css'

type Label = (key: AevoraControlKey, values?: Record<string, string>) => string

/** @param api - Mounted reading service. @returns The feed shared by the tab count and inbox. */
export function useReadingInbox(api: ReadingInboxApi | undefined) {
  return useCompanionFeed<ReadingInboxSnapshot>(api)
}

function Discovery({ item, t, api }: { item: InboxDiscovery; t: Label; api: ReadingInboxApi }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<'inboxOpenError' | 'inboxSaveError'>()
  const pending = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => pending.current?.abort(), [])
  const act = (action: 'open' | 'later') => {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setError(undefined)
    const failed = () => {
      if (!controller.signal.aborted) setError(action === 'open' ? 'inboxOpenError' : 'inboxSaveError')
    }
    const task = action === 'open' ? api.open(item, controller.signal) : api.later(item)
    void task.then(ok => { if (!ok) failed() }, failed).finally(() => {
      pending.current = undefined
      if (!controller.signal.aborted) setBusy(false)
    })
  }
  return <article className={css.card} data-unread={!item.openedAt} aria-busy={busy}>
    <div className={css.meta}>
      <span>{new URL(item.source).hostname}</span>
      <time dateTime={item.readAt}>{t('diaryReadAt')} {new Date(item.readAt).toLocaleString()}</time>
    </div>
    <h3>{item.topic}</h3>
    <blockquote>{item.excerpt}</blockquote>
    <div className={css.actions}>
      <Button disabled={busy} onClick={() => act('open')}>{t(item.openedAt ? 'inboxReopen' : 'inboxOpen')}</Button>
      <Button disabled={busy} aria-pressed={item.later} onClick={() => act('later')}>{t(item.later ? 'inboxUnpin' : 'inboxLater')}</Button>
      <a href={item.source} target="_blank" rel="noopener noreferrer">{t('inboxOrigin')}</a>
    </div>
    {error && <p role="alert">{t(error)}</p>}
  </article>
}

/** @param props - Current feed and entry to the existing reading review controls. @returns The inbox tab. */
export function ReadingInbox({ api, feed, t, schedule, research }: {
  api: ReadingInboxApi; feed: ReturnType<typeof useReadingInbox>; t: Label; schedule: () => void; research: () => void
}) {
  const { snapshot, failed, retry } = feed
  if (!snapshot) return <div className={css.meta} role="status">
    {t(failed ? 'inboxFailure' : 'inboxLoading')}
    {failed && <Button onClick={retry}>{t('inboxReload')}</Button>}
  </div>
  const { items, review, researchReview, researchWaiting, waiting, stopped, unavailable } = snapshot
  const group = (opened: boolean) => {
    const rows = items.filter(item => !!item.openedAt === opened)
    return rows.length > 0 && <section className={css.group}>
      <h2>{t(opened ? 'inboxOpened' : 'inboxUnread')} <span>{rows.length}</span></h2>
      {rows.map(item => <Discovery key={JSON.stringify([item.partnerId, item.sessionId, item.messageId])}
        api={api} item={item} t={t} />)}
    </section>
  }
  const empty = !items.length && !review && !researchReview && !waiting && !stopped && !unavailable
  return <div className={css.inbox} data-reading-inbox="">
    <div className={css.meta}>
      <p>{t(empty ? 'inboxEmpty' : 'inboxHint', { name: snapshot.partnerName })}</p>
      <Button onClick={retry}>{t('inboxReload')}</Button>
    </div>
    {group(false)}
    {(review || researchReview) && <section className={css.group}>
      <h2>{t('inboxPending')}</h2>
      <p>{t('readingShareUnknown')}</p>
      {review && <Button onClick={schedule}>{t('readingReviewTitle')}</Button>}
      {researchReview && <Button onClick={research}>{t('researchReview')}</Button>}
    </section>}
    {(empty || waiting > 0 || stopped > 0) && <div className={css.meta}>
      {waiting > 0 && <span>{t('inboxWaiting', { count: String(waiting) })}</span>}
      {stopped > 0 && <span>{t('inboxStopped', { count: String(stopped) })}</span>}
      {(!researchWaiting || waiting > researchWaiting) && <Button onClick={schedule}>{t('readingTitle')}</Button>}
      {!!researchWaiting && <Button onClick={research}>{t('researchTitle')}</Button>}
    </div>}
    {unavailable > 0 && <p role="status">{t('inboxUnavailable', { count: String(unavailable) })}</p>}
    {group(true)}
  </div>
}
