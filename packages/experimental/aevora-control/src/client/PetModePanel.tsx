/** Preview the exact notification edits and stops before changing companion modes. */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { ReadingActivitySnapshot } from '../reading-activity-types.ts'
import { Button, Switch } from './AevoraControls.tsx'
import type { AevoraControlKey } from './locales.ts'
import { petChanges, petModes, petPlan, petPreferences, type PetControls, type PetMode, type PetPreferences } from './pet-modes.ts'
import type { DesktopPetSettings } from './pet-session.ts'
import type { ReadingActivityApi } from './ReadingActivityPanel.tsx'
import { SettingsChoice } from './SettingsChoice.tsx'
import css from './PetModePanel.module.css'

type Label = (key: AevoraControlKey, params?: Record<string, string>) => string
const modes = {
  quiet: ['petModeQuiet', 'petModeQuietHint'], focus: ['petModeFocus', 'petModeFocusHint'],
  daily: ['petModeDaily', 'petModeDailyHint'], voice: ['petModeVoice', 'petModeVoiceHint'],
  explore: ['petModeExplore', 'petModeExploreHint'], rest: ['petModeRest', 'petModeRestHint'],
} as const
const textLabels = { all: 'petTextAll', results: 'petTextResults', off: 'petTextOff' } as const
const readingLabels = { active: 'readingActive', paused: 'readingPaused', completed: 'readingCompleted', revoked: 'readingRevoked' } as const

function useSchedule(api: ReadingActivityApi | undefined) {
  const [generation, reload] = useState(0)
  const [result, set] = useState<{ api: ReadingActivityApi; generation: number; value: ReadingActivitySnapshot | null }>()
  useEffect(() => {
    if (!api) return
    let live = true
    const update = (value: ReadingActivitySnapshot | null) => { if (live) set({ api, generation, value }) }
    void api.read().then(update, () => update(null))
    return () => { live = false }
  }, [api, generation])
  return { snapshot: result && result.api === api && result.generation === generation ? result.value : undefined,
    refresh: () => reload(n => n + 1) }
}

