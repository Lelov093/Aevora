/** Local calendar of the selected companion's saved facts and current decisions. */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { CompanionActivityItem, CompanionActivitySnapshot } from '../companion-activity-types.ts'
import { Button } from './AevoraControls.tsx'
import { DiarySources } from './CompanionDiary.tsx'
import type { AevoraControlKey } from './locales.ts'
import { useCompanionFeed } from './use-companion-feed.ts'
import css from './CompanionActivityPanel.module.css'
import { MissionList, type MissionApi } from './MissionDirectory.tsx'

/** The current interaction stays in its owning chat. The feed never receives the question or approval payload. */
export interface CompanionActivityApi {
  follow(signal: AbortSignal): AsyncIterable<CompanionActivitySnapshot | null>
  subscribe(listener: () => void): () => void
  pending(id: SessionId): { key: string; kind: string } | undefined
  open(id: SessionId, key: string | undefined, signal: AbortSignal): Promise<boolean>
}

type Label = (key: AevoraControlKey, values?: Record<string, string>) => string
type Props = {
  api: CompanionActivityApi
  t: Label
  schedule: (() => void) | undefined
  research?: (() => void) | undefined
  missions?: MissionApi | undefined
  diaryEnabled: boolean
  readingEnabled: boolean
}
const labels = { all: 'activityAll', diary: 'diaryTitle', reading: 'diaryReading', preference: 'activityPreferences' } as const

function Fact({ item, t }: { item: CompanionActivityItem; t: Label }) {
  const [expanded, expand] = useState(false)
  return <article className={css.fact} data-activity-kind={item.kind}>
    <div className={css.meta}>
      <time dateTime={item.at}>{new Date(item.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</time>
      <strong>{t(labels[item.kind])}</strong>
      {item.kind === 'reading' ? <span>{new URL(item.url).hostname}</span>
        : item.kind === 'diary' ? <span>{item.author}</span>
        : <span>{t('activityRevision', { revision: String(item.revision) })}</span>}
    </div>
    {item.kind === 'reading' ? <>
      <blockquote>{item.excerpt}</blockquote>
      <a href={item.url} target="_blank" rel="noopener noreferrer">{t('inboxOrigin')}</a>
    </> : item.kind === 'diary' ? <>
      <p className={expanded ? undefined : css.preview}>{item.paragraphs[0]}</p>
      {expanded && <>
        {item.paragraphs.slice(1).map((paragraph, index) => <p key={index}>{paragraph}</p>)}
        <DiarySources page={{ sources: item.sources }} label={t} />
      </>}
      <Button aria-expanded={expanded} onClick={() => expand(!expanded)}>{t(expanded ? 'activityCollapse' : 'activityReadDiary')}</Button>
    </> : <>
      <p>{item.content}</p>
      {item.applicability && <small>{t('activityScope', { scope: item.applicability })}</small>}
    </>}
  </article>
}

function ActivityList({ snapshot, retry, api, t, schedule, research, missions, readingEnabled, diaryEnabled }: Props & {
  snapshot: CompanionActivitySnapshot; retry: () => void
}) {
  const { sessionId, partnerName } = snapshot
  const waiting = useSyncExternalStore(api.subscribe, () => sessionId ? api.pending(sessionId) : undefined)
  const [filter, select] = useState<keyof typeof labels>('all')
  const [failed, report] = useState(false)
  const [busy, setBusy] = useState(false)
  const opening = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => opening.current?.abort(), [])
  const open = () => {
    if (!sessionId || opening.current) return
    const controller = new AbortController()
    opening.current = controller
    setBusy(true)
    report(false)
    void api.open(sessionId, waiting?.key, controller.signal).then(ok => {
      if (!controller.signal.aborted && !ok) report(true)
    }, () => { if (!controller.signal.aborted) report(true) }).finally(() => {
      opening.current = undefined
      if (!controller.signal.aborted) setBusy(false)
    })
  }
  const items = snapshot.items.filter(item => item.kind === 'reading' ? readingEnabled
    : item.kind !== 'diary' || (diaryEnabled && (readingEnabled || !item.sources.some(source => source.kind === 'reading'))))
  const [showMissions, setShowMissions] = useState(false)
  const review = items.find(item => item.kind === 'reading' && item.review)
  const kinds = (['all', 'diary', 'reading', 'preference'] as const).filter(kind => kind === 'all' || items.some(item => item.kind === kind))
  const chosen = kinds.includes(filter) ? filter : 'all'
  const days = new Map<string, CompanionActivityItem[]>()
  for (const item of items) {
    if (chosen !== 'all' && chosen !== item.kind) continue
    const day = new Date(item.at).toLocaleDateString(undefined, { dateStyle: 'long' })
    const entries = days.get(day)
    if (entries) entries.push(item)
    else days.set(day, [item])
  }
  return <div className={css.activity} data-companion-activity="">
    <header className={css.row}>
      <h2>{t('activityOwner', { name: partnerName })}</h2>
      {missions && <Button aria-expanded={showMissions} onClick={() => setShowMissions(!showMissions)}>{t('missionTitle')}</Button>}
      {research && <Button onClick={research}>{t('researchTitle')}</Button>}
      {sessionId && !waiting && <Button disabled={busy} onClick={open}>{t('activityChat')}</Button>}
      <Button onClick={retry}>{t('refresh')}</Button>
    </header>
    {missions && showMissions && <MissionList api={missions} t={t} />}
    {failed && <p role="alert">{t('activityOpenFailed')}</p>}
    {(waiting || review) && <section className={css.pending}>
      <h3>{t('activityPending')}</h3>
      {waiting && <div className={css.row}>
        <p>{t(waiting.kind === 'approval' ? 'activityApproval' : waiting.kind === 'plan-review' ? 'activityPlan'
          : waiting.kind === 'question' ? 'activityQuestion' : 'activityRequest')}</p>
        <Button disabled={busy} onClick={open}>{t('activityHandle')}</Button>
      </div>}
      {review?.kind === 'reading' && <div className={css.row}>
        <p>{t('activityReview', { site: new URL(review.url).hostname, time: new Date(review.at).toLocaleString() })}</p>
        {schedule && <Button onClick={schedule}>{t('readingReviewTitle')}</Button>}
      </div>}
    </section>}
    {kinds.length > 2 && <div role="group" aria-label={t('activityFilter')} className={css.filters}>
      {kinds.map(kind => <Button key={kind} aria-pressed={chosen === kind} onClick={() => select(kind)}>{t(labels[kind])}</Button>)}
    </div>}
    {!days.size && <p role="status">{t('activityEmpty')}</p>}
    {Array.from(days, ([day, entries]) => <section className={css.day} key={day}>
      <h3>{day}</h3>
      {entries.map(item => <Fact key={item.kind + '/' + (item.kind === 'reading' ? item.seq : item.id)} item={item} t={t} />)}
    </section>)}
  </div>
}

/** @param props - Mounted services, switches and labels. @returns Only the current companion's authorized data. */
export function CompanionActivityPanel(props: Props) {
  const { snapshot, failed, retry } = useCompanionFeed(props.api)
  if (!snapshot) return <div role="status" className={css.row}>
    <p>{props.t(failed ? 'activityFailure' : 'loading')}</p>
    {failed && <Button onClick={retry}>{props.t('refresh')}</Button>}
  </div>
  return <ActivityList key={snapshot.partnerId} {...props} snapshot={snapshot} retry={retry} />
}
