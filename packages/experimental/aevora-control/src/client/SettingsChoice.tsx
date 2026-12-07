/** A labeled settings choice using the themed, keyboard-accessible popup menu. */
import { Button, IconChevronDownOutlineRegular, Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import { useId, useState } from 'react'
import css from './AevoraPluginsTab.module.css'

/**
 * @param props - Display label, current setting and choices owned by the settings panel.
 * @returns A menu button showing the selected value.
 */
export function SettingsChoice({ label, value, items, disabled, onChange }: {
  label: string
  value: string
  items: readonly { id: string; label: string }[]
  disabled?: boolean
  onChange: (value: string) => void
}) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const current = items.find(item => item.id === value)?.label ?? label
  return <div className={css.choice}>
    <span id={id}>{label}</span>
    <Menu portal autoFocus dense open={open && !disabled} selectedId={value} items={items}
      className={css.choiceMenu} onClose={() => setOpen(false)}
      onSelect={key => { setOpen(false); if (!disabled) onChange(key) }}
      anchor={<Button type="button" size="sm" variant="outline" disabled={disabled}
        aria-labelledby={id + ' ' + id + '-value'} aria-haspopup="menu" aria-expanded={open && !disabled}
        onClick={() => setOpen(!open)}><span className={css.choiceValue} id={id + '-value'}>{current}</span>
        <IconChevronDownOutlineRegular size={14} /></Button>} />
  </div>
}
