/** Session records for the selected request and reading position. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { SessionId, type SessionSeq } from '@deepseek-ai/dsh-session/types'
import { readOceanCall } from '../call-review.ts'
import type { OceanSceneProjection } from '../scene-projection.ts'
import type { ConsciousOceanClientEventWindow } from './scene-source.ts'
import { reviewedMessages, type InspectorRoute } from './RequestCards.tsx'
import { activationLabel } from './locales.ts'
import { requestCatalogue } from './request-catalogue.ts'
import { createRequestTimelineReader, type PackingStep } from './request-timeline.ts'

export interface Cursor { traceId:string; eventSeq:number }
interface NavigationInput {
  latest:OceanSceneProjection|undefined; eventWindow:ConsciousOceanClientEventWindow|undefined; sessionKey:string|undefined
  pinned:SessionSeq|undefined; cursor:Cursor|undefined; page:InspectorRoute; selection:string|undefined; loadHistory:(()=>Promise<void>)|undefined
}
/** @param input - Active Session and inspector selection. @returns Recorded requests, readable inputs and replay evidence. */
export function useRequestNavigation({latest,eventWindow,sessionKey,pinned,cursor,page,selection,loadHistory}:NavigationInput) {
  const durable = useMemo(() => eventWindow?.entries.flatMap(e => e.type === 'event' ? [e.event] : []) ?? [], [eventWindow])
  const rows = useMemo(() => requestCatalogue(durable), [durable])
  const row = pinned === undefined ? rows.find(r => r.traceId !== undefined && r.traceId === latest?.aggregationCore.traceId) : rows.find(r => r.seq === pinned || r.startSeq === pinned)
  const call = useMemo(() => sessionKey && row && eventWindow ? readOceanCall(SessionId(sessionKey),durable,row.seq,!eventWindow.hasMore) : undefined,
    [sessionKey,row,durable,eventWindow])
  const mismatched = call?.status === 'unavailable' && 'reason' in call && call.reason === 'identity'
  const liveScene = pinned === undefined && !mismatched ? latest : undefined
  const traceId = mismatched ? undefined : row?.traceId ?? liveScene?.aggregationCore.traceId
  const attempt = row?.evidence === 'submission' ? row.seq : undefined
  const readTimeline = useMemo(createRequestTimelineReader, [])
  const timeline = useMemo(() => readTimeline(durable, traceId, attempt), [readTimeline, durable, traceId, attempt])
  const referencesOpen = (page.kind === 'source' || page.kind === 'object') && !!page.referencesOpen
  const needsHistory = !!eventWindow?.hasMore && !!loadHistory &&
    (page.kind === 'catalogue' || referencesOpen || pinned !== undefined || cursor !== undefined)
  const [historyStatus, setHistoryStatus] = useState<'idle'|'loading'|'failed'>('idle')
  const pending = useRef(false)
  const attempted = useRef(false)
  const hydrate = useCallback(async () => {
    if (!loadHistory || pending.current) return
    pending.current = true
    setHistoryStatus('loading')
    try { await loadHistory(); setHistoryStatus('idle') }
    catch { setHistoryStatus('failed') }
    finally { pending.current = false }
  }, [loadHistory])
  useEffect(() => {
    if (!needsHistory) { attempted.current = false; return }
    if (!attempted.current) { attempted.current = true; void hydrate() }
  }, [needsHistory, hydrate])
  const events: PackingStep[] = useMemo(() => timeline?.steps ?? (liveScene?.traceEvents ?? []).map(activation => ({
    eventSeq:activation.eventSeq, traceId:activation.traceId, activation, label:activationLabel(activation), status:'unknown' as const,
  })),[timeline,liveScene])
  const current = cursor?.traceId === traceId && events.some(e=>e.eventSeq===cursor?.eventSeq) ? cursor?.eventSeq : undefined
  const point = cursor && cursor.traceId === traceId ? events.find(e => e.eventSeq === current) : events.at(-1)
  const shownEvent = point?.eventSeq
  const visibleDecisions = useMemo(() => events.filter(({eventSeq, activation}) =>
    eventSeq <= (shownEvent ?? -1) && activation && ['activation.candidates_found', 'activation.candidate_assessed',
      'activation.relation_expanded', 'activation.candidate_filtered', 'activation.budget_selected'].includes(activation.stage)
  ), [events, shownEvent])
  const messages = useMemo(() => reviewedMessages(call),[call])
  const cutoff = cursor && cursor.traceId === traceId ? point?.sessionSeq ?? -1 : undefined
  const uses = useMemo(() => {
    if (!referencesOpen || !sessionKey) return []
    const source = page.kind === 'source' ? messages[page.index]?.sources?.[page.source] : undefined
    if (page.kind === 'source' && (!source || source.status === 'withheld' || !row || (cutoff !== undefined && row.seq > cutoff))) return []
    const eventSeq = page.kind === 'source' ? messages[page.index]?.eventSeq : undefined
    const id = source?.id ?? selection
    if (!id) return []
    const worldSource = (kind: string) => ['memory','episode','diary','recall'].includes(kind)
    return rows.flatMap(r => {
      if (r.evidence !== 'submission' || (cutoff !== undefined && r.seq > cutoff)) return []
      const historical = r === row ? call : readOceanCall(SessionId(sessionKey), durable, r.seq, eventWindow?.hasMore === false)
      return reviewedMessages(historical).flatMap((m,index) => m.sources?.some(s => {
        if (s.status === 'withheld' || s.id !== id) return false
        if (!source) return worldSource(s.kind)
        if (worldSource(source.kind)) return worldSource(s.kind) && (source.revision === undefined || s.revision === source.revision)
          && (!source.diary || (s.diary?.pageSeq === source.diary.pageSeq && s.diary.paragraph === source.diary.paragraph))
        return s.kind === source.kind && eventSeq !== undefined && m.eventSeq === eventSeq
      }) ? [{row:r,index,legacy:historical?.status === 'legacy-submission-prefix'}] : [])
    })
  }, [referencesOpen, page, sessionKey, messages, selection, rows, row, call, cutoff, durable, eventWindow?.hasMore])
  const admitted = row && row.evidence!=='packing' && (cutoff===undefined || row.seq<=cutoff)
  const inputState = !row ? 'none' : !admitted ? 'before' : call && 'input' in call ? 'ready' : 'unavailable'
  const visibleInputs = inputState==='ready' ? messages : undefined
  const hasTools = !!(admitted && call && 'input' in call && call.input.tools?.length)
  const fixedOnly = !!(visibleInputs?.length && call?.status==='frozen' && visibleInputs.every(m=>m.source && m.source.kind!=='conscious-ocean-context'
    && m.status!=='withheld' && !m.sources?.some(s=>s.status==='withheld')))
  return { needsHistory,historyStatus,hydrate,rows,row,traceId,timeline,liveScene,mismatched,durable,events,point,current,shownEvent,visibleDecisions,call,messages,cutoff,uses,inputState,visibleInputs,hasTools,fixedOnly } as const
}
export type RequestNavigation = ReturnType<typeof useRequestNavigation>
