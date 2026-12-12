/** Aevora controls shared by companion settings, readers and conversation cards. */
import {
  forwardRef, useEffect, useId, useLayoutEffect, useRef, useState,
  type ComponentProps, type ReactNode,
} from 'react'
import css from './AevoraControls.module.css'

/** Action with an explicit submit opt-in. */
export const Button = forwardRef<HTMLButtonElement, ComponentProps<'button'>>(function Button({ type = 'button', ...props }, ref) {
  return <button ref={ref} type={type} {...props} className={css.action} />
})

/** @param props - Field attributes and edit handlers. @returns A single-line companion field. */
export function Input(props: ComponentProps<'input'>) {
  return <input {...props} className={css.field} />
}

/** @param props - Text, constraints and edit handlers. @returns A resizable question field. */
export function TextArea(props: ComponentProps<'textarea'>) {
  return <textarea {...props} className={css.field} />
}

type ToggleProps = { label: string; checked: boolean; disabled: boolean; onChange: (checked: boolean) => void }

/** @param props - Saved value and change request. @returns A labeled recall checkbox. */
export function Checkbox({ label, checked, disabled, onChange }: ToggleProps) {
  return <label className={css.check}>
    <input type="checkbox" checked={checked} disabled={disabled} onChange={e => onChange(e.currentTarget.checked)} />
    {label}
  </label>
}

/** @param props - Current feature state and its change handler. @returns A labeled switch. */
export function Switch({ label, checked, disabled, onChange }: ToggleProps) {
  return <button type="button" role="switch" className={css.toggle} aria-checked={checked} aria-label={label}
    disabled={disabled} onClick={() => onChange(!checked)} />
}

type Item = { id: string; label: string }

function MenuSurface({ id, role, close, children }: {
  id: string; role: 'menu'; close: () => void; children: ReactNode
}) {
  const menu = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const current = menu.current
    const selected = current?.querySelector<HTMLButtonElement>('[aria-current="true"]') ?? current?.querySelector('button')
    selected?.focus()
  }, [])
  return <div ref={menu} role={role} id={id + '-options'} aria-labelledby={id} className={css.menu} onKeyDown={e => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return }
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (!step && e.key !== 'Home' && e.key !== 'End') return
    e.preventDefault()
    const buttons = Array.from(e.currentTarget.querySelectorAll('button'))
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
    buttons[e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1 : (index + step + buttons.length) % buttons.length]?.focus()
  }}>{children}</div>
}

/** @param props - Available items and the confirmed selection. @returns A labeled keyboard-operated menu. */
export function Choice({ label, value, items, disabled, onChange, inline }: {
  label: string; value: string; items: readonly Item[]; disabled?: boolean; onChange: (value: string) => void; inline?: boolean
}) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const id = useId()
  const current = items.find(item => item.id === value)?.label ?? label
  const unavailable = disabled || items.length === 0
  const close = () => { setOpen(false); trigger.current?.focus() }
  useEffect(() => {
    if (!open) return
    if (unavailable) { setOpen(false); return }
    const outside = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open, unavailable])
  return <div ref={root} className={css.choice} data-inline={inline}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false) }}>
    <span id={id}>{label}</span>
    <button ref={trigger} type="button" className={css.trigger} aria-labelledby={id + ' ' + id + '-value'}
      aria-haspopup="menu" aria-expanded={open && !unavailable} disabled={unavailable} title={current}
      aria-controls={open && !unavailable ? id + '-options' : undefined}
      onKeyDown={e => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setOpen(true) } }}
      onClick={() => setOpen(!open)}><span id={id + '-value'}>{current}</span><i aria-hidden="true" /></button>
    {open && !unavailable && <MenuSurface id={id} role="menu" close={close}>
      {items.map(item => <button type="button" role="menuitem" tabIndex={-1} key={item.id} aria-current={item.id === value}
        title={item.label} onClick={() => { close(); onChange(item.id) }}>{item.label}</button>)}
    </MenuSurface>}
  </div>
}

/** @param props - Title, close action and question content. @returns A modal that restores the previous focus on close. */
export function QuestionDialog({ title, closeLabel, onClose, children }: {
  title: string; closeLabel: string; onClose: () => void; children: ReactNode
}) {
  const id = useId()
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    dialog.querySelector('textarea')?.focus()
    return () => dialog.close()
  }, [])
  return <dialog ref={ref} className={css.dialog} aria-labelledby={id}
    onCancel={e => { e.preventDefault(); onClose() }} onKeyDown={e => { e.stopPropagation() }}
    onClick={e => { if (e.target === e.currentTarget) onClose() }}>
    <div className={css.body}>
      <header><strong id={id}>{title}</strong><Button onClick={onClose}>{closeLabel}</Button></header>
      {children}
    </div>
  </dialog>
}
