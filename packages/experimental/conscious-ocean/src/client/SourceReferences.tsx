/** In-place, permission-filtered references to the source being inspected. */
import { useState } from 'react'
import { OceanDisclosure } from './OceanDisclosure.tsx'
import { requestStamp, type RequestRow } from './RequestCards.tsx'
import type { ConsciousOceanProps } from './OceanTab.tsx'
import type { RequestNavigation } from './use-request-navigation.ts'
import css from './RequestCards.module.css'

type Hit = RequestNavigation['uses'][number]
type T = ConsciousOceanProps['t']
type Choose = (row: RequestRow, index: number) => void
const pageSize = 8

function InputLinks({hits, index, current, t, choose}:{hits:Hit[]; index:number|undefined;current:boolean;t:T;choose:Choose}) {
  const [limit,setLimit] = useState(pageSize)
  const positions = hits.filter(hit => !current || hit.index !== index)
  return <>
    {current && index!==undefined && hits.some(hit=>hit.index===index) && <p data-current-reference>{t('currentReading')} · {t('inputNumber',{n:index+1})}</p>}
    {positions.slice(0,limit).map(hit=><button key={hit.index} type="button" className={css.link}
      onClick={()=>choose(hit.row,hit.index)}>{t(current?'otherInput':'switchInput',{n:hit.index+1})}</button>)}
    {positions.length>limit && <button type="button" className={css.link} onClick={()=>setLimit(limit+pageSize)}>{t('moreReferences')}</button>}
  </>
}

function Groups({uses,row,index,t,choose}:{uses:Hit[];row:RequestRow|undefined;index:number|undefined;t:T;choose:Choose}) {
  const [limit,setLimit] = useState(pageSize)
  const groups = new Map<number,Hit[]>()
  for (const hit of uses) {
    const group=groups.get(hit.row.seq)
    if (group) group.push(hit)
    else groups.set(hit.row.seq,[hit])
  }
  const current = row && groups.get(row.seq)
  if (row) groups.delete(row.seq)
  return <div className={css.referenceGroup}>
    {current && <section><strong>{t('currentCall')}</strong><InputLinks hits={current} index={index} current t={t} choose={choose}/></section>}
    {Array.from(groups.values()).slice(0,limit).map(hits=>{
      const first = hits[0]!
      const identity = requestStamp(t,first.row)
      return <OceanDisclosure key={first.row.seq} title={identity+' · '+t('inputCount',{n:hits.length})}>
        {first.legacy && <small>{t('callLegacy')}</small>}
        <InputLinks hits={hits} index={undefined} current={false} t={t} choose={choose}/>
      </OceanDisclosure>
    })}
    {groups.size>limit && <button type="button" className={css.link} onClick={()=>setLimit(limit+pageSize)}>{t('moreReferences')}</button>}
    {!uses.length && <p>{t('noUsingRequests')}</p>}
  </div>
}

/** @param props - Active source, visible references and explicit request-switch action.
 * @returns A disclosure whose expansion preserves the inspector's current route.
 */
export function SourceReferences({open,toggle,...groups}:Parameters<typeof Groups>[0] & {open:boolean;toggle:(open:boolean)=>void}) {
  return <OceanDisclosure title={groups.t('usingRequests')} expanded={open} onExpandedChange={toggle}><Groups {...groups}/></OceanDisclosure>
}