/** @param props - Current Profile, live pet and the selected companion's reading controls. @returns Mode previews and individual controls. */
export function PetModePanel({ form, controls, reading, readingEnabled, schedule, t }: {
  form: ConfigForm<DesktopPetSettings>; controls: PetControls; reading: ReadingActivityApi | undefined
  readingEnabled: boolean; schedule: () => void; t: Label
}) {
  const settings = useSyncExternalStore(listener => form.subscribe(listener), () => form.getSnapshot())
  const live = useSyncExternalStore(controls.devices.subscribe, controls.devices.getSnapshot)
  const { snapshot, refresh } = useSchedule(reading)
  const [mode, choose] = useState<PetMode>()
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [message, report] = useState<'petModeApplied' | 'petSaveFailed' | 'petPauseUnknown' | 'petModeStale'>()
  if (settings.status !== 'ready' || !settings.value?.petEnabled) return null
  const current = petPreferences(settings.value)
  const disabled = busy || live.saving || live.stopping || !settings.writable
  const plan = mode && petPlan(mode)
  const pause = plan?.pause && snapshot?.activity?.state === 'active' ? snapshot.activity : undefined
  const waiting = plan?.pause && readingEnabled && !snapshot
  const next = { ...current, ...plan?.changes }
  const describe = (value: PetPreferences[keyof PetPreferences]) =>
    t(typeof value === 'boolean' ? value ? 'enabled' : 'disabled' : textLabels[value])
  const edits = petChanges(current, next).map(key => t('petChange', {
    name: t(key), before: describe(current[key]), after: describe(next[key]),
  }))
  if (plan?.stop && (live.active || live.unconfirmed)) edits.push(t('petReviewVoice'))
  if (pause && snapshot) edits.push(t('petReviewPause', { name: snapshot.partnerName }))

  async function save(changes: Partial<PetPreferences>, applyMode = false) {
    if (pending.current || disabled) return
    if (settings.revision === undefined || settings.revision !== form.getSnapshot().revision || controls.devices.getSnapshot() !== live) {
      report('petModeStale')
      return
    }
    pending.current = true
    setBusy(true)
    report(undefined)
    try {
      if (!await controls.apply(changes, settings.revision, !!(applyMode && plan?.stop), live.windowId)) {
        report('petSaveFailed')
        return
      }
      if (applyMode && plan?.pause && reading && snapshot) {
        try {
          if (pause) {
            const result = await reading.change({ action: 'pause', sessionId: snapshot.sessionId, expectedRevision: pause.revision })
            if (result.kind !== 'ok' || result.snapshot.sessionId !== snapshot.sessionId
              || result.snapshot.activity?.id !== pause.id || result.snapshot.activity.state === 'active') {
              report('petPauseUnknown')
              return
            }
          } else {
            const latest = await reading.read()
            if (latest.sessionId !== snapshot.sessionId || latest.activity?.state === 'active') {
              report('petPauseUnknown')
              return
            }
          }
        } catch (_error) {
          report('petPauseUnknown')
          return
        } finally { refresh() }
      }
      if (applyMode) report('petModeApplied')
      choose(undefined)
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  const device = (key: 'microphone' | 'speaker', label: AevoraControlKey) =>
    <div className={css.device}><span>{t(label)}</span>
      <Switch label={t(label)} checked={live[key]} disabled={!live.ready || live.stopping || (!live[key] && (!live.canEnable || live.unconfirmed))}
        onChange={enabled => { if (live.windowId !== undefined) controls.device(live.windowId, key, enabled) }} />
    </div>
  const readingSummary = !readingEnabled ? t('petReadingOff') : !reading || snapshot === null ? t('readingUnavailable')
    : !snapshot ? t('petReadingPending') : snapshot.partnerName + ' · ' + t(snapshot.activity ? readingLabels[snapshot.activity.state] : 'petReadingNone')
  return <section className={css.panel} data-pet-modes="" aria-label={t('petModes')}>
    <div className={css.heading}>
      <h3>{t('petModes')}</h3>
      <Button disabled={disabled} onClick={() => { choose('quiet'); report(undefined) }}>{t('petOnlyText')}</Button>
    </div>
    <div className={css.modes} role="group" aria-label={t('petModes')}>
      {petModes.map(key => <Button key={key} aria-pressed={mode === key} disabled={disabled}
        onClick={() => { choose(mode === key ? undefined : key); report(undefined) }}>{t(modes[key][0])}</Button>)}
    </div>
    {plan && mode && <div className={css.preview} data-pet-preview={mode}>
      <strong>{t(modes[mode][0])}</strong>
      <p>{t(modes[mode][1])}</p>
      {edits.length > 0 && <><span>{t('petModePreview')}</span><ul>{edits.map(edit => <li key={edit}>{edit}</li>)}</ul></>}
      {(waiting || mode === 'explore') && <p>{readingSummary}</p>}
      {mode === 'explore' && reading && <Button disabled={busy} onClick={schedule}>{t('petManageReading')}</Button>}
      {!waiting && !edits.length && <p>{t('petModeSame')}</p>}
      {edits.length > 0 && <Button disabled={disabled || !!waiting} onClick={() => void save(plan.changes, true)}>{t('petModeApply')}</Button>}
    </div>}
    <p className={css.hint}>{t('petNoVoiceStart')}</p>
    {message && <p role={message === 'petModeApplied' ? 'status' : 'alert'}>{t(message)}</p>}
    <div className={css.row}>
      <div><h4>{t('petVoiceControls')}</h4><p className={css.hint}>{t(live.stopping ? 'petVoiceStopping'
        : live.ready ? 'petVoiceActive' : 'petVoiceIdle')}</p></div>
      {(live.active || live.unconfirmed) && live.windowId !== undefined && <Button disabled={live.stopping}
        onClick={() => { if (live.windowId !== undefined) controls.end(live.windowId) }}>{t(live.unconfirmed ? 'petStopRetry' : 'petStopVoice')}</Button>}
    </div>
    {live.unconfirmed && <p role="alert">{t('petStopUnknown')}</p>}
    <div className={css.devices}>{device('microphone', 'petMicrophone')}{device('speaker', 'petSpeaker')}</div>
    <div className={css.row}>
      <SettingsChoice label={t('petText')} value={current.petText} disabled={disabled}
        items={(['all', 'results', 'off'] as const).map(id => ({ id, label: t(textLabels[id]) }))}
        onChange={key => void save({ petText: key === 'off' || key === 'results' ? key : 'all' })} />
    </div>
    {(['petAnnouncements', 'petProactive'] as const).map(key => <div className={css.row} key={key}>
      <div><h4>{t(key)}</h4><p className={css.hint}>{t(key === 'petAnnouncements' ? 'petSpeechHint' : 'petProactiveHint')}</p></div>
      <Switch label={t(key)} checked={current[key]} disabled={disabled} onChange={enabled => void save({ [key]: enabled })} />
    </div>)}
    <div className={css.row}>
      <div><h4>{t('petBackground')}</h4><p className={css.hint}>{readingSummary}</p></div>
      {reading && <div className={css.actions}>
        <Button disabled={busy} onClick={refresh}>{t('refresh')}</Button>
        <Button disabled={busy} onClick={schedule}>{t('petManageReading')}</Button>
      </div>}
    </div>
  </section>
}
