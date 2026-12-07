/** Manage reading and discovery for the selected companion. */
import { useEffect, useRef, useState } from 'react'
import { Button, Checkbox, Input, StateDot } from '@deepseek-ai/dsh-client-ui-primitives'
import { DEFAULT_READING_TOPIC, type ReadingActivityChange, type ReadingActivityResult, type ReadingActivitySnapshot } from '../reading-activity-types.ts'
import type { AevoraControlKey } from './locales.ts'
import { SettingsChoice } from './SettingsChoice.tsx'
import css from './AevoraPluginsTab.module.css'

/** User-initiated operations on the selected companion's reading permission. */
export interface ReadingActivityApi {
  read(): Promise<ReadingActivitySnapshot>
  change(request: ReadingActivityChange): Promise<ReadingActivityResult>
}

type Translate = (key: AevoraControlKey, values?: Record<string, string>) => string
type Draft = {
  sessionId: string; activityId: string | null; expectedRevision: number
  url: string; topic: string; localTime: string; timeZone: string; endTime: string
  limit: string; unlimited: boolean; frequency: string; customMinutes: string; proactiveShare: boolean
}

function localInput(instant: Date): string {
  const local = new Date(instant.getTime() - instant.getTimezoneOffset() * 60_000)
  return local.toISOString().slice(0, 16)
}

function newDraft(snapshot: ReadingActivitySnapshot): Draft {
  const current = snapshot.activity
  const editing = current?.state === 'active' || current?.state === 'paused'
  const nextAt = editing ? current.nextAt ?? current.spec.firstRunAt : null
  const discovery = editing ? current.spec.discovery : undefined
  const interval = discovery?.intervalMinutes ?? 1440
  const endsAt = editing ? current.endsAt : undefined
  return {
    sessionId: snapshot.sessionId, activityId: editing ? current.id : null, expectedRevision: current?.revision ?? 0,
    url: editing ? current.spec.url : '', localTime: nextAt && Date.parse(nextAt) > Date.now() ? localInput(new Date(nextAt)) : '',
    topic: discovery?.topic ?? '', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    endTime: endsAt ? localInput(new Date(endsAt)) : '',
    limit: String(editing ? current.spec.limit ?? Math.max(1, current.used + 1) : 1), unlimited: editing && current.spec.limit === null,
    frequency: interval === 1440 || interval === 60 ? String(interval) : 'custom', customMinutes: String(interval),
    proactiveShare: editing && current.spec.proactiveShare === true,
  }
}

function intervalLabel(minutes: number, t: Translate): string {
  if (minutes === 1440) return t('readingEveryDay')
  if (minutes === 60) return t('readingEveryHour')
  return t('readingIntervalSummary', { minutes: String(minutes) })
}

function formatTime(at: string, zone: string): string {
  return new Date(at).toLocaleString(undefined, {
    timeZone: zone, year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short',
  })
}

const states = { active: 'readingActive', paused: 'readingPaused', completed: 'readingCompleted', revoked: 'readingRevoked' } as const
const outcomes = { read: 'readingLastRead', failed: 'readingLastFailed', cancelled: 'readingLastCancelled', unknown: 'readingLastUnknown' } as const
const shares = {
  waiting: 'readingShareWaiting', shared: 'readingShareSaved', skipped: 'readingShareSkipped',
  stopped: 'readingShareStopped', unknown: 'readingShareUnknown',
} as const
const reasons: ReadonlyMap<string, AevoraControlKey> = new Map([
  ['schedule', 'readingScheduleLost'], ['changed', 'readingChanged'], ['unavailable', 'readingReaderOff'],
  ['missed', 'readingMissed'], ['resting', 'readingResting'], ['dispatched', 'readingDispatched'],
  ['page', 'readingPageFailed'], ['receipt', 'readingReceiptUnknown'],
  ['search', 'readingSearchFailed'], ['no-source', 'readingNoSource'],
])

/**
 * @param props - Activity operations and translated labels.
 * @returns Current permissions, used attempts and scheduling controls.
 */
