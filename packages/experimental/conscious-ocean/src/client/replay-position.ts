/** Local reading position for one Session. Only identifiers and navigation state are saved. */
import { z } from 'zod'
import { SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { InspectorRoute } from './RequestCards.tsx'
import type { OceanSceneMode } from './renderer.ts'
import { CognitiveSourceId } from '../types.ts'
import { contributionTitles, type ContributionKind } from './packing-journey.ts'

const position = z.int().nonnegative()
const route = z.discriminatedUnion('kind', [
  z.object({kind: z.enum(['catalogue','summary','sent','steps','decisions','stage','settings','result'])}),
  z.object({kind:z.literal('object'),referencesOpen:z.boolean().optional()}),
  z.object({kind:z.literal('area'),key:z.string(),sourceId:z.string().optional()}),
  z.object({kind:z.literal('packing-candidate'),candidate:z.string().transform(CognitiveSourceId)}),
  z.object({kind:z.literal('packing-contribution'),contribution:z.custom<ContributionKind>(value=>typeof value==='string' && Object.hasOwn(contributionTitles,value))}),
  z.object({kind:z.literal('sent-message'),position:position}),
  z.object({kind: z.literal('inputs'),offset: position}),
  z.object({kind: z.literal('input'),index: position}),
  z.object({kind: z.literal('uses'),index: position.optional(),source: position.optional(),request: position.optional(),offset:position.optional()}).transform(p => p.index !== undefined && p.source !== undefined
    ? {kind:'source' as const,index:p.index,source:p.source,referencesOpen:true} : {kind:'object' as const,referencesOpen:true}),
  z.object({kind:z.literal('source'),index:position,source:position,referencesOpen:z.boolean().optional()}),
  z.object({kind:z.literal('invocation'),index:position,source:position}),
])
const schema = z.object({
  mode: z.enum(['galaxy','trace','context','replay']), page: route, pinned: position.transform(SessionSeq).optional(),
  cursor: z.object({traceId:z.string(),eventSeq:position}).optional(), selection:z.string().optional(),
})

/** @param session - Active Session identifier.
 * @returns A validated position saved by this Desktop, when browser storage is available.
 */
export function readReplayPosition(session?: string) {
  if (!session) return
  try {
    const raw = localStorage.getItem('aevora.ocean.position.' + session)
    return raw ? schema.safeParse(JSON.parse(raw)).data : undefined
  } catch (_error) { return undefined } // Storage may be unavailable or contain an older value.
}

/** @param session - Active Session identifier.
 * @param value - Current navigation state. No messages or source text are stored.
 */
export function saveReplayPosition(session: string, value: {mode: OceanSceneMode;page:InspectorRoute;pinned:SessionSeq|undefined;cursor:{traceId:string;eventSeq:number}|undefined;selection:string|undefined}) {
  try {
    const key = 'aevora.ocean.position.' + session
    if (value.pinned === undefined && !value.cursor) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(value))
  } catch (_error) { /* In-memory navigation remains available when storage is disabled. */ }
}
