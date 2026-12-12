/** Independent switches for companion features provided by the Aevora control plugin. */
import { useState, useSyncExternalStore } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import { Switch } from './AevoraControls.tsx'
import type { DesktopPetSettings } from './pet-session.ts'
import type { AevoraControlKey } from './locales.ts'
import css from './AevoraPluginsTab.module.css'

const capabilities = {
  petEnabled: ['petTitle', 'petDescription'],
  diaryEnabled: ['diaryTitle', 'diarySwitchDescription'],
  memoryDreamEnabled: ['memoryDreamTitle', 'memoryDreamDescription'],
  readingEnabled: ['readingTitle', 'readingSwitchDescription'],
  qqEnabled: ['qqTitle', 'qqSwitchDescription'],
  douyinEnabled: ['douyinTitle', 'douyinSwitchDescription'],
} as const satisfies Partial<Record<keyof DesktopPetSettings, readonly [AevoraControlKey, AevoraControlKey]>>

/** Profile settings supplied to the Aevora Plugins tab. */
export type AevoraPluginsTabProps = PropsRuntime<'plugins.tab'> & PropsLocale<'settings.aevoraControl'> & {
  form: ConfigForm<DesktopPetSettings>
}

/** Render the feature switches above the profile's independently managed plugin entries. */
export function AevoraPluginsTab({ t, form }: AevoraPluginsTabProps) {
  const settings = useSyncExternalStore(listener => form.subscribe(listener), () => form.getSnapshot())
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const update = async (key: keyof typeof capabilities, value: boolean) => {
    setBusy(true)
    setFailed(false)
    try { setFailed(!await form.set(key, value)) }
    catch { setFailed(true) }
    finally { setBusy(false) }
  }
  return <div className={css.cards} aria-busy={busy || settings.status === 'loading'}>
    {failed && <p className={css.notice} role="alert">{t('serviceSwitchError')}</p>}
    {(Object.keys(capabilities) as (keyof typeof capabilities)[]).map(key => {
      const [name, purpose] = capabilities[key]
      const title = t(name)
      const enabled = settings.status === 'ready' && settings.value?.[key] === true
      const status = settings.status === 'ready' ? (enabled ? 'enabled' : 'disabled')
        : settings.status === 'loading' ? 'loading' : 'featureUnavailable'
      return <article key={key} aria-label={title} data-aevora-switch-card>
        <div>
          <h3><span className={css.featureState} data-enabled={enabled} aria-hidden="true" />{title}</h3>
          <p>{t(purpose)}</p>
          <small>{t(status)}</small>
        </div>
        <Switch label={t('toggle', { name: title })} checked={enabled}
          disabled={busy || settings.status !== 'ready' || !settings.writable} onChange={value => void update(key, value)} />
      </article>
    })}
  </div>
}