export function ReadingActivityPanel({ api, t }: { api: ReadingActivityApi; t: Translate }) {
  const [refreshKey, refresh] = useState(0)
  const [snapshot, setSnapshot] = useState<ReadingActivitySnapshot>()
  const [draft, setDraft] = useState<Draft>()
  const [revoke, setRevoke] = useState<ReadingActivityChange>()
  const [message, setMessage] = useState<AevoraControlKey>()
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const version = useRef(0)
  useEffect(() => {
    let live = true
    function refresh(): void {
      if (pending.current) return
      const request = ++version.current
      void api.read().then(result => {
        if (!live || request !== version.current) return
        setSnapshot(result)
        setMessage(undefined)
        setDraft(form => form?.sessionId === result.sessionId ? form : undefined)
        setRevoke(previous => previous?.sessionId === result.sessionId ? previous : undefined)
      }, () => { if (live && request === version.current) setMessage('readingLoadFailed') })
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => { live = false; window.removeEventListener('focus', refresh) }
  }, [api, refreshKey])

  const activity = snapshot?.activity
  const canEdit = activity?.state === 'active' || activity?.state === 'paused'
  const sharePending = activity?.shareState === 'waiting'
  const oldScope = canEdit && !activity.spec.discovery
  const lastReason = activity?.last && reasons.get(activity.last.detail)
  const unavailable = message === 'readingSaveUnknown' || message === 'readingLoadFailed'
  const disabled = busy || unavailable
  function startChange(owner: ReadingActivitySnapshot, action: ReadingActivityChange['action']): ReadingActivityChange {
    return { sessionId: owner.sessionId, expectedRevision: owner.activity?.revision ?? 0, action }
  }
  async function change(request: ReadingActivityChange): Promise<void> {
    if (pending.current) return
    pending.current = true
    ++version.current
    setBusy(true)
    setMessage(undefined)
    try {
      const { kind, snapshot: updated } = await api.change(request)
      setSnapshot(updated)
      setRevoke(undefined)
      if (kind === 'ok') setDraft(undefined)
      else if (kind === 'conflict') {
        setMessage('readingConflict')
        setDraft(form => form && form.sessionId === updated.sessionId && form.activityId === updated.activity?.id
          && (updated.activity.state === 'active' || updated.activity.state === 'paused')
          ? { ...form, expectedRevision: updated.activity.revision } : undefined)
      } else {
        if (updated.sessionId !== request.sessionId) setDraft(undefined)
        setMessage(kind === 'invalid' ? 'readingInvalid' : 'readingUnavailable')
      }
    } catch {
      setMessage('readingSaveUnknown')
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  function save(): void {
    if (!draft) return
    const firstRun = new Date(draft.localTime)
    const limit = draft.unlimited ? null : Number(draft.limit)
    const intervalMinutes = Number(draft.frequency === 'custom' ? draft.customMinutes : draft.frequency)
    const end = draft.endTime ? new Date(draft.endTime) : undefined
    const url = draft.url.trim()
    const topic = draft.topic.trim()
    if (draft.proactiveShare && !topic) return setMessage('readingShareNeedsTopic')
    if (!url && snapshot?.searchAvailable === false) return setMessage('readingSearchUnavailable')
    if (!(firstRun.getTime() > Date.now()) || localInput(firstRun) !== draft.localTime) return setMessage('readingInvalidTime')
    if (end && (!(end > firstRun) || localInput(end) !== draft.endTime)) return setMessage('readingInvalidEnd')
    if (limit !== null && (!Number.isSafeInteger(limit) || limit <= (canEdit ? activity.used : 0))) return setMessage('readingInvalidLimit')
    if (!Number.isSafeInteger(intervalMinutes) || intervalMinutes < 1) return setMessage('readingInvalidInterval')
    void change({ sessionId: draft.sessionId, expectedRevision: draft.expectedRevision, action: 'save',
      spec: { url, firstRunAt: firstRun.toISOString(), timeZone: draft.timeZone, limit,
        discovery: { topic, intervalMinutes, endsAt: end?.toISOString() ?? null },
        ...(draft.proactiveShare && { proactiveShare: true }) } })
  }

  return <article className={`${css.card} ${css.readingCard}`} aria-busy={busy || (!snapshot && !message)}>
    <div className={css.cardTitle}>
      <StateDot state={busy || (!snapshot && !message) ? 'ongoing' : activity?.state === 'active' ? 'done' : 'idle'} />
      <Button size="sm" disabled={busy} onClick={() => refresh(n => n + 1)}>{t('refresh')}</Button>
      {activity && <span className={css.status}>{t(states[activity.state])}</span>}
    </div>
    {snapshot && <>
      <p>{t(activity ? 'readingOwner' : 'readingEmpty', { name: snapshot.partnerName })}</p>
      {activity && <dl className={css.readingDetails}>
        {activity.spec.discovery?.topic && <><dt>{t('readingTopic')}</dt><dd>{activity.spec.discovery.topic}</dd></>}
        {activity.spec.url && <><dt>{t(activity.spec.discovery ? 'readingSeed' : 'readingLegacyPage')}</dt><dd>{activity.spec.url}</dd></>}
        <dt>{t('readingSchedule')}</dt><dd>{activity.spec.limit === 1 ? t('readingOnce') : intervalLabel(activity.spec.discovery?.intervalMinutes ?? 1440, t)}</dd>
        <dt>{t('readingBudget')}</dt><dd>{activity.used} / {activity.spec.limit ?? t('readingUnlimited')}</dd>
        {activity.spec.proactiveShare && <><dt>{t('readingShare')}</dt><dd>
          {t(activity.shareState ? shares[activity.shareState] : 'readingShareEnabled')}
          {snapshot?.shareBindingReady === false && <p role="status">{t('readingShareBindingNeeded')}</p>}
          <p>{t('readingShareHelp')}</p>
        </dd></>}
        <dt>{t('readingEnd')}</dt><dd>{activity.endsAt
          ? <time dateTime={activity.endsAt}>{formatTime(activity.endsAt, activity.spec.timeZone)}</time>
          : t('readingNoEnd')}</dd>
        {activity.nextAt && <><dt>{t(activity.state === 'paused' ? 'readingPlanned' : 'readingNext')}</dt><dd><time dateTime={activity.nextAt}>{formatTime(activity.nextAt, activity.spec.timeZone)}</time></dd></>}
        {activity.last && <><dt>{t('readingLast')}</dt><dd>
          <time dateTime={activity.last.at}>{formatTime(activity.last.at, activity.spec.timeZone)}</time>
          {' · '}{t(outcomes[activity.last.outcome])}
          {activity.last.source && <p>{t('readingActualPage')} · {activity.last.source.startsWith('https://')
            ? <a href={activity.last.source} target="_blank" rel="noreferrer">{activity.last.source}</a> : activity.last.source}</p>}
          {activity.last.outcome === 'read' && activity.last.detail
            ? <details><summary>{t('readingExcerpt')}</summary><p>{activity.last.detail}</p></details>
            : lastReason && <p>{t(lastReason)}</p>}
        </dd></>}
      </dl>}
      {!snapshot.readerAvailable && <p role="status">{t('readingUnavailable')}</p>}
      {draft ? <form className={css.readingForm} onSubmit={event => { event.preventDefault(); save() }}>
        {oldScope && <p>{t('readingLegacyChange')}</p>}
        <label>{t('readingTopic')}<Input value={draft.topic} disabled={busy} placeholder={draft.url.trim() ? undefined : DEFAULT_READING_TOPIC}
          onChange={event => setDraft({ ...draft, topic: event.target.value })} /></label>
        <label>{t('readingPage')}<Input type="url" value={draft.url} disabled={busy}
          onChange={event => setDraft({ ...draft, url: event.target.value })} /></label>
        <SettingsChoice label={t('readingSchedule')} value={draft.frequency} disabled={busy}
          items={[{ id: '1440', label: t('readingEveryDay') }, { id: '60', label: t('readingEveryHour') }, { id: 'custom', label: t('readingCustomFrequency') }]}
          onChange={frequency => setDraft({ ...draft, frequency })}/>
        {draft.frequency === 'custom' && <label>{t('readingInterval')}<Input type="number" min={1} step={1} required disabled={busy}
          value={draft.customMinutes} onChange={event => setDraft({ ...draft, customMinutes: event.target.value })} /></label>}
        <div className={css.readingFields}>
          <label>{t('readingTime', { zone: draft.timeZone })}<Input type="datetime-local" required value={draft.localTime} disabled={busy}
            onChange={event => setDraft({ ...draft, localTime: event.target.value })} /></label>
          <label>{t('readingOptionalEnd')}<Input type="datetime-local" value={draft.endTime} disabled={busy}
            onChange={event => setDraft({ ...draft, endTime: event.target.value })} /></label>
        </div>
        <div className={css.readingAllowance}>
          <label>{t('readingLimit')}<Input type="number" required={!draft.unlimited} min={canEdit ? activity.used + 1 : 1} step={1}
            value={draft.unlimited ? '' : draft.limit} disabled={busy || draft.unlimited} onChange={event => setDraft({ ...draft, limit: event.target.value })} /></label>
          <Checkbox label={t('readingUnlimited')} checked={draft.unlimited} disabled={busy} onChange={unlimited => setDraft({ ...draft, unlimited })} />
        </div>
        {snapshot.sharingAvailable && <>
          <SettingsChoice label={t('readingShare')} value={draft.proactiveShare ? 'allowed' : 'off'} disabled={busy}
            items={[{ id: 'off', label: t('readingShareOff') }, { id: 'allowed', label: t('readingShareOptIn') }]}
            onChange={value => setDraft({ ...draft, proactiveShare: value === 'allowed' })} />
          {draft.proactiveShare && <p>{t(snapshot.shareBindingReady === false ? 'readingShareBindingNeeded' : 'readingShareHelp')}</p>}
        </>}
        <p>{t('readingScope', { name: snapshot.partnerName })}</p>
        {!draft.topic.trim() && !draft.url.trim() && <p>{t('readingDefaultTopic', { topic: DEFAULT_READING_TOPIC })}</p>}
        {snapshot.searchAvailable === false && <p role="status">{t('readingSearchUnavailable')}</p>}
        <div className={css.readingActions}>
          <Button type="submit" variant="primary" size="sm" disabled={disabled || !snapshot.readerAvailable || (!draft.url.trim() && snapshot.searchAvailable === false)}>{t(oldScope ? 'readingExpand' : canEdit ? 'readingUpdate' : 'readingSave')}</Button>
          <Button size="sm" disabled={busy} onClick={() => { setDraft(undefined); setMessage(undefined) }}>{t('readingCancel')}</Button>
        </div>
      </form> : revoke ? <div className={css.readingForm}>
        <strong>{t('readingRevokeConfirm')}</strong><p>{t('readingRevokeHint')}</p>
        <div className={css.readingActions}>
          <Button variant="outline" size="sm" disabled={disabled} onClick={() => void change(revoke)}>{t('readingRevoke')}</Button>
          <Button size="sm" disabled={busy} onClick={() => setRevoke(undefined)}>{t('readingCancel')}</Button>
        </div>
      </div> : <div className={css.readingActions}>
        <Button variant="outline" size="sm" disabled={disabled || !snapshot.readerAvailable}
          onClick={() => { setDraft(newDraft(snapshot)); setMessage(undefined) }}>{t(canEdit ? 'readingEdit' : 'readingCreate')}</Button>
        {activity && (canEdit || sharePending) && <>
          <Button variant="outline" size="sm" disabled={disabled || (activity.state === 'paused' && !snapshot.readerAvailable)}
            onClick={() => void change(startChange(snapshot, activity.state === 'paused' ? 'resume' : 'pause'))}>{t(activity.state === 'paused' ? 'readingResume' : 'readingPause')}</Button>
          <Button size="sm" disabled={disabled} onClick={() => setRevoke(startChange(snapshot, 'revoke'))}>{t('readingRevoke')}</Button>
        </>}
      </div>}
    </>}
    {message && <p className={css.notice} role="alert">{t(message)}</p>}
  </article>
}
