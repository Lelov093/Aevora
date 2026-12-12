/** Details and recorded links for one object beside the active map. */
import { useMemo } from 'react'
import type { ActivationTraceEvent, CognitiveNode, SourceEvidence } from '../types.ts'
import { decisionSubjects } from '../scene-projection.ts'
import type { ConsciousOceanProps } from './OceanTab.tsx'
import type { DisplayProjection } from './display-projection.ts'
import type { OceanDescriptor } from './recursive-view.ts'
import type { RequestNavigation } from './use-request-navigation.ts'
import { activationStatus, canEnter, evidenceKeys, sourceStates } from './object-presentation.ts'
import { activationLabel, relationLabels, sourceTypeLabel, stageLabels as stages, type ConsciousOceanKey } from './locales.ts'
import { StepCard, type InspectorRoute } from './RequestCards.tsx'
import { attachedFragmentText, type PackingStep } from './request-timeline.ts'
import { OceanDisclosure } from './OceanDisclosure.tsx'
import css from './OceanTab.module.css'

type Translate = ConsciousOceanProps['t']
interface ObjectDetailsProps {
  references?: import('react').ReactNode
  explanation?: import('react').ReactNode
  t:Translate; visibleRecord:OceanDescriptor|undefined; full:DisplayProjection|undefined; inspectorEvent:ActivationTraceEvent|undefined
  submissionConfirmed:boolean; sessionKey:string|undefined; request:RequestNavigation; historyComplete:boolean
  go:(route:InspectorRoute)=>void; locate:(id:string)=>void; enter:(id:string)=>void
  selectEvent:(event:PackingStep)=>void; sceneName:(id:string)=>string|undefined; statusKey:ConsciousOceanKey; emptyModeText:string|undefined
}
/** @param props - Selected object, request evidence and the existing navigation handlers. @returns Object text, evidence and related readings. */
export function ObjectInspector({t,explanation,references,visibleRecord,full,inspectorEvent,submissionConfirmed,sessionKey,request,historyComplete,go,locate,enter,selectEvent,sceneName,statusKey,emptyModeText}:ObjectDetailsProps) {
  const { row,events,messages,durable,cutoff,shownEvent } = request
  const fragment = visibleRecord?.kind==='fragment' ? visibleRecord.id : undefined
  const inputIndex = fragment && (cutoff===undefined || (row && row.seq<=cutoff)) ? messages.findIndex(m=>{
    const ids=m.source && Reflect.get(m.source,'fragmentIds')
    return Array.isArray(ids) && ids.includes(fragment)
  }) : -1
  const linkedMessage=messages[inputIndex]
  const linkedSource=linkedMessage?.sources?.find(s=>s.fragmentId===fragment)
    ?? linkedMessage?.sources?.find(s=>visibleRecord?.kind==='fragment'&&visibleRecord.item.sourceRefs.some(id=>id===s.id))
  const block=linkedMessage?.content[0]
  const linkedBody=block && typeof block==='object' && 'text' in block && typeof block.text==='string' ? block.text : undefined
  const fragmentText=linkedBody && linkedSource?.status==='located'
    && linkedSource.start!==undefined && linkedSource.end!==undefined ? linkedBody.slice(linkedSource.start,linkedSource.end) : undefined
  const attachedText = useMemo(() => {
    const attachment = fragment && events.findLast(e => e.eventSeq <= (shownEvent ?? -1) && e.attached?.includes(fragment))
    return attachment && fragment ? attachedFragmentText(durable, attachment, fragment, historyComplete) : undefined
  }, [fragment, events, shownEvent, durable, historyComplete])
  const decisions = visibleRecord?.kind==='source' ? events.filter(e=>e.eventSeq<=(shownEvent??-1)&&e.activation?.sourceRefs.some(id=>id===visibleRecord.id)) : []
  const subjectDecisions = decisions.filter(e => e.activation && decisionSubjects(e.activation).some(id => id === visibleRecord?.id))
  const sourceDecision = subjectDecisions.findLast(e => e.activation?.candidateState === 'denied' || e.activation?.candidateState === 'omitted'
    || (e.activation?.data && typeof e.activation.data === 'object' && 'budgetOrder' in e.activation.data))
    ?? subjectDecisions.findLast(e => e.activation?.stage === 'activation.budget_selected') ?? subjectDecisions.at(-1)
  const relations = visibleRecord?.kind === 'source' ? full?.relations.filter(r => r.fromId === visibleRecord.id || r.toId === visibleRecord.id) : undefined
  const discovery = subjectDecisions.find(e => ['relation-discovery','request-direct-hit','pinned-memory'].includes(e.activation?.reasonCode ?? ''))
  const relationDecision=decisions.findLast(e=>e.activation?.stage==='activation.relation_expanded')

  return <>
        {visibleRecord?.kind==='aggregation-core' && sessionKey && <button type="button" className={css['request-entry']} onClick={()=>go({kind:row?'summary':'steps'})}>{t(row?'requestTitle':'requestSteps')} <span aria-hidden="true">›</span></button>}
        {visibleRecord ? <Inspector t={t} record={visibleRecord} projection={full} event={inspectorEvent}
          submissionConfirmed={submissionConfirmed} enter={enter} locate={locate} /> : <>
          <p className={css['inspector-copy']}>{t(full ? 'statusUnavailable' : statusKey)}</p>
          {inspectorEvent && <>
            <p className={css['inspector-copy']}>{t(activationLabel(inspectorEvent))}</p>
            <OceanDisclosure title={t('technicalDetails')}>
              <InspectorFacts t={t} facts={eventFacts(inspectorEvent)} />
            </OceanDisclosure>
          </>}
        </>}
        {explanation}
        {fragment && sessionKey && <div className={css['object-call']}>
          {inputIndex>=0 ? <><p>{(fragmentText ?? attachedText?.text)?.slice(0,240) ?? t(linkedSource?.status==='withheld'?'hiddenContent':'sourceMissing')}</p>
          <button type="button" onClick={()=>go({kind:'input',index:inputIndex})}>{t('linkedInput')} · {inputIndex+1}</button>{linkedSource && linkedMessage?.sources && linkedSource.status!=='withheld' && <button type="button" onClick={()=>go({kind:'source',index:inputIndex,source:linkedMessage.sources!.indexOf(linkedSource)})}>{t('sourceRecord')}</button>}</> : <>{attachedText?.text && <p>{attachedText.text}</p>}<small>{t(attachedText?.withheld ? 'hiddenContent' : attachedText?.text ? 'packingAttached' : 'sourcePositionMissing')}</small></>}
        </div>}
        {visibleRecord?.kind === 'source' && sessionKey && references}
        {relations && relations.length > 0 && <OceanDisclosure title={t('linkedSources', { n: relations.length })}>
          {relations.map(r => <button type="button" key={r.id} className={css['request-entry']} onClick={() => locate(r.fromId === visibleRecord?.id ? r.toId : r.fromId)}>
            <span>{sceneName(r.fromId)} → {sceneName(r.toId)}<small>{t(relationLabels[r.kind] ?? 'relation_related_to')} · {t(r.state === 'active' ? 'relationChecked' : 'relationDormant')}</small></span>
          </button>)}
        </OceanDisclosure>}
        {discovery && discovery !== sourceDecision && <button type="button" className={css['request-entry']} onClick={()=>selectEvent(discovery)}>{t(discovery.label)} ›</button>}
        {relationDecision && relationDecision!==sourceDecision && relationDecision!==discovery && <button type="button" className={css['request-entry']} onClick={()=>selectEvent(relationDecision)}>{t(relationDecision.label)} ›</button>}
        {sourceDecision && <StepCard t={t} step={sourceDecision} name={sceneName} locate={locate}/>}
        {sessionKey && row && visibleRecord?.kind!=='aggregation-core' && <button type="button" className={css['request-entry']} onClick={()=>go({kind:'summary'})}>{t('requestTitle')} <span aria-hidden="true">›</span></button>}
        {emptyModeText && <p className={css['inspector-copy']}>{emptyModeText}</p>}</>

}

