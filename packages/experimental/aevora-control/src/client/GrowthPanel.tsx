/** Review saved methods and reserve one ordinary chat turn. */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { GrowthAction, GrowthChange, GrowthRating, GrowthRecord, GrowthResult, GrowthSnapshot, GrowthVersion } from '../growth-types.ts'
import { Button, Choice, TextArea } from './AevoraControls.tsx'
import type { AevoraControlKey } from './locales.ts'
import css from './GrowthPanel.module.css'

/** Profile owner operations. Selecting a chat or opening a source sends no messages. */
export interface GrowthApi {
  read(): Promise<GrowthSnapshot | null>
  change(change: GrowthChange, signal: AbortSignal): Promise<GrowthResult>
  title(id: SessionId): string | undefined
  open(id: SessionId): void
}

type Label = (key: AevoraControlKey, params?: Record<string, string>) => string
type Props = { api: GrowthApi; t: Label }
type Details = Props & {
  snapshot: GrowthSnapshot
  item: GrowthVersion
  busy: boolean
  save: (action: GrowthAction) => void
}
const status = { adopted: 'growthAdopted', candidate: 'growthCandidate', paused: 'growthPaused', previous: 'growthPrevious' } as const
const ratings = {
  better: 'growthBetter', same: 'growthSame', worse: 'growthWorse', insufficient: 'growthInsufficient',
  missed: 'growthMissed', misapplied: 'growthMisapplied', corrected: 'growthCorrected',
} as const satisfies Record<GrowthRating, AevoraControlKey>
const events = {
  included: 'growthIncluded', unmatched: 'growthUnmatched', exception: 'growthException', unconfirmed: 'growthUnconfirmed',
  adopt: 'growthAdopted', pause: 'growthPaused',
} as const
const notices = { busy: 'growthBusy', stale: 'growthStale', unavailable: 'growthDenied', failed: 'growthFailed' } as const
const keyOf = (item: GrowthVersion) => item.method + '-' + item.version
const versionName = (item: GrowthVersion, t: Label) => t('growthVersion', { name: item.title, version: String(item.version) })

function Comparison({ item, t }: Pick<Details, 'item' | 't'>) {
  const latest = item.history.findLast(row => row.kind === 'rate' && row.rating)
  return <section className={css.group} data-growth-compare={latest ? item.method : 'none'}>
    <h4>{t('growthCompare')}</h4>
    {latest ? <div className={css.record}>
      <strong>{eventLabel(latest, t)}</strong>
      {latest.note && <p>{latest.note}</p>}
    </div> : <p className={css.hint}>{t('growthNoCase')}</p>}
  </section>
}

function Sources({ item, t, api, snapshot }: Details) {
  const [show, setShow] = useState(false)
  const origin = item.origin
  return <>
    <Button aria-expanded={show} onClick={() => setShow(!show)}>{t(show ? 'growthHide' : 'growthShow')}</Button>
    {show && <section className={css.sources}>
      <ol>{item.steps.map((step, index) => <li key={index}>{step}</li>)}</ol>
      <h4>{t('growthOrigin')}</h4>
      {!origin && <p>{t('growthBuiltin')}</p>}
      {origin && <>
        <p>{t('growthDraftSource', { events: origin.evidence.map(n => '#' + n).join(' · '), request: String(origin.request) })}</p>
        {snapshot.sessions.includes(origin.sessionId)
          ? <Button onClick={() => api.open(origin.sessionId)}>{t('growthSourceChat')}</Button> : <small>{t('growthMissingChat')}</small>}
      </>}
    </section>}
  </>
}

function chatName({ api, t, snapshot }: Details, id: SessionId) {
  if (!snapshot.sessions.includes(id)) return t('growthMissingChat')
  const name = api.title(id)?.trim()
  if (!name || snapshot.sessions.some(other => other !== id && api.title(other)?.trim() === name)) {
    return (name || t('growthUntitled')) + ' · ' + id.slice(-6)
  }
  return name
}

