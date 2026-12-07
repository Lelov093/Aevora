/** Keyboard-accessible search field shared by Cognitive Space navigation and request history. */
import { useId } from 'react'
import css from './SceneNavigation.module.css'

/** @param props - Search label, controlled text and update callback. @returns The Aevora search field. */
export function OceanSearch({label,value,change,clear}:{label:string;value:string;change:(value:string)=>void;clear:string}) {
  const id = useId()
  return <div className={css.search}><label htmlFor={id} aria-hidden="true">⌕</label><input id={id} type="text" autoComplete="off"
    aria-label={label} placeholder={label} value={value} onChange={e=>change(e.currentTarget.value)}
    onKeyDown={e=>{if (e.key==='Escape' && value) {e.stopPropagation();change('')}}}/>
    {value && <button type="button" aria-label={clear} onClick={()=>{change('');document.getElementById(id)?.focus()}}>×</button>}</div>
}
