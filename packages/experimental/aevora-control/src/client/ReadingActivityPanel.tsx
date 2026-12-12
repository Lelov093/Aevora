/** Manage reading and discovery for the selected companion. */
import { useEffect, useId, useRef, useState } from 'react'
import { DEFAULT_READING_TOPIC, type ReadingActivityChange, type ReadingActivityResult, type ReadingActivitySnapshot, type ReadingActivityView } from '../reading-activity-types.ts'
import type { AevoraControlKey } from './locales.ts'
import { Button, Choice, Input, TextArea } from './AevoraControls.tsx'
import { ResearchResults } from './ResearchResults.tsx'
import css from './AevoraPluginsTab.module.css'

/** User-initiated operations on the selected companion's reading permission. */
export interface ReadingActivityApi {
  read(research?: boolean): Promise<ReadingActivitySnapshot>
  change(request: ReadingActivityChange): Promise<ReadingActivityResult>
}

type Translate = (key: AevoraControlKey, values?: Record<string, string>) => string
type Draft = {
  partnerId: string; sessionId: string; expectedRevision: number
  intent: { action: 'create' } | { action: 'edit'; activityId: string; expectedState: 'active' | 'paused'; expectedUsed: number }
  legacy: boolean; stale: boolean
  url: string; topic: string; localTime: string; timeZone: string; endTime: string
  limit: string; unlimited: boolean; frequency: string; customMinutes: string; proactiveShare: boolean
  sources: string; condition: string; keyword: string; timing: 'private' | 'on-request' | 'after-work'
}

function localInput(instant: Date): string {
  const local = new Date(instant.getTime() - instant.getTimezoneOffset() * 60_000)
  return local.toISOString().slice(0, 16)
}

function ReadingTime({ label, calendar, value, locked, disabled, onChange, t }: {
  label: string; calendar: string; value: string; locked: boolean; disabled: boolean; onChange: (next: string) => void; t: Translate
}) {
  const id = useId()
  const [month, setMonth] = useState<Date>()
  const trigger = useRef<HTMLButtonElement>(null)
  const showing = month && !locked && !disabled
  const close = () => { setMonth(undefined); trigger.current?.focus() }
  const open = () => {
    const date = value ? new Date(value) : new Date()
    setMonth(new Date(date.getFullYear(), date.getMonth(), 1))
  }
  return <div className={css.readingTime} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setMonth(undefined)
  }} onKeyDown={event => {
    if (event.key === 'Escape' && showing) { event.preventDefault(); event.stopPropagation(); close() }
  }}>
    <label htmlFor={id}>{label}</label>
    <div>
      <Input id={id} type="datetime-local" value={value} readOnly={locked} disabled={disabled}
        onChange={event => onChange(event.target.value)} onKeyDown={event => {
          if ((event.altKey && event.key === 'ArrowDown') || event.key === 'F4') {
            event.preventDefault()
            if (!locked) { open(); trigger.current?.focus() }
          }
        }} />
      {!locked && <Button ref={trigger} aria-expanded={!!showing} disabled={disabled} aria-label={calendar}
        onClick={() => showing ? close() : open()}>{t('readingDate')}</Button>}
    </div>
    {showing && month && <div className={css.readingCalendar} role="group" aria-label={label}>
      <div>
        <Button aria-label={t('readingPreviousMonth')} onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>‹</Button>
        <span aria-live="polite">{month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</span>
        <Button aria-label={t('readingNextMonth')} onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>›</Button>
      </div>
      <div>
        {Array.from({ length: 7 }, (_, i) => <span key={i}>{new Date(2023, 0, i + 1).toLocaleDateString(undefined, { weekday: 'narrow' })}</span>)}
        {Array.from({ length: new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate() }, (_, i) => {
          const date = new Date(month.getFullYear(), month.getMonth(), i + 1)
          const day = localInput(date).slice(0, 10)
          return <Button key={day} aria-label={day} aria-pressed={day === value.slice(0, 10)}
            style={i === 0 ? { gridColumnStart: month.getDay() + 1 } : undefined}
            onClick={() => { onChange(day + 'T' + (value.slice(11) || localInput(new Date()).slice(11))); close() }}>{i + 1}</Button>
        })}
      </div>
    </div>}
  </div>
}

