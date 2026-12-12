/** Manual, workspace-scoped entry for starting and reopening a goal. */
import { useEffect, useState, type FormEvent } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { Mission, MissionChange, MissionDirectory, MissionNotes, MissionReply } from '../mission-types.ts'
import type { UsageReport } from '../usage-types.ts'
import { Button, Choice, Input, TextArea } from './AevoraControls.tsx'
import type { AevoraControlKey } from './locales.ts'
import css from './Mission.module.css'

/** Owner actions for the directory and its original chat card. */
export interface MissionApi {
  list(): Promise<MissionDirectory | null>
  read(id: SessionId): Promise<Mission | null>
  change(change: MissionChange): Promise<MissionReply>
  usage(id: SessionId, signal: AbortSignal): Promise<UsageReport | null>
  open(id: SessionId): void
}

/** Locale binding shared by both entries. */
export type MissionLabel = (key: AevoraControlKey, params?: Record<string, string>) => string

export const phases = { open: 'missionOpen', paused: 'missionPaused', completed: 'missionCompleted', cancelled: 'missionCancelled' } as const
export const errors = { conflict: 'missionConflict', uncertain: 'missionUncertain', invalid: 'missionInvalidPlan', unavailable: 'missionUnavailable' } as const

/** @param form - Owner-edited fields. @returns Only local handoff notes, never request content. */
export function readNotes(form: FormData): MissionNotes {
  return { progress: String(form.get('progress')), dependencies: String(form.get('dependencies')), next: String(form.get('next')) }
}

/** @param props - Last confirmed values and labels. @returns Private fields for the next visit. */
export function NoteFields({ notes, t }: { notes?: MissionNotes; t: MissionLabel }) {
  return <>
    <small>{t('missionPrivate')}</small>
    <div className={css.columns}>
      <label>{t('missionProgress')}<TextArea name="progress" rows={2} maxLength={2000} defaultValue={notes?.progress} /></label>
      <label>{t('missionDependencies')}<TextArea name="dependencies" rows={2} maxLength={2000} defaultValue={notes?.dependencies} /></label>
    </div>
    <label>{t('missionNext')}<Input required name="next" maxLength={1500} defaultValue={notes?.next} /></label>
  </>
}

function brief(form: FormData, role: string) {
  return { instruction: String(form.get(role)), tokens: Number(form.get(role + '-tokens')), seconds: Number(form.get(role + '-seconds')) }
}

/** @param props - Profile workspace controls. @returns Tasks linked by id and an explicit local creation form. */
export function MissionList({ api, t }: { api: MissionApi; t: MissionLabel }) {
  const [data, setData] = useState<MissionDirectory | null>()
  const [workspace, setWorkspace] = useState('')
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<AevoraControlKey>()
  const [request, reload] = useState(0)
  useEffect(() => {
    let live = true
    void api.list().then(next => { if (live) setData(next) }, () => { if (live) setData(null) })
    return () => { live = false }
  }, [api, request])
  const selected = workspace || data?.workspaces[0]?.id || ''
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    setError(undefined)
    setBusy(true)
    try {
      const response = await api.change({ action: 'create', workspace: selected, plan: {
        ...readNotes(values), title: String(values.get('title')), criteria: String(values.get('criteria')),
        sources: String(values.get('sources')).split(/\r?\n/u).map(row => row.trim()).filter(Boolean),
        organize: brief(values, 'organize'), review: brief(values, 'review'),
      } })
      if (response.kind !== 'ok') { setError(errors[response.kind]); return }
      setEditing(false)
      reload(n => n + 1)
      if (response.task) api.open(response.task.sessionId)
    } catch (failure) {
      setError('missionUncertain')
    } finally { setBusy(false) }
  }
  return <section className={css.card} data-mission-list="">
    <header className={css.row}>
      <h3>{t('missionTitle')}</h3>
      {!editing && <Button disabled={!data?.workspaces.length} onClick={() => { setError(undefined); setEditing(true) }}>{t('missionNew')}</Button>}
      {!editing && <Button onClick={() => reload(n => n + 1)}>{t('refresh')}</Button>}
    </header>
    {data === null && <p role="alert">{t('missionUnavailable')}</p>}
    {!editing && <>
      <p>{t('missionEditHint')}</p>
      {data?.tasks.map(task => <div className={css.row} key={task.id}>
        <strong>{task.title}</strong><small>{t(phases[task.phase])} · {task.sessionId.slice(-8)}</small>
        <Button onClick={() => api.open(task.sessionId)}>{t('missionOriginal')}</Button>
      </div>)}
    </>}
    {editing && data && <form className={css.stack} onSubmit={create} noValidate>
      <Choice label={t('missionWorkspace')} value={selected} items={data.workspaces.map(w => ({ id: w.id, label: w.title }))} onChange={setWorkspace} disabled={busy} />
      <fieldset className={css.stack} disabled={busy}>
        <label>{t('missionName')}<Input name="title" maxLength={40} required /></label>
        <label>{t('missionCriteria')}<Input name="criteria" maxLength={1500} required /></label>
        <NoteFields t={t} />
        <p className={css.notice}>{t('missionScope')}</p>
        <label>{t('missionSources')}<TextArea name="sources" rows={5} required /></label>
        <div className={css.columns}>
          {(['organize', 'review'] as const).map(role => <section className={css.step} key={role} data-mission-brief={role}>
            <h4>{t(role === 'organize' ? 'missionOrganize' : 'missionReview')}</h4>
            <label>{t('missionInstruction')}<TextArea name={role} required maxLength={1500} rows={3}
              defaultValue={t(role === 'organize' ? 'missionDefaultOrganize' : 'missionDefaultReview')} /></label>
            <div className={css.limits}>
              <label>{t('missionTokens')}<Input type="number" name={role + '-tokens'} min={256} max={8192} defaultValue={2048} required /></label>
              <label>{t('missionSeconds')}<Input type="number" name={role + '-seconds'} min={5} max={600} defaultValue={120} required /></label>
            </div>
          </section>)}
        </div>
      </fieldset>
      <div className={css.row}>
        <Button type="submit" disabled={busy}>{t('missionCreate')}</Button>
        <Button disabled={busy} onClick={() => { setEditing(false); setError(undefined) }}>{t('readingCancel')}</Button>
      </div>
    </form>}
    {error && <p role="alert">{t(error)}</p>}
  </section>
}
