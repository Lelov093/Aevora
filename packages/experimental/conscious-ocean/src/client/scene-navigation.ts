/** Visible world sources and recorded inputs behind the scene navigation. */
import type { CognitiveWorldSnapshot } from '../types.ts'
import type { DisplayProjection } from './display-projection.ts'
import { readableTitle, sourceLabel, type LabelText } from './display-labels.ts'
import type { reviewedMessages } from './RequestCards.tsx'
import type { ConsciousOceanKey } from './locales.ts'

const names = {
  persona: 'areaPersona', memory: 'areaMemory', goal: 'areaGoal', plan: 'areaPlan',
  skill: 'areaSkill', tool: 'areaTool', session: 'areaSession', environment: 'areaEnvironment',
} as const satisfies Record<string, ConsciousOceanKey>

const messageAreas: Readonly<Record<string,string>> = {
  'skill-catalog':'skill', 'tool-registry':'tool', tool:'tool', 'time-context':'environment',
  user:'session', model:'session', 'compact-checkpoint':'session', 'plan-mode':'plan', 'tool-goal':'goal',
}
const sectionAreas: Readonly<Record<string,string>> = {
  'aevora:identity':'persona', 'deployment:persona-prefix':'persona', 'plan:policy':'plan',
  'working-directory:current':'environment', 'sandbox:policy':'environment',
}

interface AreaSource { id:string; label:string; text:string | undefined; revision:number | undefined }
export interface NavigationArea {
  key:string
  label:string
  regions: {id:string; label:string}[]
  sources: AreaSource[]
  inputs: {index:number; source?:number; label?:string}[]
  tools:boolean
}

/** @param world - Current shared map. @param view - Visible labels for this request, when available.
 * @param messages - Permission-filtered inputs already admitted at this cursor. @param tools - Available recorded tool definitions.
 * @param t - Locale for area and source names. @returns One directory entry per area, with independent map and request evidence.
 */
export function navigationAreas(world: CognitiveWorldSnapshot | undefined, view: DisplayProjection | undefined,
  messages: ReturnType<typeof reviewedMessages> | undefined, tools:boolean, t:LabelText) {
  const areas = new Map<string,NavigationArea>()
  function add(key:string,label:string):NavigationArea {
    const area = {key,label,regions:[],sources:[],inputs:[],tools:false} satisfies NavigationArea
    areas.set(key,area)
    return area
  }
  for (const [key,name] of Object.entries(names)) add(key,t(name))
  const byRegion = new Map<string,NavigationArea>()
  const displayRegions = new Map(view?.regions.map(r=>[r.id,r]))
  const regions = world?.regions.filter(r=>r.visibility==='visible').map(r=>({id:String(r.regionId),kind:r.kind,label:r.label}))
    ?? view?.regions.map(r=>({id:r.id,kind:r.colorToken ?? r.id,label:r.label})) ?? []
  for (const r of regions) {
    const area = areas.get(r.kind) ?? add(r.kind,r.label)
    area.regions.push({id:r.id,label:displayRegions.get(r.id)?.label ?? r.label})
    byRegion.set(r.id,area)
  }
  if (view) {
    for (const s of view.sources) byRegion.get(s.regionId)?.sources.push({id:s.id,label:s.label,text:s.summary,revision:s.detail?.revision})
  } else {
    for (const s of world?.nodes ?? []) byRegion.get(s.regionId)?.sources.push({id:s.sourceId,
      label:sourceLabel(t,s.kind,readableTitle(s.title,s.sourceId),s.summary),text:s.summary,revision:s.revision})
  }
  messages?.forEach((m,index)=>{
    if (m.status==='withheld') return
    const refs = m.sources ?? []
    const direct = m.source && messageAreas[m.source.kind]
    if (direct && (!refs.length || refs.some(s=>s.status!=='withheld'))) areas.get(direct)?.inputs.push({index})
    refs.forEach((s,source)=>{
      if (s.status!=='located') return
      const section = s.kind==='system-section' || s.kind==='runtime-section'
      const area = section ? sectionAreas[s.id] ?? (s.id.startsWith('tool:') ? 'tool' : undefined)
        : s.kind==='memory' || (s.kind==='recall' && s.id.startsWith('memory:')) ? 'memory'
        : s.kind==='diary' ? 'session' : undefined
      if (area && area!==direct) areas.get(area)?.inputs.push({index,source,label:s.id})
    })
  })
  areas.get('tool')!.tools = tools
  return [...areas.values()]
}

/** @param value - Search text. @returns Width-normalized, case-insensitive trimmed text. */
export function searchText(value:string) { return value.normalize('NFKC').trim().toLowerCase() }