type InspectorFact = readonly [ConsciousOceanKey, string | number | undefined]

const sourceKinds: Record<SourceEvidence['sourceKind'], ConsciousOceanKey> = {
  'user-confirmation': 'sourceUserConfirmation', 'session-event': 'sourceSessionEvent', external: 'sourceExternal', unknown: 'sourceUnknown',
}
function memoryStatus(detail: CognitiveNode | undefined): ConsciousOceanKey | undefined {
  if (detail?.deletionState === 'deleted') return 'memoryDeleted'
  if (detail?.deletionState === 'delete_pending') return 'memoryDeletionPending'
  if (detail?.recallState === 'forgotten') return 'recallDisabled'
  if (detail?.validityState === 'superseded') return 'memorySuperseded'
  if (detail?.validityState === 'expired') return 'memoryExpired'
  if (detail?.admissionState === 'candidate') return 'memoryPending'
  if (detail?.admissionState === 'rejected') return 'memoryRejected'
  if (detail?.admissionState === 'accepted') return 'memoryStored'
  return undefined
}

function eventFacts(event: ActivationTraceEvent): InspectorFact[] {
  return [['event', event.eventSeq], ['activation', event.stage], ['sourceId', event.sourceRefs.join(', ')], ['provenance', event.reasonCode]]
}

