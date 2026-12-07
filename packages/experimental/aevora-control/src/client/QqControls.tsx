/** Aevora form controls for QQ settings and conversation history. */
import { forwardRef, useEffect, useId, useRef, useState, type ComponentProps } from 'react'
import type { QqSessionChoice } from '../qq-social-types.ts'
import css from './QqConversation.module.css'

export const Button = forwardRef<HTMLButtonElement, ComponentProps<'button'>>(function Button({ type = 'button', ...props }, ref) {
  return <button ref={ref} type={type} {...props} className={css.action} />
})

export function Input(props: ComponentProps<'input'>) {
  return <input {...props} className={css.field} />
}

/** Give untitled or identically named Sessions distinct human-readable labels. */
export function sessionChoices(sessions: QqSessionChoice[], untitled: string) {
  const counts = new Map<string, number>()
  const names = sessions.map(s => s.title && s.title !== s.id ? s.title : untitled)
  return sessions.map((s, i) => {
    const name = names[i]!, n = (counts.get(name) ?? 0) + 1
    counts.set(name, n)
    return { id: s.id, label: names.indexOf(name) === names.lastIndexOf(name) ? name : name + ' · ' + n }
  })
}

export function Choice({ label, value, items, disabled, onChange }: {
  label: string; value: string; items: { id: string; label: string }[]; disabled?: boolean; onChange: (value: string) => void
}) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), list = useRef<HTMLDivElement>(null)
  const id = useId(), current = items.find(item => item.id === value)?.label ?? label
  useEffect(() => {
    if (!open || disabled) return
    const menu = list.current
    const selected = menu?.querySelector<HTMLButtonElement>('[data-chosen="true"]') ?? menu?.querySelector('button')
    selected?.focus()
    const outside = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open, disabled])
  return <div ref={root} className={css.choice} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false) }}>
    <span id={id}>{label}</span>
    <button ref={trigger} type="button" className={css.trigger} aria-labelledby={id + ' ' + id + '-value'}
      aria-haspopup="menu" aria-expanded={open && !disabled} disabled={disabled} title={current}
      onKeyDown={e => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setOpen(true) } }}
      onClick={() => setOpen(!open)}><span id={id + '-value'}>{current}</span><i aria-hidden="true" /></button>
    {open && !disabled && <div ref={list} role="menu" aria-labelledby={id} className={css.menu} onKeyDown={e => {
      if (e.key === 'Escape') { e.preventDefault(); setOpen(false); trigger.current?.focus(); return }
      const buttons = Array.from(e.currentTarget.querySelectorAll('button'))
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
      const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
      if (!step && e.key !== 'Home' && e.key !== 'End') return
      e.preventDefault()
      buttons[e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1 : (index + step + buttons.length) % buttons.length]?.focus()
    }}>{items.map(item => <button type="button" role="menuitem" key={item.id} data-chosen={item.id === value}
      title={item.label} onClick={() => { setOpen(false); trigger.current?.focus(); onChange(item.id) }}>{item.label}</button>)}</div>}
  </div>
}
