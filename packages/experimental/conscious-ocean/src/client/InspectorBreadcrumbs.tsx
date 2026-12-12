/** Reading hierarchy inside the inspector, independent of the camera's spatial path. */
import type { ConsciousOceanProps } from './OceanTab.tsx'
import type { InspectorRoute } from './RequestCards.tsx'
import type { InputSource } from '../request-sources.ts'
import { contributionTitles } from './packing-journey.ts'
import css from './RequestCards.module.css'

type T = ConsciousOceanProps['t']
interface Crumb { label: string; route: InspectorRoute }

/** @param page - Visible inspector page.
 * @param t - Locale lookup.
 * @param source - Currently readable source for the selected input.
 * @param area - Localized area name.
 * @param trace - Whether the step is being read from the decision directory.
 * @returns Navigable ancestors ending in the current page.
 */
export function readingTrail(page: InspectorRoute, t: T, source: InputSource | undefined, area: string | undefined, trace: boolean): Crumb[] {
  const root: Crumb = {label:t('currentCall'),route:{kind:'summary'}}
  const sourceLabel = source?.kind === 'memory' && source.status !== 'withheld' ? t('memorySource') : t('sourceRecord')
  switch (page.kind) {
    case 'input': case 'source': case 'invocation': {
      const trail: Crumb[] = [{label:t('requestInputs'),route:{kind:'inputs',offset:Math.floor(page.index / 8) * 8}},
        {label:t('inputNumber',{n:page.index+1}),route:{kind:'input',index:page.index}}]
      if (page.kind !== 'input') trail.push({label:sourceLabel,route:{kind:'source',index:page.index,source:page.source}})
      if (page.kind === 'invocation') trail.push({label:t('toolCallRecord'),route:page})
      return trail
    }
    case 'area': return page.sourceId ? [{label:area ?? t('regions'),route:{kind:'area',key:page.key}},
      {label:t('source'),route:page}] : []
    case 'stage': return [{label:t(trace?'traceDecisions':'requestSteps'),route:{kind:trace?'decisions':'steps'}},
      {label:t('stageEvidence'),route:page}]
    case 'packing-candidate': case 'packing-contribution':
      return [{label:t('stageEvidence'),route:{kind:'stage'}},
        {label:t(page.kind==='packing-candidate'?'packingCandidates':contributionTitles[page.contribution]),route:page}]
    case 'sent-message':
      return [{label:t('requestContent'),route:{kind:'sent'}},{label:t('packingSentMessage',{n:page.position+1}),route:page}]
    case 'sent': case 'inputs': case 'settings': case 'result': case 'steps': case 'decisions':
      return [root,{label:t(({sent:'requestContent',inputs:'requestInputs',settings:'requestSettings',result:'requestResult',steps:'requestSteps',decisions:'traceDecisions'} as const)[page.kind]),route:page}]
    default: return []
  }
}

/** @param a - Stored position. @param b - Target ancestor. @returns Whether both address the same reading level. */
export function sameReadingPage(a: InspectorRoute, b: InspectorRoute) {
  if (a.kind !== b.kind) return false
  if ('index' in a && 'index' in b) return a.index === b.index && (!('source' in a) || ('source' in b && a.source === b.source))
  if (a.kind === 'area' && b.kind === 'area') return a.key === b.key && a.sourceId === b.sourceId
  if (a.kind==='packing-candidate' && b.kind==='packing-candidate') return a.candidate===b.candidate
  if (a.kind==='packing-contribution' && b.kind==='packing-contribution') return a.contribution===b.contribution
  if (a.kind==='sent-message' && b.kind==='sent-message') return a.position===b.position
  return true
}

/** @param props - Current hierarchy and the action to restore an ancestor. @returns The inspector's reading path. */
export function InspectorBreadcrumbs({trail,t,restore}:{trail:Crumb[];t:T;restore:(i:number)=>void}) {
  if (trail.length < 2) return null
  return <nav className={css.breadcrumbs} aria-label={t('inspectorPath')}>{trail.map((c,i)=>
    <span key={JSON.stringify(c.route)}>{i>0 && <i aria-hidden="true">›</i>}{i===trail.length-1
      ? <span aria-current="page">{c.label}</span>
      : <button type="button" aria-label={t('backToReading',{label:c.label})} onClick={()=>restore(i)}>{c.label}</button>}</span>
  )}</nav>
}
