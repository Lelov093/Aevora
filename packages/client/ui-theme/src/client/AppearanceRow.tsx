/**
 * Appearance preference row registered into the General section item slot
 * with independent built-in choices.
 * Registered by this package — the theme feature owns its own settings
 * surface. Selection follows the persisted preference, never the resolved
 * active theme.
 */
import type { ComponentType } from 'react'
import clsx from 'clsx'
import {
  IconDarkOutlineMedium, IconFollowsystemOutlineMedium, IconLightOutlineMedium,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots'
import { THEME_PREFERENCES, type ThemePreference } from '../theme-settings.ts'
import type { ThemeKey } from './locales.ts'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { createAppearanceRowStore } from './settings-store.ts'
import css from './AppearanceRow.module.css'

/** Injected business face: the preference write (t rides the standard locale seat). */
export interface AppearanceRowInjected {
  /** Switch the theme preference. */
  setTheme: (id: ThemePreference) => void
}

/** Full component props: runtime share + store share + locale seat + injected face. */
export type AppearanceRowComponentProps =
  PropsRuntime<'settings.general.item'> & PropsStore<ReturnType<typeof createAppearanceRowStore>>
  & PropsLocale<'settings.theme'> & AppearanceRowInjected

function RainIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
      <path d="M12 2C10 5 5.5 10 5.5 14a6.5 6.5 0 1 0 13 0C18.5 10 14 5 12 2Z" />
      <path d="M9 14a3 3 0 0 0 3 3M20 4l-1 3M5 3 3 8" />
    </svg>
  )
}

function WhaleIcon() {
  return (
    <svg width="24" height="20" viewBox="0 0 30 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 10q5 .5 6 4 2-4 6-4l-1 3q-1 2-4 2c6 4 8-9 15-8 5 1 5 8-1 11-7 4-14 1-16-3-4 0-5-5-5-5Z" />
      <path d="M19 15q0 4-5 6M19 6l-2-2m5 0 1-2" />
      <circle cx="24" cy="12" r="1" fill="currentColor" stroke="none" />
    </svg>
  )
}

const choices = {
  light: { labelKey: 'appearance.light', Icon: IconLightOutlineMedium },
  dark: { labelKey: 'appearance.dark', Icon: IconDarkOutlineMedium },
  system: { labelKey: 'appearance.system', Icon: IconFollowsystemOutlineMedium },
  'azure-bloom': { labelKey: 'appearance.azureBloom', Icon: IconLightOutlineMedium },
  aevora: { labelKey: 'appearance.aevora', Icon: IconLightOutlineMedium },
  'aevora-rain': { labelKey: 'appearance.rain', Icon: RainIcon },
  'aevora-whale': { labelKey: 'appearance.whale', Icon: WhaleIcon },
} satisfies Record<ThemePreference, { labelKey: ThemeKey; Icon: ComponentType }>

const CUBES = THEME_PREFERENCES.map(id => ({ id, ...choices[id] }))

/**
 * Render the Appearance row.
 * @param props - composed slot props.
 * @returns the row element tree.
 */
export function AppearanceRow({ t, setTheme, useStore }: AppearanceRowComponentProps) {
  const preference = useStore(s => s.preference)
  const issue = useStore(s => s.issue)
  return (
    <div className={css.group}>
      <div className={css.title}>{t('appearance.title')}</div>
      <div className={css.cubeRow}>
        {CUBES.map(({ id, labelKey, Icon }) => (
          <button
            key={id}
            type="button"
            className={clsx(css.themeCube, preference === id && css.selected)}
            data-theme={id}
            aria-pressed={preference === id}
            onClick={() => { setTheme(id) }}
          >
            <Icon />
            {t(labelKey)}
          </button>
        ))}
      </div>
      {issue !== undefined && (
        <div className={css.issue} role="alert">
          {t(issue === 'failed' ? 'appearance.saveFailed' : 'appearance.unconfirmed')}
        </div>
      )}
    </div>
  )
}
