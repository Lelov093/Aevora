/** Aevora's full-text reader inside the active desktop window. */
import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'
import css from './RequestCards.module.css'

/** @param props - The reading title, content and close action. @returns The themed reading dialog. */
export function OceanReadingDialog({ title, description, closeLabel, close, children }: {
  title: string; description: string; closeLabel: string; close: () => void; children: ReactNode
}) {
  const id = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const dismiss = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    const opener = document.activeElement
    element.showModal()
    dismiss.current?.focus()
    return () => {
      if (element.open) element.close()
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({preventScroll:true})
    }
  }, [])
  return <dialog ref={dialog} className={css.modal} aria-labelledby={id}
    onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation() }}
    onCancel={event => { event.preventDefault(); close() }}>
    <header className={css['modal-head']}>
      <div><h3 id={id}>{title}</h3><small>{description}</small></div>
      <button ref={dismiss} type="button" className={css.link} onClick={close}>{closeLabel}</button>
    </header>
    <div className={css.modalContent}>{children}</div>
  </dialog>
}
