/** Companion activities and external accounts in the main workspace. */
import { useId, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import { Button, SegmentedTabs, StateDot, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { AevoraControlKey } from './locales.ts'
import type { DesktopPetSettings } from './pet-session.ts'
import { SettingsChoice } from './SettingsChoice.tsx'
import { ExternalObservationPanel, type ExternalObservationPanelApi } from './ExternalObservationPanel.tsx'
import { QqSocialPanel, type QqSocialApi } from './QqSocialPanel.tsx'
import { ReadingActivityPanel, type ReadingActivityApi } from './ReadingActivityPanel.tsx'
import css from './AevoraPluginsTab.module.css'
import diaryCss from './CompanionDiary.module.css'

const subscribeNone = () => () => {}
function useCapability(form: ConfigForm<DesktopPetSettings> | undefined, field: 'diaryEnabled' | 'readingEnabled' | 'qqEnabled') {
  return useSyncExternalStore(form ? listener => form.subscribe(listener) : subscribeNone,
    () => form?.getSnapshot().value?.[field] !== false)
}

type Label = (key: AevoraControlKey, params?: Record<string, string>) => string

/** Settings available from the mounted companion Remote services. */
export interface AevoraPanelApis {
  qqSocial?: QqSocialApi
  readingActivity?: ReadingActivityApi
}

/** Companion tools available on the current device and Profile. */
export interface CompanionTools {
  openQqSession?: (id: string) => void
  panelApis: ObservableSnapshot<Readonly<AevoraPanelApis>>
  observationEnabled: ObservableSnapshot<boolean>
  petSettings?: ConfigForm<DesktopPetSettings> | undefined
  openDesktopPet?: (() => Promise<boolean>) | undefined
  petLabels?: { show: string; unavailable: string }
  observation?: ExternalObservationPanelApi | undefined
}

function PetSettings({ form, open, t, labels }: {
  readonly form: ConfigForm<DesktopPetSettings>
  readonly open: () => Promise<boolean>
  readonly labels: NonNullable<CompanionTools['petLabels']>
  readonly t: Label
}): ReactNode {
  const settings = useSyncExternalStore(listener => form.subscribe(listener), () => form.getSnapshot())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<'petSaveFailed' | 'aevora.companion.unavailable'>()
  const enabled = settings.status === 'ready' && settings.value?.petEnabled === true
  const editable = settings.status === 'ready' && settings.writable && !busy
  const change = (key: 'petEnabled' | 'petCompletion', value: boolean | DesktopPetSettings['petCompletion']): void => {
    setBusy(true)
    setError(undefined)
    void form.set(key, value).then((saved) => { if (!saved) setError('petSaveFailed') },
      () => { setError('petSaveFailed') }).finally(() => { setBusy(false) })
  }

  return <article className={css.card} aria-busy={busy || settings.status === 'loading'}>
    <div className={css.cardCopy}>
      <div className={css.cardTitle}>
        <StateDot state={enabled ? 'done' : 'idle'} />
        <h3>{t('petTitle')}</h3>
      </div>
      <p>{t('petDescription')}</p>
      {enabled && <SettingsChoice label={t('petNotification')} value={settings.value?.petCompletion ?? 'visible'} disabled={!editable}
        items={[{ id: 'visible', label: t('petVisible') }, { id: 'spoken', label: t('petSpoken') }]}
        onChange={key => change('petCompletion', key === 'spoken' ? 'spoken' : 'visible')} />}
      {error === undefined ? null : <p className={css.notice} role="alert">{error === 'petSaveFailed' ? t(error) : labels.unavailable}</p>}
    </div>
    <div className={css.headingActions}>
      {enabled ? <Button variant="outline" size="sm" disabled={busy} onClick={() => {
        setBusy(true)
        setError(undefined)
        void open().then((opened) => { if (!opened) setError('aevora.companion.unavailable') },
          () => { setError('aevora.companion.unavailable') }).finally(() => { setBusy(false) })
      }}>{labels.show}</Button> : null}
      <Switch checked={enabled} label={t('toggle', { name: t('petTitle') })} disabled={!editable}
        onChange={(value) => { change('petEnabled', value) }} />
    </div>
  </article>
}

/** Render diary entries, desktop preferences and external connections in the companion workspace. */
export function CompanionHome({ t, tools, children }: { t: Label; tools: CompanionTools; children: ReactNode }) {
  const [tab, select] = useState<'diary' | 'desktop' | 'connections'>('diary')
  const [reviewingQq, setReviewingQq] = useState(false)
  const [readingOpen, setReadingOpen] = useState(false)
  const [observationOpen, setObservationOpen] = useState(false)
  const panels = useSyncExternalStore(tools.panelApis.subscribe, tools.panelApis.getSnapshot)
  const observationEnabled = useSyncExternalStore(tools.observationEnabled.subscribe, tools.observationEnabled.getSnapshot)
  const diaryEnabled = useCapability(tools.petSettings, 'diaryEnabled')
  const readingEnabled = useCapability(tools.petSettings, 'readingEnabled')
  const qqEnabled = useCapability(tools.petSettings, 'qqEnabled')
  const id = useId()
  const items = [
    { value: 'diary', label: t('diaryTitle'), id: id + '-diary', panelId: id + '-diary-panel' },
    { value: 'desktop', label: t('petTitle'), id: id + '-desktop', panelId: id + '-desktop-panel' },
    { value: 'connections', label: t('externalConnections'), id: id + '-connections', panelId: id + '-connections-panel' },
  ] as const
  return <main className={diaryCss.library} data-companion-page={tab}><div className={diaryCss.libraryContent}>
    {!reviewingQq && <><h1>{t('diaryNav')}</h1>
    <SegmentedTabs items={items} value={tab} onChange={select} label={t('diaryNav')} className={css.pageTabs} /></>}
    <section role={reviewingQq ? undefined : 'tabpanel'} id={id + '-' + tab + '-panel'} aria-labelledby={reviewingQq ? undefined : id + '-' + tab} className={css.pageBody}>
      {tab === 'diary' ? <>
        {readingEnabled && panels.readingActivity && <details className={css.disclosure} open={readingOpen} onToggle={event => setReadingOpen(event.currentTarget.open)}>
          <summary>{t('readingTitle')}</summary>
          {readingOpen && <ReadingActivityPanel api={panels.readingActivity} t={t} />}
        </details>}
        {diaryEnabled ? children : <p>{t('diaryOff')}</p>}
      </> : tab === 'desktop' ? <>
        {tools.petSettings && tools.openDesktopPet && tools.petLabels
          ? <PetSettings form={tools.petSettings} open={tools.openDesktopPet} t={t} labels={tools.petLabels} />
          : <p>{t('desktopOnly')}</p>}
        {tools.observation && observationEnabled && <details className={css.disclosure} open={observationOpen} onToggle={event => setObservationOpen(event.currentTarget.open)}>
          <summary>{t('observationFeatureTitle')}</summary>
          {observationOpen && <ExternalObservationPanel api={tools.observation} t={t} />}
        </details>}
      </> : !qqEnabled ? <p role="status">{t('qqOffInPlugins')}</p>
        : panels.qqSocial ? <QqSocialPanel api={panels.qqSocial} onReview={setReviewingQq} t={t} openSession={tools.openQqSession} /> : <p role="status">{t('qqUnavailable')}</p>}
    </section>
  </div></main>
}