function InspectorFacts({ t, facts }: { t: Translate; facts: readonly InspectorFact[] }) {
  return <dl className={css.facts}>
    {facts.filter(([, value]) => value !== undefined && value !== '').map(([key, value]) => <div key={key}>
      <dt>{t(key)}</dt><dd>{value}</dd>
    </div>)}
  </dl>
}

function Inspector({ t, record, projection, event, submissionConfirmed, enter, locate }: {
  t: Translate
  record: OceanDescriptor
  projection: DisplayProjection | undefined
  event: ActivationTraceEvent | undefined
  submissionConfirmed: boolean
  enter: (id: string) => void
  locate: (id: string) => void
}) {
  const facts: InspectorFact[] = [['objectId', record.id], ['provenance', record.item.evidence]]
  const statuses: string[] = []
  const manifests = record.kind === 'aggregation-core' ? projection?.contextFragments ?? [] : []
  let heading = record.item.label
  let summary: string | undefined
  let evidence: readonly SourceEvidence[] | undefined
  let sourceRefs: readonly string[] = []
  let linkedFragment: string | undefined

  if (record.kind === 'source') {
    const { detail, state, regionId, neighborhoodId } = record.item
    heading = t(sourceTypeLabel(detail?.kind))
    summary = record.item.summary?.trim() ? record.item.summary : t('sourceContentUnavailable')
    evidence = detail?.evidence ?? []
    if (detail?.scope === 'user') statuses.push(t('userMemory'))
    else if (detail?.scope?.startsWith('workspace:')) statuses.push(t('workspaceMemory'))
    const stateKey = memoryStatus(detail)
    if (stateKey) statuses.push(t(stateKey))
    if (state !== 'idle') statuses.push(t('sourceTraceState', { state: t(sourceStates[state]) }))
    facts.push(['region', regionId], ['neighborhood', neighborhoodId], ['revision', detail?.revision], ['scope', detail?.scope],
      ['state', state], ['sourceKind', detail?.kind], ['validity', detail?.validityState], ['storage', detail?.storageTier], ['recall', detail?.recallState],
      ['admission', detail?.admissionState], ['deletion', detail?.deletionState], ['epistemic', detail?.epistemicState],
      ['evidenceSources', detail?.evidence?.length])
    linkedFragment = projection?.contextFragments.find(item => item.sourceRefs.includes(record.id))?.id
  } else if (record.kind === 'projection') {
    const { sourceId, eventSeq, stage, state } = record.item
    const decision = projection?.traceEvents.find(item => item.eventSeq === eventSeq)
    statuses.push(t(decision ? activationLabel(decision) : stages[stage]))
    sourceRefs = [sourceId]
    facts.push(['sourceId', sourceId], ['event', eventSeq], ['activation', stage], ['state', state])
  } else if (record.kind === 'fragment') {
    const { detail, status, order, estimatedTokens } = record.item
    sourceRefs = record.item.sourceRefs
    const submission = detail?.submitted ?? (status === 'submitted' ? 'yes' : 'unknown')
    const compiled = detail?.compiled ?? (status === 'unknown' ? undefined : true)
    summary = t('fragmentSummary', { count: new Set(sourceRefs).size })
    statuses.push(t(compiled === undefined ? 'statusUnknown' : compiled ? 'fragmentCompiled' : 'notCompiled'),
      t(submission === 'yes' ? 'fragmentSubmitted' : submission === 'no' ? 'fragmentNotSubmitted' : 'submissionUnconfirmed'))
    facts.push(['revision', detail?.sourceRevision], ['fragmentOrder', order], ['sourceId', sourceRefs.join(', ')], ['estimatedTokens', estimatedTokens],
      ['state', status], ['compiled', compiled === undefined ? undefined : String(compiled)], ['submission', submission])
  } else if (record.kind === 'packet') {
    const { detail } = record.item
    sourceRefs = record.item.sourceRefs
    facts.push(['sourceId', sourceRefs.join(', ')], ['sourceKind', detail?.sourceKind], ['sourceSessionId', detail?.sessionId],
      ['event', detail?.eventSeq], ['externalSourceId', detail?.externalSourceId])
    if (detail) statuses.push(t(sourceKinds[detail.sourceKind]))
    if (record.item.evidence === 'unavailable') summary = t('packetUnavailable')
  } else if (record.kind === 'aggregation-core') {
    summary = t('coreSummary', { fragments: manifests.length, sources: new Set(manifests.flatMap(fragment => fragment.sourceRefs)).size })
    statuses.push(t(activationStatus[record.item.status]), t(submissionConfirmed ? 'fragmentSubmitted' : 'submissionUnconfirmed'))
    facts.push(['traceId', projection?.traceId], ['activation', record.item.status], ['submission', submissionConfirmed ? 'yes' : 'unknown'])
  } else if (record.kind === 'region') {
    summary = t('regionSummary', {
      neighborhoods: projection?.neighborhoods.filter(item => item.regionId === record.id).length ?? 0,
      sources: projection?.sources.filter(item => item.regionId === record.id).length ?? 0,
    })
  } else if (record.kind === 'neighborhood') {
    summary = t('sourceCount', { count: projection?.sources.filter(item => item.neighborhoodId === record.id).length ?? 0 })
    facts.push(['region', record.item.regionId])
  }

  const related = [...new Set(sourceRefs)].map(id => projection?.sources.find(source => source.id === id)).filter(item => item !== undefined)
  const firstRelated = related[0]
  const linkedRevision = projection?.contextFragments.find(fragment => sourceRefs.some(id => fragment.sourceRefs.includes(id)))?.detail?.sourceRevision
  const linkedText = record.kind === 'projection' && linkedRevision !== undefined && firstRelated?.detail?.revision === linkedRevision
    ? firstRelated.summary?.trim() : undefined
  const canViewSource = evidence !== undefined || sourceRefs.length > 0
  if (statuses.length === 0 || record.item.evidence === 'simulated' || record.item.evidence === 'unavailable') {
    statuses.push(t(evidenceKeys[record.item.evidence]))
  }

  return <>
    <div className={css['inspector-primary']} data-selected-object={record.id}>
      <h3>{heading}</h3>
      {summary && <p className={css['inspector-body']}>{summary}</p>}
      {linkedText && <>
        <span className={css['inspector-copy']}>{t('linkedSourceText')}</span>
        <p className={css['inspector-body']}>{linkedText}</p>
      </>}
      <div className={css['inspector-status']}>{[...new Set(statuses)].map(status => <span key={status}>{status}</span>)}</div>
    </div>
    {event && <p className={css['inspector-copy']}>{t('event')} · {t(activationLabel(event))}</p>}
    {(canViewSource || canEnter(record) || linkedFragment) && <div className={css['inspector-actions']}>
      {firstRelated && related.length === 1 && <button type="button" onClick={() => locate(firstRelated.id)}>{t('viewSource')}</button>}
      {canViewSource && related.length !== 1 && <OceanDisclosure title={t('viewSource')}>
        {evidence && evidence.length > 0 && <ul className={css['source-evidence']}>
          {evidence.map((item, index) => <li key={`${item.sourceKind}:${index}`}>{t(sourceKinds[item.sourceKind])}</li>)}
        </ul>}
        {related.map(source => <button type="button" key={source.id} onClick={() => locate(source.id)}>{source.label}</button>)}
        {(!evidence || evidence.length === 0) && related.length === 0 && <p className={css['inspector-copy']}>{t('sourceEvidenceUnavailable')}</p>}
      </OceanDisclosure>}
      {canEnter(record) && <button type="button" onClick={() => enter(record.id)}>{t('openRecursive')}</button>}
      {linkedFragment && <button type="button" onClick={() => locate(linkedFragment)}>{t('openFragment')}</button>}
    </div>}
    {manifests.length > 0 && <OceanDisclosure title={t('manifest')+' · '+manifests.length}><div className={css['context-manifest']}>
      {manifests.map(item => <button type="button" key={item.id} className={css['context-manifest-row']} onClick={() => locate(item.id)}>
        <span>{item.label}</span><em>{t('sourceCount', { count: new Set(item.sourceRefs).size })}</em>
      </button>)}
    </div></OceanDisclosure>}
    <OceanDisclosure title={t('technicalDetails')}>
      <InspectorFacts t={t} facts={facts} />
      {evidence?.map((item, index) => <InspectorFacts key={`${item.sourceKind}:${index}`} t={t} facts={[
        ['sourceKind', item.sourceKind], ['sourceSessionId', item.sessionId], ['event', item.eventSeq], ['externalSourceId', item.externalSourceId],
      ]} />)}
      {event && <InspectorFacts t={t} facts={eventFacts(event)} />}
    </OceanDisclosure>
  </>
}