const choices = {
  trial: ['growthTrial', 'growthTrialInfo', 'growthConfirmTrial'],
  rate: ['growthRate', 'growthRateInfo', 'growthConfirmRate'],
  adopt: ['growthAdopt', 'growthAdoptInfo', 'growthConfirmAdopt'],
  pause: ['growthPause', 'growthPauseInfo', 'growthConfirmPause'],
} as const
type ChoiceKind = keyof typeof choices

function Review({ details, mode, close }: { details: Details; mode: ChoiceKind; close: () => void }) {
  const { t, item, snapshot, busy, save } = details
  const [note, setNote] = useState('')
  const [chat, setChat] = useState('')
  const [rating, setRating] = useState<GrowthRating>()
  const available = snapshot.sessions.filter(id => !snapshot.trials.some(trial => trial.sessionId === id))
  const sessionId = available.find(id => id === chat)
  const action: GrowthAction | undefined = mode === 'trial' ? sessionId && { kind: mode, sessionId }
    : mode === 'rate' ? rating && { kind: mode, rating, note } : { kind: mode, note }
  return <section className={css.review} data-growth-review={mode}>
    <strong>{versionName(item, t)}</strong>
    <p>{t(choices[mode][1])}</p>
    {mode === 'trial' ? available.length ? <Choice label={t('growthChat')} value={chat} disabled={busy}
      items={[{ id: '', label: t('growthChoose') }, ...available.map(id => ({ id, label: chatName(details, id) }))]} onChange={setChat} />
      : <p>{t('growthNoChat')}</p> : <>
      {mode === 'rate' && <Choice label={t('growthRating')} value={rating ?? ''} disabled={busy}
        items={[{ id: '', label: t('growthChoose') }, ...Object.entries(ratings).map(([id, label]) => ({ id, label: t(label) }))]}
        onChange={id => setRating((Object.keys(ratings) as GrowthRating[]).find(key => key === id))} />}
      <label>{t(mode === 'rate' ? 'growthNote' : 'growthReason')}
        <TextArea rows={2} value={note} disabled={busy} onChange={event => setNote(event.currentTarget.value)} />
      </label>
    </>}
    <div className={css.actions}>
      <Button disabled={busy || !action} onClick={() => { if (action) save(action) }}>{t(choices[mode][2])}</Button>
      <Button disabled={busy} onClick={close}>{t('growthBack')}</Button>
    </div>
  </section>
}

function Actions(props: Details) {
  const { item, snapshot, t, api, busy, save } = props
  const [mode, setMode] = useState<ChoiceKind>()
  if (item.status === 'previous') return <p className={css.hint}>{t('growthReadOnly')}</p>
  const allowed: ChoiceKind[] = item.status === 'adopted' ? ['pause', 'rate']
    : item.method === 'research' ? ['trial', 'rate', 'adopt'] : ['trial', 'rate']
  return <>
    {snapshot.trials.filter(r => r.method === item.method && r.version === item.version).map(({ sessionId, token }) =>
      <div className={css.review} key={token}>
        <strong>{t('growthWaiting', { name: chatName(props, sessionId) })}</strong>
        <div className={css.actions}>
          <Button disabled={busy} onClick={() => api.open(sessionId)}>{t('growthOpen')}</Button>
          <Button disabled={busy} onClick={() => save({ kind: 'cancel', sessionId, token })}>{t('growthCancelTrial')}</Button>
        </div>
      </div>)}
    {mode ? <Review details={props} mode={mode} close={() => setMode(undefined)} /> : <div className={css.actions}>
      {allowed.map(kind => <Button disabled={busy} key={kind} onClick={() => setMode(kind)}>
        {t(kind === 'adopt' && item.status === 'paused' ? 'growthRestore' : choices[kind][0])}
      </Button>)}
    </div>}
  </>
}

function eventLabel(row: GrowthRecord, t: Label) {
  return row.kind === 'rate' ? t(row.rating ? ratings[row.rating] : 'growthRate') : t(events[row.kind])
}

