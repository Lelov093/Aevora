/** Mode-specific navigation for the shared map and its single inspector. */
import { useEffect, useMemo, useState } from 'react'
import type { ConsciousOceanProps } from './OceanTab.tsx'
import { inputCategory, type reviewedMessages } from './RequestCards.tsx'
import { OceanSearch } from './OceanSearch.tsx'
import { searchText, type NavigationArea } from './scene-navigation.ts'
import { stepGlyph } from './step-feedback.ts'
import { PackingDirectory, type PackingControls } from './PackingJourney.tsx'
import type { PackingStep } from './request-timeline.ts'
import type { OceanSceneMode } from './renderer.ts'
import css from './SceneNavigation.module.css'

type T = ConsciousOceanProps['t']
type Messages = ReturnType<typeof reviewedMessages>
type InputsState = 'ready'|'before'|'unavailable'|'none'
export const navigationTitles = {galaxy:'regions',trace:'traceDecisions',context:'requestInputs',replay:'replaySteps'} as const
const searches = {galaxy:'findSource',trace:'findDecision',context:'findInput',replay:'findStep'} as const
const emptyInput = {ready:'noInputMessages',before:'beforeDispatch',unavailable:'requestUnavailable',none:'pickRequest'} as const
interface Entry {key:string; label:string; detail?:string|undefined; active?:boolean; attrs?:Record<string,string|undefined>; open:()=>void; enter?:()=>void}

function Entries({items,t,empty,activeLabel,offset,setOffset}:{items:Entry[];t:T;empty:string;activeLabel?:string;offset:number;setOffset:(offset:number)=>void}) {
  const size=8, start=Math.min(offset,Math.max(0,Math.floor((items.length-1)/size)*size))
  return <div className={css.group}>
    {!items.length && <p className={css.note} role="status">{empty}</p>}
    {items.slice(start,start+size).map(item=><button className={css.item} type="button" key={item.key} {...item.attrs}
      aria-current={item.active || undefined} onClick={item.open} onDoubleClick={item.enter}
      onKeyDown={e=>{if(e.key==='Enter' && item.enter){e.preventDefault();item.enter()}}}>
      <span>{item.label}</span>{item.active && activeLabel ? <small className={css['row-state']}>{activeLabel}</small> : item.detail && <small>{item.detail}</small>}</button>)}
    {items.length>size && <div className={css.pages}><button type="button" aria-label={t('groupPrev')} disabled={!start} onClick={()=>setOffset(start-size)}>‹</button>
      <span>{start+1}–{Math.min(start+size,items.length)} / {items.length}</span>
      <button type="button" aria-label={t('groupNext')} disabled={start+size>=items.length} onClick={()=>setOffset(start+size)}>›</button></div>}
  </div>
}

function areaStatus(area:NavigationArea,t:T,loaded:boolean) {
  if (area.regions.length) return t('mapSources',{n:area.sources.length})
  if (area.inputs.length || area.tools) return t('inputOnly')
  return t(loaded ? 'noMapSource' : 'mapPending')
}
function messageText(m:Messages[number]) {
  return m.content.flatMap(b=>b && typeof b==='object' && 'text' in b && typeof b.text==='string' ? [b.text] : []).join(' ')
}

interface NavigationProps {
  request:string|undefined; choose:(()=>void)|undefined
  reading:{label:string; active:boolean; open:()=>void}|undefined
  packing:PackingControls|undefined
  mode:OceanSceneMode; t:T; areas:NavigationArea[]; worldLoaded:boolean; messages:Messages; inputs:InputsState; fixedOnly:boolean
  events:PackingStep[]; point:PackingStep|undefined; selected:string|undefined; selectedInput:number|undefined
  name:(id:string)=>string|undefined; area:(area:NavigationArea)=>void; enter:(id:string)=>void
  source:(id:string)=>void; input:(index:number)=>void; step:(s:PackingStep)=>void
}