function newDraft(snapshot: ReadingActivitySnapshot): Draft {
  const current = snapshot.activity
  const state = current?.state
  const editing = current !== null && (state === 'active' || state === 'paused')
  const nextAt = editing ? current.nextAt ?? current.spec.firstRunAt : null
  const discovery = editing ? current.spec.discovery : undefined
  const interval = discovery?.intervalMinutes ?? 1440
  const endsAt = editing ? current.endsAt : undefined
  return {
    partnerId: snapshot.partnerId, sessionId: snapshot.sessionId, expectedRevision: current?.revision ?? 0,
    intent: editing ? { action: 'edit', activityId: current.id, expectedState: state, expectedUsed: current.used }
      : { action: 'create' },
    legacy: editing && !discovery, stale: false,
    url: editing ? current.spec.url : '', localTime: nextAt && Date.parse(nextAt) > Date.now() ? localInput(new Date(nextAt)) : '',
    topic: discovery?.topic ?? '', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    endTime: endsAt ? localInput(new Date(endsAt)) : '',
    limit: String(editing ? current.spec.limit ?? Math.max(1, current.used + 1) : 1), unlimited: editing && current.spec.limit === null,
    frequency: interval === 1440 || interval === 60 ? String(interval) : 'custom', customMinutes: String(interval),
    proactiveShare: editing && current.spec.proactiveShare === true,
    sources: '', keyword: '', condition: '', timing: 'private',
  }
}