function History(props: Details) {
  const { item, t } = props
  return <section data-growth-history="" className={css.group}>
    <h4>{t('growthHistory')}</h4>
    {!item.history.length && <p className={css.hint}>{t('growthEmpty')}</p>}
    {item.history.toReversed().map((row, index) => <div key={item.history.length - index} className={css.record}>
      <div className={css.row}>
        <strong>{eventLabel(row, t)}</strong>
        <time dateTime={new Date(row.at).toISOString()}>{new Date(row.at).toLocaleString()}</time>
      </div>
      {row.sessionId && row.turn !== undefined && <small>{t('growthTurn', {
        name: chatName(props, row.sessionId), turn: String(row.turn),
      })}</small>}
      {row.note && <p>{row.note}</p>}
    </div>)}
  </section>
}

/**
 * @param props - Current Profile service and the companion page dictionary.
 * @returns The owner's recorded versions, ratings and explicit actions.
 */
export function GrowthPanel({ api, t }: Props) {
  const [snapshot, setSnapshot] = useState<GrowthSnapshot>()
  const [selected, select] = useState<string>()
  const [busy, setBusy] = useState(true)
  const [notice, setNotice] = useState<AevoraControlKey>()
  const [error, setError] = useState<AevoraControlKey>()
  const [epoch, setEpoch] = useState(0)
  const operation = useRef<AbortController | undefined>(undefined)
  const refresh = useCallback(async (change?: GrowthChange) => {
    if (operation.current) return
    const controller = new AbortController()
    operation.current = controller
    const signal = controller.signal
    setBusy(true)
    setNotice(undefined)
    setError(undefined)
    try {
      const result = change && await api.change(change, signal)
      if (signal.aborted) return
      const data = await api.read()
      if (signal.aborted) return
      setSnapshot(data ?? undefined)
      setEpoch(value => value + 1)
      if (!data) setError(change ? 'growthFailed' : 'growthUnavailable')
      else if (result === 'saved') setNotice(change?.action.kind === 'trial' ? 'growthReserved'
        : change?.action.kind === 'cancel' ? 'growthCancelled' : 'growthSaved')
      else if (result) setError(notices[result])
    } catch {
      if (!signal.aborted) {
        setSnapshot(undefined)
        setError(change ? 'growthFailed' : 'growthUnavailable')
      }
    } finally {
      if (!signal.aborted) {
        operation.current = undefined
        setBusy(false)
      }
    }
  }, [api])
  useEffect(() => {
    setSnapshot(undefined)
    void refresh()
    return () => { operation.current?.abort(); operation.current = undefined }
  }, [refresh])

  const item = snapshot?.methods.find(method => keyOf(method) === selected) ?? snapshot?.methods[0]
  const details = snapshot && item && {
    api, t, item, snapshot, busy, save: (action: GrowthAction) => {
      const { method, version, revision } = item
      void refresh({ method, version, revision, action })
    },
  }
  return <article className={css.panel} aria-busy={busy} data-growth="">
    <div className={css.row}>
      <h3>{t('growthTitle')}</h3>
      <Button disabled={busy} onClick={() => void refresh()}>{t('growthRefresh')}</Button>
    </div>
    {!snapshot && busy && <p role="status">{t('growthLoading')}</p>}
    {error && <p role="alert">{t(error)}</p>}
    {snapshot?.unsavedTrial && <p role="alert">{t('growthWarning')}</p>}
    {snapshot && item && details && <>
      <div className={css.methods}>
        {snapshot.methods.map(method => <Button key={keyOf(method)} data-growth-method={method.method} data-growth-status={method.status}
          aria-pressed={method === item} disabled={busy} onClick={() => { select(keyOf(method)); setNotice(undefined); setError(undefined) }}>
          <span>{t('growthVersion', { name: t(method.method === 'research' ? 'growthResearch' : 'growthWork'), version: String(method.version) })}</span>
          <small>{t(status[method.status])}</small>
        </Button>)}
      </div>
      <div key={keyOf(item)} className={css.group}>
        <h4>{versionName(item, t)}</h4>
        <dl><dt>{t('growthScope')}</dt><dd>{item.scope}</dd><dt>{t('growthExceptions')}</dt><dd>{item.exceptions}</dd></dl>
        <Sources {...details} />
        <Comparison item={item} t={t} />
        {notice && <p role="status">{t(notice)}</p>}
        <Actions key={epoch} {...details} />
        <History {...details} />
      </div>
    </>}
  </article>
}
