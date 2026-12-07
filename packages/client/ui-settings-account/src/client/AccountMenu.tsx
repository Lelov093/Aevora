/** Aevora's lower-left launcher for settings, the desktop companion, and account notices. */
import { useState, useSyncExternalStore } from 'react'
import {
  Menu, Modal, IconEllipsisOutlineMedium, IconPaperPlaneOutlineMedium, IconSettingsOutlineMedium, IconSparkleMedium, IconUserOutlineMedium,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { AccountSectionInjected } from './AccountSection.tsx'
import css from './AccountMenu.module.css'

/** Settings launcher props supplied by the original account slot. */
export type AccountMenuProps = PropsRuntime<'settings.launcher'> & PropsLocale<'settings.account'> & InjectFace<AccountSectionInjected>
  & { readonly companion?: { open: () => Promise<boolean>; available: () => boolean; subscribeAvailability: (listener: () => void) => () => void } }

const noCompanion = () => false
const subscribeNoCompanion = () => () => {}

const notices = {
  account: { title: 'aevora.account.title', description: 'aevora.account.pending' },
  feedback: { title: 'aevora.feedback.title', description: 'aevora.feedback.pending' },
  companion: { title: 'aevora.companion.show', description: 'aevora.companion.unavailable' },
} as const

/** @param props - Settings navigation, optional companion action, and copy. @returns The launcher and its notice. */
export function AccountMenu({ wide, settingsShortcut, openSettings, companion, t }: AccountMenuProps) {
  const showCompanion = useSyncExternalStore(companion?.subscribeAvailability ?? subscribeNoCompanion,
    companion?.available ?? noCompanion)
  const [open, setOpen] = useState(false)
  const [notice, setNotice] = useState<keyof typeof notices | null>(null)
  const copy = notices[notice ?? 'feedback']

  const select = (id: string): void => {
    setOpen(false)
    if (id === 'settings') { openSettings(); return }
    if (id === 'companion' && companion?.available()) {
      const reportFailure = (): void => { setNotice(current => current ?? 'companion') }
      void companion.open().then((shown) => { if (!shown && companion.available()) reportFailure() }, reportFailure)
      return
    }
    if (id === 'account' || id === 'feedback') setNotice(id)
  }

  return <div className={css.root}>
    <Menu open={open} side="top" portal autoFocus className={css.anchor} listClassName={css.signedOutMenu}
      anchor={<button type="button" className={css.trigger} data-collapsed={!wide} data-signed-out aria-label={t('more')}
        aria-haspopup="menu" aria-expanded={open} onClick={() => { setOpen(value => !value) }}>
        <IconEllipsisOutlineMedium size={14} />{wide && <span className={css.label}>{t('more')}</span>}
      </button>}
      items={[
        { id: 'settings', label: t('settings'), icon: <IconSettingsOutlineMedium size={16} />,
          ...settingsShortcut === undefined ? {} : { shortcut: settingsShortcut } },
        ...showCompanion ? [{ id: 'companion', label: t('aevora.companion.show'), icon: <IconSparkleMedium size={16} /> }] : [],
        { id: 'feedback', label: `${t('contactUs')} · ${t('aevora.pending')}`, icon: <IconPaperPlaneOutlineMedium size={16} /> },
        { id: 'account', label: `${t('signIn')} · ${t('aevora.pending')}`, icon: <IconUserOutlineMedium size={16} /> },
      ]} onClose={() => { setOpen(false) }} onSelect={select} />
    <Modal open={notice !== null} title={t(copy.title)} description={t(copy.description)} closeLabel={t('close')}
      onClose={() => { setNotice(null) }} />
  </div>
}