function keepDraft(form: Draft | undefined, snapshot: ReadingActivitySnapshot, conflict = false): Draft | undefined {
  if (!form || form.sessionId !== snapshot.sessionId || form.partnerId !== snapshot.partnerId) return
  const { intent } = form
  const current = snapshot.activity
  const changed = intent.action === 'edit'
    ? current?.id !== intent.activityId || current.state !== intent.expectedState || current.used !== intent.expectedUsed
    : current?.state === 'active' || current?.state === 'paused'
  if (conflict || changed || form.expectedRevision !== (current?.revision ?? 0)) return { ...form, stale: true }
  return form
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
const reviewProblems = {
  unconfirmed: 'readingReviewPending', missing: 'readingReviewMissing', unavailable: 'readingReviewUnavailable',
  incomplete: 'readingReviewIncomplete', mismatch: 'readingReviewMismatch',
} as const

function ShareReview({ review, disabled, t, onAction }: {
  review: NonNullable<ReadingActivityView['shareReview']>
  disabled: boolean
  t: Translate
  onAction: (action: 'check-share' | 'end-share') => void
}) {
  const [ending, setEnding] = useState(false)
  return <section className={css.shareReview} aria-label={t('readingReviewTitle')}>
    <strong>{t('readingReviewTitle')}</strong>
    <p role="status">{t(reviewProblems[review.problem])}</p>
    <dl className={css.readingDetails}>
      {review.topic && <><dt>{t('readingTopic')}</dt><dd>{review.topic}</dd></>}
      {review.targetSessionId && <><dt>{t('readingReviewTarget')}</dt><dd>{review.targetSessionId}</dd></>}
      <dt>{t('readingReviewMessage')}</dt><dd>{review.id}</dd>
      <dt>{t('readingReviewSource')}</dt><dd>{review.readSeq}</dd>
    </dl>
    {ending && <p>{t('readingReviewEndHelp')}</p>}
    <div className={css.readingActions}>
      {ending ? <>
        <Button disabled={disabled} onClick={() => { setEnding(false); onAction('end-share') }}>{t('readingReviewConfirm')}</Button>
        <Button disabled={disabled} onClick={() => setEnding(false)}>{t('readingCancel')}</Button>
      </> : <>
        <Button disabled={disabled} onClick={() => onAction('check-share')}>{t('readingReviewCheck')}</Button>
        <Button disabled={disabled} onClick={() => setEnding(true)}>{t('readingReviewEnd')}</Button>
      </>}
    </div>
  </section>
}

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
export function ReadingActivityPanel({ api, t, research = false }: { api: ReadingActivityApi; t: Translate; research?: boolean }) {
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
      void (research ? api.read(true) : api.read()).then(result => {
        if (!live || request !== version.current) return
        setSnapshot(result)
        setMessage(undefined)
        setDraft(form => keepDraft(form, result))
        setRevoke(previous => previous?.sessionId === result.sessionId ? previous : undefined)
      }, () => { if (live && request === version.current) setMessage('readingLoadFailed') })
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => { live = false; window.removeEventListener('focus', refresh) }
  }, [api, refreshKey, research])

  const activity = snapshot?.activity
  const canEdit = activity?.state === 'active' || activity?.state === 'paused'
  const sharePending = activity?.shareState === 'waiting' || !!activity?.queuedShares
  const review = activity?.shareReview
  const spent = !!activity && activity.spec.limit !== null && activity.used >= activity.spec.limit
  const minimum = draft?.intent.action === 'edit' ? draft.intent.expectedUsed + 1 : 1
  const lastReason = activity?.last && reasons.get(activity.last.detail)
  const unavailable = message === 'readingSaveUnknown' || message === 'readingLoadFailed'
  const disabled = busy || unavailable
  function startChange(owner: ReadingActivitySnapshot, action: 'pause' | 'resume' | 'revoke'): ReadingActivityChange {
    return { sessionId: owner.sessionId, expectedRevision: owner.activity?.revision ?? 0, action }
  }
  async function change(request: ReadingActivityChange): Promise<void> {
    if (pending.current) return
    pending.current = true
    ++version.current
    setBusy(true)
    setMessage(undefined)
    try {
      const { kind, snapshot: updated } = await api.change(research ? { ...request, research: true } : request)
      setSnapshot(updated)
      setRevoke(undefined)
      setDraft(form => kind === 'ok' ? undefined : keepDraft(form, updated, kind === 'conflict'))
      if (kind === 'conflict') setMessage('readingConflict')
      else if (request.action === 'share-now') setMessage(kind === 'ok' ? 'readingShareSaved' : 'researchNotSent')
      else if (request.action === 'check-share' || request.action === 'end-share') {
        if (kind === 'ok') setMessage(request.action === 'check-share' ? 'readingReviewVerified' : 'readingReviewEnded')
        else setMessage(updated.activity?.shareReview ? 'readingReviewUnresolved' : 'readingReviewUnavailable')
      } else if (kind !== 'ok') setMessage(kind === 'invalid' ? research ? 'researchInvalid' : 'readingInvalid' : 'readingUnavailable')
    } catch (error) {
      // A failed reply can follow a committed write. Require a fresh snapshot before another submission.
      setMessage('readingSaveUnknown')
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  function save(): void {
    if (!draft || draft.stale || disabled) return
    const firstRun = new Date(draft.localTime)
    const limit = draft.unlimited ? null : Number(draft.limit)
    const intervalMinutes = Number(draft.frequency === 'custom' ? draft.customMinutes : draft.frequency)
    const end = draft.endTime ? new Date(draft.endTime) : undefined
    const url = draft.url.trim()
    const topic = draft.topic.trim()
    const sources = draft.sources.split(/\r?\n/u).map(line => line.trim()).filter(Boolean)
    if (research) {
      const urls = sources.map(source => URL.parse(source))
      if (!topic || !sources.length || urls.some(page => !page || page.protocol !== 'https:' || page.username
        || page.password || page.port || page.hash) || new Set(urls.map(page => page?.href)).size !== urls.length) {
        return setMessage('researchInvalid')
      }
      if (!end) return setMessage('readingInvalidEnd')
    }
    if (draft.proactiveShare && !topic) return setMessage('readingShareNeedsTopic')
    if (!research && !url && snapshot?.searchAvailable === false) return setMessage('readingSearchUnavailable')
    if (!(firstRun.getTime() > Date.now()) || localInput(firstRun) !== draft.localTime) return setMessage('readingInvalidTime')
    if (end && (!(end > firstRun) || localInput(end) !== draft.endTime)) return setMessage('readingInvalidEnd')
    if (limit !== null && (!Number.isSafeInteger(limit) || limit < minimum)) return setMessage('readingInvalidLimit')
    if (!Number.isSafeInteger(intervalMinutes) || intervalMinutes < 1) return setMessage('readingInvalidInterval')
    void change({ sessionId: draft.sessionId, expectedRevision: draft.expectedRevision, ...draft.intent,
      spec: { url, firstRunAt: firstRun.toISOString(), timeZone: draft.timeZone, limit,
        discovery: { topic, intervalMinutes, endsAt: end?.toISOString() ?? null },
        ...(research && { research: { sources, condition: draft.condition.trim(), keyword: draft.keyword.trim(), timing: draft.timing } }),
        ...((research ? draft.timing !== 'private' : draft.proactiveShare) && { proactiveShare: true }) } })
  }

  return <article className={`${css.card} ${css.readingCard}`} aria-busy={busy || (!snapshot && !message)}>
    <div className={css.cardTitle}>
      <span aria-hidden="true" className={css.readingDot} data-active={activity?.state === 'active'} />
      <Button disabled={busy} onClick={() => refresh(n => n + 1)}>{t('refresh')}</Button>
      {activity && <span className={css.status}>{t(states[activity.state])}</span>}
    </div>
    {snapshot && <>
      <p>{t(research ? activity ? 'researchOwner' : 'researchEmpty' : activity ? 'readingOwner' : 'readingEmpty', { name: snapshot.partnerName })}</p>
      {activity && <dl className={css.readingDetails}>
        {activity.spec.discovery?.topic && <><dt>{t(research ? 'researchQuestion' : 'readingTopic')}</dt><dd>{activity.spec.discovery.topic}</dd></>}
        {activity.spec.research && <>
          <dt>{t('researchSources')}</dt><dd>{activity.spec.research.sources.map(url => <p key={url}>{url}</p>)}</dd>
          {activity.spec.research.keyword && <><dt>{t('researchAnchor')}</dt><dd>{activity.spec.research.keyword}</dd></>}
          {activity.spec.research.condition && <><dt>{t('researchScope')}</dt><dd>{activity.spec.research.condition}</dd></>}
          <dt>{t('researchTiming')}</dt><dd>{t(activity.spec.research.timing === 'private' ? 'researchPrivate'
            : activity.spec.research.timing === 'on-request' ? 'researchAsk' : 'researchAuto')}</dd>
        </>}
        {activity.spec.url && <><dt>{t(activity.spec.discovery ? 'readingSeed' : 'readingLegacyPage')}</dt><dd>{activity.spec.url}</dd></>}
        <dt>{t('readingSchedule')}</dt><dd>{activity.spec.limit === 1 ? t('readingOnce') : intervalLabel(activity.spec.discovery?.intervalMinutes ?? 1440, t)}</dd>
        <dt>{t('readingBudget')}</dt><dd>{activity.used} / {activity.spec.limit ?? t('readingUnlimited')}</dd>
        {activity.state === 'completed' && <><dt>{t('readingEndReason')}</dt><dd>{
          t(spent ? 'readingSpent' : activity.endsAt && Date.parse(activity.endsAt) <= Date.now()
            ? 'readingExpired' : 'readingNoNext')
        }</dd></>}
        {activity.spec.proactiveShare && !review && <><dt>{t('readingShare')}</dt><dd>
          {t(activity.shareState ? shares[activity.shareState] : 'readingShareEnabled')}
          {snapshot?.shareBindingReady === false && <p role="status">{t('readingShareBindingNeeded')}</p>}
          <p>{t(research ? 'researchShareHelp' : 'readingShareHelp')}</p>
          {research && activity.pendingShareId && <Button disabled={disabled || !!revoke || !snapshot.shareBindingReady}
            onClick={() => void change({ action: 'share-now', shareId: activity.pendingShareId!, expectedRevision: activity.revision,
              sessionId: snapshot.sessionId })}>{t('researchSend')}</Button>}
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
          {!research && activity.last.outcome === 'read' && activity.last.detail
            ? <details><summary>{t('readingExcerpt')}</summary><p>{activity.last.detail}</p></details>
            : lastReason && <p>{t(lastReason)}</p>}
        </dd></>}
      </dl>}
      {activity?.queuedShares !== undefined && <p>{t('readingReviewQueued', { count: String(activity.queuedShares) })}</p>}
      {activity?.endedShares !== undefined && <p>{t('readingReviewHistory', { count: String(activity.endedShares) })}</p>}
      {activity && review && <ShareReview key={snapshot.sessionId + '/' + activity.revision + '/' + review.id}
        review={review} t={t} disabled={disabled || !!draft || !!revoke}
        onAction={action => void change({ action, shareId: review.id, sessionId: snapshot.sessionId, expectedRevision: activity.revision })} />}
      {!snapshot.readerAvailable && <p role="status">{t('readingUnavailable')}</p>}
      {draft ? <form className={css.readingForm} noValidate autoComplete="off" onSubmit={event => { event.preventDefault(); save() }}>
        {draft.stale && <p className={css.readingConflict} role="alert">{t(!canEdit ? 'readingDraftEnded'
          : spent ? 'readingDraftPending' : 'readingDraftChanged')}</p>}
        {draft.legacy && !draft.stale && <p>{t('readingLegacyChange')}</p>}
        <label>{t(research ? 'researchQuestion' : 'readingTopic')}<Input value={draft.topic} readOnly={draft.stale} disabled={busy}
          maxLength={512} placeholder={research ? t('researchExample') : draft.url.trim() ? undefined : DEFAULT_READING_TOPIC}
          onChange={event => setDraft({ ...draft, topic: event.target.value })} /></label>
        {research ? <>
          <label>{t('researchSourceInput')}<TextArea rows={3} value={draft.sources} readOnly={draft.stale} disabled={busy}
            onChange={event => setDraft({ ...draft, sources: event.target.value })} /></label>
          <label>{t('researchKeyword')}<Input maxLength={120} value={draft.keyword} readOnly={draft.stale} disabled={busy}
            onChange={event => setDraft({ ...draft, keyword: event.target.value })} /></label>
          <label>{t('researchCondition')}<Input maxLength={300} value={draft.condition} readOnly={draft.stale} disabled={busy}
            onChange={event => setDraft({ ...draft, condition: event.target.value })} /></label>
        </> : <label>{t('readingPage')}<Input type="url" value={draft.url} readOnly={draft.stale} disabled={busy}
          onChange={event => setDraft({ ...draft, url: event.target.value })} /></label>}
        <Choice label={t('readingSchedule')} value={draft.frequency} disabled={busy || draft.stale}
          items={[{ id: '1440', label: t('readingEveryDay') }, { id: '60', label: t('readingEveryHour') }, { id: 'custom', label: t('readingCustomFrequency') }]}
          onChange={frequency => setDraft({ ...draft, frequency })}/>
        {draft.frequency === 'custom' && <label>{t('readingInterval')}<Input type="number" min={1} step={1} required readOnly={draft.stale} disabled={busy}
          value={draft.customMinutes} onChange={event => setDraft({ ...draft, customMinutes: event.target.value })} /></label>}
        <div className={css.readingFields}>
          <ReadingTime label={t('readingTime', { zone: draft.timeZone })} calendar={t('readingChooseStart')} value={draft.localTime} locked={draft.stale}
            disabled={busy} t={t} onChange={localTime => setDraft({ ...draft, localTime })} />
          <ReadingTime label={t(research ? 'readingEnd' : 'readingOptionalEnd')} calendar={t('readingChooseEnd')} value={draft.endTime} locked={draft.stale}
            disabled={busy} t={t} onChange={endTime => setDraft({ ...draft, endTime })} />
        </div>
        <div className={css.readingAllowance}>
          <label>{t('readingLimit')}<Input type="number" required={!draft.unlimited} min={minimum} step={1}
            value={draft.unlimited ? '' : draft.limit} readOnly={draft.stale} disabled={busy || draft.unlimited} onChange={event => setDraft({ ...draft, limit: event.target.value })} /></label>
          {!research && <label className={css.readingToggle}>
            <input type="checkbox" checked={draft.unlimited} disabled={busy || draft.stale}
              onChange={event => setDraft({ ...draft, unlimited: event.target.checked })} />
            {t('readingUnlimited')}
          </label>}
        </div>
        {research && snapshot.sharingAvailable && <>
          <Choice label={t('researchTiming')} value={draft.timing} disabled={busy || draft.stale}
            items={[{ id: 'private', label: t('researchPrivate') }, { id: 'on-request', label: t('researchAsk') },
              { id: 'after-work', label: t('researchAuto') }]}
            onChange={value => {
              if (value === 'private' || value === 'on-request' || value === 'after-work') setDraft({ ...draft, timing: value })
            }} />
          {draft.timing !== 'private' && <p>{t(snapshot.shareBindingReady === false ? 'readingShareBindingNeeded' : 'researchShareHelp')}</p>}
        </>}
        {!research && snapshot.sharingAvailable && <>
          <Choice label={t('readingShare')} value={draft.proactiveShare ? 'allowed' : 'off'} disabled={busy || draft.stale}
            items={[{ id: 'off', label: t('readingShareOff') }, { id: 'allowed', label: t('readingShareOptIn') }]}
            onChange={value => setDraft({ ...draft, proactiveShare: value === 'allowed' })} />
          {draft.proactiveShare && <p>{t(snapshot.shareBindingReady === false ? 'readingShareBindingNeeded' : 'readingShareHelp')}</p>}
        </>}
        <p>{t(research ? 'researchPermission' : 'readingScope', { name: snapshot.partnerName })}</p>
        {!research && !draft.topic.trim() && !draft.url.trim() && <p>{t('readingDefaultTopic', { topic: DEFAULT_READING_TOPIC })}</p>}
        {!research && snapshot.searchAvailable === false && <p role="status">{t('readingSearchUnavailable')}</p>}
        <div className={css.readingActions}>
          <Button type="submit" disabled={disabled || draft.stale || !snapshot.readerAvailable || (!draft.url.trim() && snapshot.searchAvailable === false)}>
            {t(research ? 'researchSave' : draft.legacy ? 'readingExpand' : draft.intent.action === 'edit' ? 'readingUpdate' : 'readingSave')}
          </Button>
          <Button disabled={busy} onClick={() => { setDraft(undefined); if (!unavailable) setMessage(undefined) }}>
            {t(draft.stale ? 'readingCloseDraft' : 'readingCancel')}
          </Button>
        </div>
      </form> : revoke ? <div className={css.readingForm}>
        <strong>{t(research ? 'researchRevoke' : 'readingRevokeConfirm')}</strong><p>{t('readingRevokeHint')}</p>
        <div className={css.readingActions}>
          <Button disabled={disabled} onClick={() => void change(revoke)}>{t('readingRevoke')}</Button>
          <Button disabled={busy} onClick={() => setRevoke(undefined)}>{t('readingCancel')}</Button>
        </div>
      </div> : <div className={css.readingActions}>
        {(!research || (!canEdit && !sharePending && !review)) &&
          <Button disabled={disabled || !snapshot.readerAvailable || (canEdit && spent)}
            onClick={() => { setDraft(newDraft(snapshot)); setMessage(undefined) }}>
            {t(research ? 'researchCreate' : canEdit ? 'readingEdit' : 'readingCreate')}</Button>}
        {activity && (canEdit || sharePending) && <>
          <Button disabled={disabled || (activity.state === 'paused' && !snapshot.readerAvailable)}
            onClick={() => void change(startChange(snapshot, activity.state === 'paused' ? 'resume' : 'pause'))}>{t(activity.state === 'paused' ? 'readingResume' : 'readingPause')}</Button>
          <Button disabled={disabled} onClick={() => setRevoke(startChange(snapshot, 'revoke'))}>{t('readingRevoke')}</Button>
        </>}
      </div>}
    </>}
    {message && (unavailable || !draft?.stale) && <p className={css.notice}
      role={message === 'readingReviewVerified' || message === 'readingReviewEnded' || message === 'readingShareSaved' ? 'status' : 'alert'}>{t(message)}</p>}
    {research && snapshot && !draft && !unavailable && <ResearchResults snapshot={snapshot} t={t} />}
  </article>
}