/** @param props - Accessible data at the selected request and cursor. @returns Search and targets for the active scene. */
export function SceneNavigation({mode,t,request,choose,reading,packing,areas,worldLoaded,messages,inputs,fixedOnly,events,point,selected,selectedInput,name,area,enter,source,input,step}:NavigationProps) {
  const [query,setQuery]=useState(''),[offset,setOffset]=useState(0)
  const [showPacking,setShowPacking]=useState(mode==='trace'||mode==='replay')
  const needle=searchText(query)
  const exactNumber=/^#\d+$/.test(needle)
  const indexedInputs = useMemo(()=>mode==='context' && inputs==='ready' ? messages.map((m,i)=>({
    n:String(i+1), label:t(inputCategory(m)), body:m.status==='withheld'?'':messageText(m),
    sources:(m.sources??[]).filter(s=>s.status!=='withheld').map(s=>s.id)
  })) : [],[mode,inputs,messages,t])
  const steps = events
  const currentIndex = steps.findIndex(s=>s===point)
  useEffect(()=>{
    const index = mode === 'context' ? selectedInput : (mode === 'trace' || mode === 'replay') ? currentIndex : undefined
    if (!needle && index !== undefined && index >= 0) setOffset(Math.floor(index / 8) * 8)
  },[selectedInput,currentIndex,mode,needle])
  const matches=(...terms:(string|undefined)[])=>!needle || terms.some(term=>term!==undefined && searchText(term).includes(needle))
  let items:Entry[], empty=t('noMatches')
  if (mode==='galaxy') {
    items=areas.flatMap(a=>{
      const region=a.regions.length===1 ? a.regions[0] : undefined
      const selectedSource = a.sources.find(s=>s.id===selected)
      const sourceShown = !!(needle && selectedSource && matches(selectedSource.label,selectedSource.id,selectedSource.text))
      const groups:Entry[]=matches(a.label,a.key,...a.regions.map(r=>r.label)) ? [{key:'area/'+a.key,label:a.label,detail:areaStatus(a,t,worldLoaded),active:selected===a.key || !!region&&selected===region.id || !!selectedSource&&!sourceShown,
        attrs:{'data-nav-area':a.key,'data-region-id':region?.id,'data-unavailable':worldLoaded && !a.regions.length && !a.inputs.length && !a.tools ? 'true' : undefined},open:()=>area(a),...(region && name(region.id) && {enter:()=>enter(region.id)})}] : []
      if (needle) for (const s of a.sources) if (matches(s.label,s.id,s.text)) groups.push({key:s.id,label:s.label,detail:a.label,active:selected===s.id,attrs:{'data-nav-source':s.id},open:()=>source(s.id)})
      return groups
    })
  } else if (mode==='context') {
    items=indexedInputs.flatMap(({n,label,body,sources},i)=>{
      if (exactNumber ? needle!=='#'+n : !matches(n,label,body,...sources)) return []
      return [{key:n,label:n+' · '+label,detail:body.slice(0,80),active:selectedInput===i,attrs:{'data-nav-input':n},open:()=>input(i)}]
    })
    if (inputs!=='ready' || !messages.length) empty=t(emptyInput[inputs])
  } else {
    items=steps.flatMap((s,i)=>{
      const future=point!==undefined && s.eventSeq>point.eventSeq
      const names=future ? [] : s.activation?.sourceRefs.map(name).filter((v):v is string=>!!v) ?? []
      const label=t(s.label), n=String(s.eventSeq)
      if (exactNumber ? needle!=='#'+n : !matches(n,label,...names)) return []
      return [{key:n,label:stepGlyph(s)+' '+label,detail:[mode==='replay' ? t('replayStep',{n:i+1}) : undefined,future?t('afterCursor'):names[0]].filter(Boolean).join(' · '),
        active:s===point,attrs:{'data-nav-step':n},open:()=>step(s)}]
    })
    if (!steps.length) empty=t(mode==='trace' ? 'noDecisionSources' : 'noSteps')
  }
  const stepsDirectory = mode==='trace' || mode==='replay'
  return <><header className={css['directory-heading']}><h2>{t(navigationTitles[mode])}</h2>
    <p>{t(stepsDirectory?'directorySeek':'directoryInspect')}</p>
    {choose && (request || mode!=='galaxy') && <button type="button" className={css.attempt} onClick={choose} aria-label={t('chooseRequest')}>{request ?? t('chooseRequest')} <span aria-hidden="true">›</span></button>}
    {reading && <button type="button" className={css['read-request']} data-open-request-content="directory" aria-current={reading.active || undefined} onClick={reading.open}>
      {reading.label} <span aria-hidden="true">›</span>
    </button>}
    {packing && <div className={css['directory-views']}>
      <button type="button" aria-pressed={showPacking} onClick={()=>setShowPacking(true)}>{t('packingJourney')}</button>
      <button type="button" aria-pressed={!showPacking} onClick={()=>setShowPacking(false)}>{t('packingSceneDirectory')}</button>
    </div>}
  </header>
    <div className={css['directory-list']} data-directory-list>
      {packing && showPacking ? <PackingDirectory t={t} point={point} seek={step} controls={packing}/> : <>
      <OceanSearch label={t(searches[mode])} value={query} clear={t('clearSearch')} change={v=>{setQuery(v);setOffset(0)}}/>
      {mode==='context' && fixedOnly && <p className={css.note}>{t('noRecalledInputs')}</p>}
      {mode==='context' && selectedInput!==undefined && !items.some(i=>i.active) && <p className={css.note}>{t('directoryFilteredInput',{n:selectedInput+1})}</p>}
      <Entries t={t} items={items} empty={empty} activeLabel={t(stepsDirectory?'directoryCurrentStep':'directorySelected')} offset={offset} setOffset={setOffset}/>
      </>}
    </div></>
}

/** @param props - Actual map and input references for the area. @returns Reachable sources and their admission locations. */
export function AreaDetails({t,area,worldLoaded,sourceId,openSource,openInput,settings}:{t:T;area:NavigationArea;worldLoaded:boolean;sourceId:string|undefined;
  openSource:(id:string)=>void;openInput:(index:number,source?:number)=>void;settings:()=>void}) {
  const [offset,setOffset]=useState(0)
  if (sourceId) {
    const s=area.sources.find(s=>s.id===sourceId)
    return <section className={css.detail}><h3 tabIndex={-1}>{s?.label ?? t('sourceMissing')}</h3>{s && <><small>{area.label}{s.revision!==undefined && ' · '+t('sourceVersion',{n:s.revision})}</small><p>{s.text || t('sourceContentUnavailable')}</p></>}</section>
  }
  const entries:Entry[]=area.sources.map(s=>({key:s.id,label:s.label,open:()=>openSource(s.id)}))
  for(const ref of area.inputs) entries.push({key:ref.index+'/'+ref.source,label:t('inputNumber',{n:ref.index+1}),detail:ref.source===undefined?undefined:ref.label,open:()=>openInput(ref.index,ref.source)})
  if(area.tools) entries.push({key:'tools',label:t('callTools'),open:settings})
  return <section className={css.detail}><h3 tabIndex={-1}>{area.label}</h3><small>{areaStatus(area,t,worldLoaded)}</small>
    {entries.length>0 ? <Entries items={entries} t={t} empty="" offset={offset} setOffset={setOffset}/> : <p>{t(!worldLoaded?'mapPending':area.regions.length?'areaEmpty':'areaUnlinked')}</p>}</section>
}
