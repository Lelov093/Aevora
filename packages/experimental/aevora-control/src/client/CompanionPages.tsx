/** Companion activities and external accounts in the main workspace. */
import { useId, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import { Button, Switch } from './AevoraControls.tsx'
import type { AevoraControlKey } from './locales.ts'
import { GrowthPanel, type GrowthApi } from './GrowthPanel.tsx'
import { UsagePanel } from './UsagePanel.tsx'
import type { UsageApi } from './usage-api.ts'
import type { MissionApi } from './MissionDirectory.tsx'
import { PetModePanel } from './PetModePanel.tsx'
import type { PetControls } from './pet-modes.ts'
import type { DesktopPetSettings } from './pet-session.ts'
import { SettingsChoice } from './SettingsChoice.tsx'
import { ExternalObservationPanel, type ExternalObservationPanelApi } from './ExternalObservationPanel.tsx'
import { QqSocialPanel, type QqSocialApi } from './QqSocialPanel.tsx'
import { CompanionActivityPanel, type CompanionActivityApi } from './CompanionActivityPanel.tsx'
import { ReadingInbox, useReadingInbox } from './ReadingInbox.tsx'
import type { ReadingInboxApi } from './discovery-navigation.ts'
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
  readingInbox?: ReadingInboxApi
  activity?: CompanionActivityApi
  growth?: GrowthApi
  usage?: UsageApi
  missions?: MissionApi
  petControls?: PetControls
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

  return <article className={css.card + ' ' + css.petCard} aria-busy={busy || settings.status === 'loading'}>
    <div className={css.cardCopy}>
      <div className={css.cardTitle}>
        <span className={css.featureState} data-enabled={enabled} aria-hidden="true" />
        <h3>{t('petTitle')}</h3>
      </div>
      <p>{t('petDescription')}</p>
      {enabled && <SettingsChoice label={t('petNotification')} value={settings.value?.petCompletion ?? 'visible'} disabled={!editable}
        items={[{ id: 'visible', label: t('petVisible') }, { id: 'spoken', label: t('petSpoken') }]}
        onChange={key => change('petCompletion', key === 'spoken' ? 'spoken' : 'visible')} />}
      {error === undefined ? null : <p className={css.notice} role="alert">{error === 'petSaveFailed' ? t(error) : labels.unavailable}</p>}
    </div>
    <div className={css.headingActions}>
      {enabled ? <Button disabled={busy} onClick={() => {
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
  const [chosen, select] = useState<'diary' | 'activity' | 'inbox' | 'growth' | 'usage' | 'desktop' | 'connections'>('diary')
  const [reviewingQq, setReviewingQq] = useState(false)
  const [readingOpen, setReadingOpen] = useState(false)
  const [researchOpen, setResearchOpen] = useState(false)
  const [observationOpen, setObservationOpen] = useState(false)
  const panels = useSyncExternalStore(tools.panelApis.subscribe, tools.panelApis.getSnapshot)
  const observationEnabled = useSyncExternalStore(tools.observationEnabled.subscribe, tools.observationEnabled.getSnapshot)
  const diaryEnabled = useCapability(tools.petSettings, 'diaryEnabled')
  const readingEnabled = useCapability(tools.petSettings, 'readingEnabled')
  const qqEnabled = useCapability(tools.petSettings, 'qqEnabled')
  const inbox = readingEnabled ? panels.readingInbox : undefined
  const feed = useReadingInbox(inbox)
  const unread = feed.snapshot?.items.filter(item => !item.openedAt).length
  const tab = (chosen === 'usage' && !panels.usage) || (chosen === 'growth' && !panels.growth)
    || (chosen === 'inbox' && !inbox) || (chosen === 'activity' && !panels.activity) ? 'diary' : chosen
  const schedule = () => {
    setReadingOpen(true)
    setResearchOpen(false)
    select('diary')
    document.getElementById(id + '-diary')?.focus()
  }
  const research = () => {
    setReadingOpen(false)
    setResearchOpen(true)
    select('diary')
    document.getElementById(id + '-diary')?.focus()
  }
  const id = useId()
  const items = [
    { value: 'diary', label: t('diaryTitle'), id: id + '-diary', panelId: id + '-diary-panel' },
    ...panels.activity ? [{ value: 'activity' as const, label: t('activityTitle'),
      id: id + '-activity', panelId: id + '-activity-panel' }] : [],
    ...inbox ? [{ value: 'inbox' as const, label: t('inboxTitle') + (unread ? ' · ' + String(unread) : ''),
      id: id + '-inbox', panelId: id + '-inbox-panel' }] : [],
    ...panels.growth ? [{ value: 'growth' as const, label: t('growthTitle'),
      id: id + '-growth', panelId: id + '-growth-panel' }] : [],
    ...panels.usage ? [{ value: 'usage' as const, label: t('usageTitle'),
      id: id + '-usage', panelId: id + '-usage-panel' }] : [],
    { value: 'desktop', label: t('petTitle'), id: id + '-desktop', panelId: id + '-desktop-panel' },
    { value: 'connections', label: t('externalConnections'), id: id + '-connections', panelId: id + '-connections-panel' },
  ] as const
  return <main className={diaryCss.library} data-companion-page={tab}><div className={diaryCss.libraryContent}>
    {!reviewingQq && <><h1>{t('diaryNav')}</h1>
    <div role="tablist" aria-label={t('diaryNav')} className={css.pageTabs}>
      {items.map((item, index) => <button key={item.id} type="button" role="tab" id={item.id}
        aria-controls={item.panelId} aria-selected={tab === item.value} tabIndex={tab === item.value ? 0 : -1}
        onClick={() => select(item.value)} onKeyDown={event => {
          const { key } = event
          if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(key)) return
          event.preventDefault()
          const next = key === 'Home' ? 0 : key === 'End' ? items.length - 1
            : (index + (key === 'ArrowLeft' ? -1 : 1) + items.length) % items.length
          const target = items[next]!
          document.getElementById(target.id)?.focus()
          select(target.value)
        }}>{item.label}</button>)}
    </div></>}
    <section role={reviewingQq ? undefined : 'tabpanel'} id={id + '-' + tab + '-panel'} aria-labelledby={reviewingQq ? undefined : id + '-' + tab} className={css.pageBody}>
      {tab === 'activity' && panels.activity ? <CompanionActivityPanel api={panels.activity} t={t}
        missions={panels.missions}
        research={readingEnabled && panels.readingActivity ? research : undefined}
        schedule={readingEnabled && panels.readingActivity ? schedule : undefined} diaryEnabled={diaryEnabled} readingEnabled={readingEnabled} />
        : tab === 'growth' && panels.growth ? <GrowthPanel api={panels.growth} t={t} />
        : tab === 'usage' && panels.usage ? <UsagePanel api={panels.usage} t={t} />
        : tab === 'inbox' && inbox ? <ReadingInbox api={inbox} feed={feed} t={t} schedule={schedule} research={research} /> : tab === 'diary' ? <>
        {readingEnabled && panels.readingActivity && <details className={css.disclosure} open={readingOpen} onToggle={event => setReadingOpen(event.currentTarget.open)}>
          <summary>{t('readingTitle')}</summary>
          {readingOpen && <ReadingActivityPanel api={panels.readingActivity} t={t} />}
        </details>}
        {readingEnabled && panels.readingActivity && <details className={css.disclosure} open={researchOpen}
          onToggle={event => setResearchOpen(event.currentTarget.open)} data-topic-research="">
          <summary>{t('researchTitle')}</summary>
          {researchOpen && <ReadingActivityPanel research api={panels.readingActivity} t={t} />}
        </details>}
        {diaryEnabled ? children : <p>{t('diaryOff')}</p>}
      </> : tab === 'desktop' ? <>
        {tools.petSettings && tools.openDesktopPet && tools.petLabels
          ? <PetSettings form={tools.petSettings} open={tools.openDesktopPet} t={t} labels={tools.petLabels} />
          : <p>{t('desktopOnly')}</p>}
        {tools.petSettings && panels.petControls && <PetModePanel form={tools.petSettings} controls={panels.petControls}
          reading={readingEnabled ? panels.readingActivity : undefined} readingEnabled={readingEnabled} schedule={schedule} t={t} />}
        {tools.observation && observationEnabled && <details className={css.disclosure} open={observationOpen} onToggle={event => setObservationOpen(event.currentTarget.open)}>
          <summary>{t('observationFeatureTitle')}</summary>
          {observationOpen && <ExternalObservationPanel api={tools.observation} t={t} />}
        </details>}
      </> : !qqEnabled ? <p role="status">{t('qqOffInPlugins')}</p>
        : panels.qqSocial ? <QqSocialPanel api={panels.qqSocial} onReview={setReviewingQq} t={t} openSession={tools.openQqSession} /> : <p role="status">{t('qqUnavailable')}</p>}
    </section>
  </div></main>
}
