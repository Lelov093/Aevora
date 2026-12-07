/** Aevora's inline disclosure. Closed sections do not mount long evidence payloads. */
import { useId, useState, type ReactNode } from 'react'
import css from './OceanTab.module.css'

/** @param props - Button caption and the content revealed in place.
 * @returns A keyboard-operable disclosure with a local, labelled content region.
 */
export function OceanDisclosure({ title, children, expanded, onExpandedChange }: { title: string; children: ReactNode; expanded?: boolean; onExpandedChange?: (value: boolean) => void }) {
  const id = useId()
  const [localOpen, setOpen] = useState(false)
  const open = expanded ?? localOpen
  return <div className={css.disclosure}>
    <button type="button" aria-expanded={open} aria-controls={id} onClick={() => (onExpandedChange ?? setOpen)(!open)}>
      {title}
    </button>
    <div id={id} hidden={!open}>{open && children}</div>
  </div>
}
