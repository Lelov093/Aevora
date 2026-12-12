/** Hierarchical request and source inspection within the Cognitive Space sidebar. */
import { useMemo, useState, type ReactNode } from 'react'
import type { readOceanCall } from '../call-review.ts'
import type { InputSource } from '../request-sources.ts'
import type { CognitiveSourceId } from '../types.ts'
import type { ConsciousOceanProps } from './OceanTab.tsx'
import { OceanDisclosure } from './OceanDisclosure.tsx'
import { OceanReadingDialog } from './OceanReadingDialog.tsx'
import { purposeKeys, type requestCatalogue } from './request-catalogue.ts'
import { relationLabels, type ConsciousOceanKey } from './locales.ts'
import { OceanSearch } from './OceanSearch.tsx'
import { searchText } from './scene-navigation.ts'
import { stepGlyph } from './step-feedback.ts'
import type { PackingStep } from './request-timeline.ts'
import type { ContributionKind } from './packing-journey.ts'
import css from './RequestCards.module.css'

type Translate = ConsciousOceanProps['t']
type Call = ReturnType<typeof readOceanCall>
type RequestInput = Extract<Call, { input: object }>['input']
export type RequestRow = ReturnType<typeof requestCatalogue>[number]
export type InspectorRoute =
  | { kind: 'catalogue' | 'summary' | 'sent' | 'steps' | 'decisions' | 'stage' | 'settings' | 'result' }
  | { kind: 'object'; referencesOpen?: boolean | undefined }
  | { kind: 'area'; key:string; sourceId?:string | undefined }
  | { kind: 'packing-candidate'; candidate: CognitiveSourceId }
  | { kind: 'packing-contribution'; contribution: ContributionKind }
  | { kind: 'sent-message'; position: number }
  | { kind: 'inputs'; offset: number }
  | { kind: 'input'; index: number }
  | { kind: 'invocation'; index: number; source: number }
  | { kind: 'source'; index: number; source: number; referencesOpen?: boolean | undefined }
type Navigate = (page: InspectorRoute, replace?: boolean) => void
/** Permission-filtered message available to the request inspector. */
export interface Message { role: string; content: readonly unknown[]; eventSeq?: number; source?: { kind: string } | undefined; sources?: readonly InputSource[]; status?: string }
const batch = 8
const reasons: Record<string, ConsciousOceanKey> = { 'budget-exceeded': 'whyBudget', 'candidate-limit': 'whyLimit', 'activation-policy-passed': 'whyPolicy', 'scope-and-state-match': 'whyScope', 'relevant-session-episode': 'whyEpisode',
  'scope-mismatch': 'whyScopeMismatch', 'memory-not-accepted': 'whyNotAccepted', 'memory-forgotten': 'recallDisabled',
  'memory-not-active': 'whyNotActive', 'memory-not-yet-valid': 'whyFuture', 'memory-expired': 'whyExpired',
  'memory-superseded': 'whySuperseded', 'pinned-memory':'recallPinnedWhy', 'relation-discovery':'recallViaWhy', 'relation-already-candidate':'recallKnownWhy',
  'recall-depth-limit':'recallDepth', 'recall-neighbor-limit':'recallFanout', 'recall-visit-limit':'recallVisits',
  'recall-target-unavailable':'recallUnavailable', 'recall-edge-ineligible':'recallIneligible', 'no-recall-match':'recallNoMatch',
  'memory-unknown': 'whyUnknown', 'kind-not-allowed': 'whyKind', 'memory-faded': 'whyFaded' }
function field(value: unknown, key: string): unknown { return value && typeof value === 'object' ? Reflect.get(value, key) : undefined }
function textBlock(block: unknown) { const text = field(block, 'text'); return typeof text === 'string' ? text : undefined }
function json(value: unknown) { return JSON.stringify(value, null, 2) }
/** @param m - Reviewed model input. @returns Its locale key in the ordered input list. */
export function inputCategory(m: Message): ConsciousOceanKey {
  if (m.source?.kind === 'conscious-ocean-context') return 'recallInput'
  if (m.source?.kind === 'compact-checkpoint') return 'callCompaction'
  if (m.source?.kind === 'skill-catalog') return 'skillCatalogInput'
  if (m.source?.kind === 'time-context') return 'timeContextInput'
  if (m.role === 'system') return 'systemPrompt'
  if (m.role === 'tool') return 'toolOutput'
  if (m.role === 'assistant') return 'modelMessage'
  if (m.role === 'user' && (!m.source || m.source.kind === 'user')) return 'userInput'
  return 'runtimeInput'
}
function purpose(t: Translate, row: RequestRow) { const key = purposeKeys[row.purpose]; return key ? t(key) : row.purpose }
/** @param t - Locale lookup. @param row - A selectable attempt. @returns Its user-facing identity. */
export function requestStamp(t: Translate, row: RequestRow) {
  return row.turn === undefined ? purpose(t, row) : t('callStamp', { turn: row.turn, step: row.step ?? '–', attempt: row.attempt ?? '–' })
}
function Row({ children, onClick, secondary, ...rest }: { children: ReactNode; onClick: () => void; secondary?: string | undefined; 'data-input-index'?: number; 'data-call-seq'?: number }) {
  return <button type="button" className={css.row} onClick={onClick} {...rest}><span>{children}{secondary && <small>{secondary}</small>}</span><i aria-hidden="true">›</i></button>
}
function Card({ title, children }: { title?: string | undefined; children: ReactNode }) {
  return <section className={css.card}>{title && <h4>{title}</h4>}{children}</section>
}
/** @param call - Permission-filtered request.
 * @returns Ordered message bodies and their historical source metadata.
 */
export function reviewedMessages(call: Call | undefined): Message[] {
  return readMessages(call && 'input' in call ? call.input : undefined)
}

function readMessages(input: RequestInput | undefined): Message[] {
  return input?.messages.map(m => 'message' in m ? { ...m.message, eventSeq: m.eventSeq, sources: m.sources } : m) ?? []
}
function messageBody(message: Message) {
  return message.content.map(block => textBlock(block) ?? json(block)).join('\n\n')
}
function messageRestricted(message: Message) {
  return message.status === 'withheld' || message.sources?.some(source => source.status === 'withheld')
}

function adapterReceipts(call: Call) {
  return 'adapter' in call ? (Array.isArray(call.adapter) ? call.adapter : 'input' in call.adapter ? [call.adapter] : []) : []
}

/** @param call - Permission-filtered request. @param cutoff - Last Session event visible to a step inspector.
 * @returns The same evidence and message order used in the sent reader.
 */
export function readSentSnapshot(call: Call | undefined, cutoff?: number) {
  if (!call || !('input' in call)) return undefined
  const receipt=adapterReceipts(call).findLast(r=>cutoff===undefined || r.eventSeq<=cutoff)
  const input=receipt?.input ?? call.input
  return {input,receipt,messages:readMessages(input),tools:input.tools?.length??0,hasSystemField:'system' in input && input.system!==undefined}
}

/** @param reason - Recorded packing reason. @returns Its reader-facing locale key, when known. */
export function packingReason(reason: string | undefined) {
  return reason?.startsWith('conflict-with:') ? 'whyConflict' : reason ? reasons[reason] : undefined
}

type DisclosureState = {open: ReadonlySet<string>; change: (key: string, open: boolean) => void}
type MessagePaths = {has:(position:number)=>boolean; open:(position:number)=>void}
function RequestContent({t, input, original, inspect, state, position, paths}: {
  t:Translate; input:RequestInput; original:Message[]; inspect:((index:number)=>void)|undefined; state:DisclosureState|undefined
  position:number|undefined; paths:MessagePaths|undefined
}) {
  const messages = useMemo(()=>readMessages(input),[input])
  const tools = input.tools ?? []
  const system = 'system' in input ? input.system : undefined
  function disclosure(key:string, title:string, content:()=>ReactNode) {
    const expanded = state?.open.has(key)
    return <OceanDisclosure key={key} title={title} {...(state && {
      expanded:state.open.has(key),onExpandedChange:(open:boolean)=>state.change(key,open),
    })}>{expanded!==false && content()}</OceanDisclosure>
  }
  function readMessage(message:Message, i:number) {
    const body = messageBody(message)
    const originalIndex = message.eventSeq === undefined ? i : original.findIndex(item => item.eventSeq === message.eventSeq)
    return <article key={i} className={css['sent-message']} data-sent-message={i+1}>
      <h4><small>{t('sentMessageNumber',{n:i+1})}</small>{t(inputCategory(message))}</h4>
      {position===undefined && body.length > 360
        ? disclosure('message/'+i, t('expandText'), ()=><p className={css.prose}>{body}</p>)
        : body && <p className={css.prose}>{body}</p>}
      {messageRestricted(message) && <small>{t('hiddenContent')}</small>}
      {inspect && originalIndex>=0 && original[originalIndex]?.sources?.some(source=>source.status!=='withheld') &&
        <button type="button" className={css['sent-source']} onClick={()=>inspect(originalIndex)}>{t('readMessageSources',{n:i+1})}</button>}
      {paths?.has(i) && <button type="button" className={css['sent-source']} onClick={()=>paths.open(i)}>{t('packingOpenPath')}</button>}
    </article>
  }
  if (position!==undefined) {
    const message=messages[position]
    return message ? readMessage(message,position) : <p role="status">{t('requestUnavailable')}</p>
  }
  return <>
    <section className={css['sent-index']} aria-label={t('inputParts')}>
      <strong>{t('sentMessageCount',{n:messages.length})}</strong>
      {tools.length>0 ? disclosure('tools', t('sentToolCount',{n:tools.length}), ()=><div className={css['sent-tools']}>
        {tools.map((tool,i) => <div key={i} data-tool-declaration={i+1}>
          {disclosure('tool/'+i, String(field(tool,'name') ?? t('technicalDetails')), ()=><pre>{json(tool)}</pre>)}
        </div>)}
      </div>) : <small>{t('sentToolCount',{n:0})}</small>}
      {disclosure('configuration', t('callConfig'), ()=><pre>{json('config' in input ? input.config : {
        provider:input.provider, model:input.model, maxTokens:input.maxTokens, reasoningEffort:input.reasoningEffort,
        temperature:input.temperature, stop:input.stop, purpose:input.purpose, inlineImagesOnly:input.inlineImagesOnly,
      })}</pre>)}
      {input.toolHistory !== undefined && disclosure('tool-history',t('toolChanges'),()=><pre>{json(input.toolHistory)}</pre>)}
      {system !== undefined && disclosure('system',t('systemPrompt'),()=><p className={css.prose}>{system}</p>)}
    </section>
    <div className={css['sent-list']}>
      {messages.length<=batch ? messages.map(readMessage) :
        Array.from({length:Math.ceil(messages.length/batch)},(_,group)=>{
          const start=group*batch, end=Math.min(start+batch,messages.length)
          return disclosure('group/'+group,t('sentMessagesRange',{from:start+1,to:end}),
            ()=><div className={css['sent-list']}>{messages.slice(start,end).map((message,index)=>readMessage(message,start+index))}</div>)
        })}
    </div>
  </>
}
/** @param props - Recorded step and authorized map labels.
 * @returns The stage, its reason, objects, and event reference.
 */
export function StepCard({ t, step, name, locate, compiled, primary, hideSubjects }: { t: Translate; step: PackingStep; compiled?: readonly string[] | undefined; primary?: boolean; hideSubjects?: boolean; name: (id: string) => string | undefined; locate: (id: string) => void }) {
  const a = step.activation, reason = a?.reasonCode
  const key = packingReason(reason)
  const used = field(a?.data, 'estimatedTokens'), limit = field(a?.data, 'budgetTokens')
  const order = field(a?.data, 'budgetOrder'), pool = field(a?.data, 'pool')
  const before = field(a?.data, 'usedBefore'), after = field(a?.data, 'usedAfter')
  const slots = field(a?.data, 'selectedBefore'), max = field(a?.data, 'maxCandidates')
  const method = field(a?.data, 'estimateMethod')
  const depth = field(a?.data,'depth'), revision = field(a?.data,'targetRevision')
  const relationKind = field(a?.data, 'relationKind')
  const hits = field(a?.data,'matchCount'), sourceRevision = field(a?.data,'sourceRevision')
  const feedback = field(a?.data, 'sceneFeedback')
  const support = field(feedback, 'support'), concerns = field(feedback, 'concerns')
  const estimator = method === 'utf16-quarter' ? 'estimateMemory' : method === 'utf8-half-plus-16' ? 'estimateEpisode' : method === 'custom' ? 'estimateCustom' : undefined
  const fragments = field(a?.data, 'fragmentCount')
  const explanation = typeof fragments === 'number' && a?.stage === 'activation.compiled'
    ? t('packedFragmentCount', { n: fragments })
    : a?.stage === 'activation.budget_selected' && order === undefined ? t('selectedSourceCount', { n: a.sourceRefs.length })
      : step.attached ? t('attachedFragmentCount', { n: step.attached.length })
        : step.submitted ? t('dispatchedContextCount', { n: step.submitted.length }) : undefined
  return <Card title={primary ? undefined : t(step.label)}>
    {primary && <h3 tabIndex={-1}>{t(step.label)}</h3>}
    <div className={css.prose} data-inspected-step={step.eventSeq} data-session-seq={step.sessionSeq}>
    <small>{stepGlyph(step)} · {step.sessionSeq !== undefined ? t('evidenceAt',{n:step.sessionSeq}) : t('event')+' '+step.eventSeq}</small>
    {explanation && <p>{explanation}</p>}
    {reason && reason !== 'request-direct-hit' && <p>{key ? t(key) : reason}</p>}
    {reason === 'request-direct-hit' && typeof hits === 'number' && typeof sourceRevision === 'number' && <p>{t('recallHits',{n:hits,revision:sourceRevision})}</p>}
    {typeof support === 'number' && typeof concerns === 'number' && <p>{t('sceneFeedbackCounts', { support, concerns })}</p>}
    {typeof depth === 'number' && typeof revision === 'number' && <p>{typeof relationKind === 'string' && relationLabels[relationKind] && <>{t(relationLabels[relationKind])} · </>}{t('recallHop',{n:depth,revision})}</p>}
    {typeof order === 'number' && <><strong>{t('budgetTurn', {n: order, pool: t(pool === 'diary' ? 'budgetDiary' : pool === 'episode' ? 'budgetEpisode' : 'budgetMemory')})}</strong>
      {typeof used === 'number' && <p>{t('budgetCharge', { n: used })}</p>}
      {typeof before === 'number' && typeof after === 'number' && typeof limit === 'number' && <p>{t('budgetBalance', {before, after, limit})}</p>}
      {typeof slots === 'number' && typeof max === 'number' && <small>{t('budgetSlots', {before: slots, max})}</small>}
      <OceanDisclosure title={t('budgetRecipe')}>{estimator && <p>{t(estimator)}</p>}<small>{a?.policyVersion}</small></OceanDisclosure></>}
    {order === undefined && typeof used === 'number' && typeof limit === 'number' && <p>{t('budgetUsed', { used, limit })}</p>}
    {order === undefined && (reason === 'budget-exceeded' || reason === 'candidate-limit') && <small>{t('legacyBudget')}</small>}
    {a?.stage === 'activation.relation_expanded' && a.sourceRefs.length === 2 && <p>{a.sourceRefs.map(id => name(id) ?? t('sourceMissing')).join(' → ')}</p>}
    {!hideSubjects && a && a.sourceRefs.length === 1 && name(a.sourceRefs[0]!) && <Row onClick={() => locate(a.sourceRefs[0]!)}>{name(a.sourceRefs[0]!)}</Row>}
    {!hideSubjects && a && (a.sourceRefs.length > 1 || a.sourceRefs.length === 1 && !name(a.sourceRefs[0]!)) && <OceanDisclosure title={t('matched') + ' · ' + a.sourceRefs.length}>
      {a.sourceRefs.map(id => name(id) ? <Row key={id} onClick={() => locate(id)}>{name(id)}</Row> : <small key={id}>{id}</small>)}</OceanDisclosure>}
    {(step.attached ?? compiled)?.map((id, i) => <Row key={id} onClick={() => locate(id)}>{name(id) ?? t('fragment')+' '+(i+1)}</Row>)}
    {a?.data != null && <OceanDisclosure title={t('technicalDetails')}><pre>{json(a.data)}</pre></OceanDisclosure>}
  </div></Card>
}
/** Render the differing envelope fields only after a recorded adapter receipt is opened. */
function Compare({ t, before, after }: { t: Translate; before: object; after: object }) {
  const fields = [...new Set([...Object.keys(before), ...Object.keys(after)])]
  const normalize = (value: unknown) => Array.isArray(value) ? value.map(m => field(m, 'message') ?? m) : value
  const changed = fields.filter(key => json(normalize(Reflect.get(before, key))) !== json(normalize(Reflect.get(after, key))))
  const pair = (a: unknown, b: unknown) => <div className={css.compare}>
    <section><h4>{t('admitted')}</h4><pre>{json(a) ?? '—'}</pre></section>
    <section><h4>{t('received')}</h4><pre>{json(b) ?? '—'}</pre></section></div>
  if (!changed.length) return <p>{t('receiptMatched')}</p>
  return <div className={css.stack}>{changed.map(key => {
    const a = normalize(Reflect.get(before, key)), b = normalize(Reflect.get(after, key))
    if (key === 'messages' && Array.isArray(a) && Array.isArray(b)) return <section key={key}><h4>{t('requestInputs')}</h4>
      {Array.from({ length: Math.max(a.length, b.length) }, (_, i) => json(a[i]) === json(b[i]) ? null : <OceanDisclosure key={i} title={t('inputNumber', { n: i + 1 })}>{pair(a[i], b[i])}</OceanDisclosure>)}</section>
    return <OceanDisclosure key={key} title={key}>{pair(a, b)}</OceanDisclosure>
  })}</div>
}
interface CardsProps {
  t: Translate; page: InspectorRoute; go: Navigate; rows: RequestRow[]; row: RequestRow | undefined
  call: Call | undefined; messages: Message[]; steps: PackingStep[]; point: PackingStep | undefined
  compiled?: readonly string[] | undefined
  references?: ReactNode
  choose: (row: RequestRow, index?: number) => void; selectStep: (step: PackingStep, keepReading?: boolean) => void
  name: (id: string) => string | undefined; locate: (id: string) => void; locateSource: (id: string) => void
  cutoff: number | undefined
  prepared?: readonly {text?:string; withheld?:boolean}[] | undefined
  sentSections?: DisclosureState | undefined
  messagePaths?: MessagePaths | undefined
}
/** @param props - Session-local selection, evidence and inspector history.
 * @returns One readable level of the inspection path.
 */
export function RequestCards({ t, page, go, rows, row, call, messages, steps, point, references, compiled, choose, selectStep,
  name, locate, locateSource, cutoff, prepared, sentSections, messagePaths }: CardsProps) {
  const [query,setQuery]=useState('')
  const [modal, setModal] = useState<'text' | 'compare'>()
  const composition = useMemo(() => { const counts = new Map<ConsciousOceanKey, number>(); for (const m of messages) { const key = inputCategory(m); counts.set(key, (counts.get(key) ?? 0) + 1) } return counts }, [messages])
  const group = (index: number) => go({ kind: 'inputs', offset: Math.floor(index / batch) * batch }, true)
  const openInput = (index: number) => go({ kind: 'input', index })
  if (page.kind === 'catalogue') {
    const needle=searchText(query)
    const exactNumber=/^#\d+$/.test(needle)
    const matches=rows.filter(r=>exactNumber ? needle==='#'+r.seq : !needle ||
      [requestStamp(t,r),purpose(t,r),r.prompt?.preview,String(r.seq)].some(value=>value && searchText(value).includes(needle)))
    return <div className={css.stack}><h3 tabIndex={-1}>{t('requestList')}</h3>
    <OceanSearch label={t('findRequest')} value={query} change={setQuery} clear={t('clearSearch')}/>
    {!matches.length && <p>{t(needle ? 'noMatches' : 'noCalls')}</p>}
    {matches.map((r, i) => <div key={r.seq}>{(i === 0 || r.group !== matches[i - 1]?.group) && <h4>{r.group === undefined ? t('otherCalls') : t('readerTurn', { n: r.group })}</h4>}
      <Row data-call-seq={r.seq} secondary={r.evidence === 'packing' ? t(r.closedBeforeDispatch ? 'endedBeforeDispatch' : 'packingInProgress') : r.prompt?.preview || (r.evidence === 'owner-record' ? t('callUnconfirmed') : undefined)} onClick={() => choose(r)}>{r.turn !== undefined ? requestStamp(t, r) : purpose(t, r)}</Row></div>)}</div>
  }
  if (page.kind === 'steps' || page.kind === 'decisions') return <div className={css.stack}><h3 tabIndex={-1}>{t(page.kind==='decisions' ? 'traceDecisions' : 'requestSteps')}</h3><Card>
    {!steps.length && <p>{t(page.kind==='decisions' ? 'noDecisionSources' : 'noSteps')}</p>}
    {steps.map(s => <Row key={s.eventSeq} onClick={() => selectStep(s)} secondary={point && s.eventSeq>point.eventSeq ? t('afterCursor') : s.activation?.sourceRefs.map(name).filter(Boolean).join(' · ')}>{s.eventSeq} · {t(s.label)}</Row>)}</Card></div>
  if (page.kind === 'stage') return point ? <div className={css.stack}>
    <StepCard primary t={t} step={point} name={name} locate={locate} compiled={compiled} />
    {row && <Row onClick={() => go({ kind: 'summary' })}>{t('requestTitle')}</Row>}
  </div> : <p>{t('noSteps')}</p>
  if (!row || !call) return <p>{t('requestUnavailable')}</p>
  const label = requestStamp(t, row)
  const admitted = row.evidence !== 'packing' && (cutoff === undefined || row.seq <= cutoff)
  const input = 'input' in call && admitted ? call.input : undefined
  const receipts = adapterReceipts(call)
  const receipt = admitted ? receipts.findLast(r => cutoff === undefined || r.eventSeq <= cutoff) : undefined
  if (page.kind==='sent' || page.kind==='sent-message') {
    const sent=readSentSnapshot(call)
    const finalReceipt = sent?.receipt
    const packed = 'input' in call ? call.input : undefined
    const snapshot = sent?.input
    const position = page.kind==='sent-message' ? page.position : undefined
    const dispatch = !admitted && steps.find(step=>step.sessionSeq===row.seq && step.submitted!==undefined)
    const basis = finalReceipt ? 'adapterVerified' : call.status==='legacy-submission-prefix' ? 'callLegacy'
      : 'adapter' in call && 'status' in call.adapter && call.adapter.status==='invalid-receipt' ? 'compareMissing' : 'noReceipt'
    return <div className={css.stack} data-selected-call={row.seq}>
      <header className={css.heading}><small>{label}</small>
        <h3 tabIndex={-1}>{position===undefined?t(row.evidence==='packing'?'preparedContent':'requestContent'):t('packingSentMessage',{n:position+1})}</h3>
      </header>
      {snapshot ? <>
        <div className={css['sent-basis']}><small>{t(basis)}</small>
          {dispatch && <><small>{t('sentAtDispatch')}</small>
            <button type="button" className={css.link} onClick={()=>selectStep(dispatch,true)}>{t('seekDispatch')}</button></>}
          {position===undefined && finalReceipt && packed && <button type="button" className={css.link} onClick={()=>setModal('compare')}>{t('compareInputs')}</button>}
        </div>
        {position===undefined && 'historyExclusions' in call && call.historyExclusions?.map(exclusion =>
          <small key={exclusion.replacementSeq}>{t(exclusion.wholeMessage ? 'historyRecallBlockExcluded' : 'historyRecallExcluded',
            {seq:exclusion.originalSeq})}</small>)}
        <RequestContent t={t} input={snapshot} original={messages} inspect={admitted ? openInput : undefined} state={sentSections}
          position={position} paths={messagePaths}/>
      </> : row.evidence==='packing' ? <Card>
        <p>{t(row.closedBeforeDispatch?'sentNotDispatched':'sentAwaitingDispatch')}</p>
        {prepared?.length ? prepared.map((fragment,i)=><section key={i}>
          <h4>{t('preparedFragment',{n:i+1})}</h4><p className={css.prose}>{fragment.text ?? t(fragment.withheld?'hiddenContent':'sourceMissing')}</p>
        </section>) : <small>{t('sentNoAttachments')}</small>}
      </Card> : <p role="status">{t(call.status==='owner-record'?'callUnconfirmed':'requestUnavailable')}</p>}
      {position===undefined ? <Row onClick={()=>go({kind:'summary'})}>{t('requestTitle')}</Row>
        : <Row onClick={()=>go({kind:'sent'})}>{t('openRequestContent')}</Row>}
      {modal==='compare' && finalReceipt && packed && <OceanReadingDialog title={t('compareInputs')} closeLabel={t('readClose')} description={label} close={()=>setModal(undefined)}>
        <Compare t={t} before={packed} after={finalReceipt.input}/>
      </OceanReadingDialog>}
    </div>
  }
  const restricted = messages.some(messageRestricted)
  const settlement = steps.findLast(s => (!point || s.eventSeq <= point.eventSeq) &&
    (s.status === 'failed' || s.status === 'cancelled' || s.status === 'completed' || s.label === 'attemptEnded'))
  const result = !restricted && 'result' in call && (cutoff === undefined || ('eventSeq' in call.result && call.result.eventSeq !== undefined && call.result.eventSeq <= cutoff)) ? call.result : undefined
  const resultHidden = restricted || (result && 'status' in result && result.status === 'withheld')
  const usage = !resultHidden && result && 'usage' in result ? result.usage : undefined
  function tokenCount(key: string) {
    const value = field(usage, key)
    return typeof value === 'number' ? value : '—'
  }
  function resultLabel() {
    if (resultHidden) return t('hiddenContent')
    if (settlement) return t(settlement.label)
    if (!result || result.finish === 'unknown') return t('noOutcome')
    if (result.finish === 'message') return t('attemptCompleted')
    if (result.finish === 'attempt') return t('attemptEnded')
    return result.finish === 'interrupted' ? t('attemptInterrupted') : result.finish
  }
  const message = page.kind === 'input' || page.kind === 'source' || page.kind === 'invocation' ? messages[page.index] : undefined
  const source = page.kind === 'source' || page.kind === 'invocation' ? message?.sources?.[page.source] : undefined
  const toolResult = message?.role === 'tool' && typeof field(message.source,'callId') === 'string'
  const sourceTitle = (s: InputSource) => s.kind === 'diary' && s.diary ? t('diaryParagraph',{n:s.diary.paragraph})
    : s.kind === 'system-section' || s.kind === 'runtime-section' ? t('sectionNamed',{name:s.id})
    : toolResult ? t('toolOutput') : name(s.id) ?? s.id
  const relatedInputs = message && (page.kind === 'source' || page.kind === 'input' || page.kind === 'invocation') ? messages.flatMap((other,i) => {
    const id = field(other.source,'callId'), own = field(message.source,'callId')
    const invocation = toolResult && i < page.index && other.content.find(b => field(b,'type') === 'tool-call' && field(b,'id') === own)
    const output = other.role === 'tool' && i > page.index && typeof id === 'string' && message.content.some(b => field(b,'type') === 'tool-call' && field(b,'id') === id)
    if (!invocation && !output) return []
    return [<Row key={i} onClick={() => openInput(i)} secondary={t('inputNumber',{n:i+1})}>{invocation ? t('toolInvocation',{name:String(field(invocation,'name'))}) : t('toolOutput')}</Row>]
  }) : []
  const toolLinks = toolResult && relatedInputs.length !== 1 ? [] : relatedInputs
  const body = message ? messageBody(message) : ''
  const excerpt = source?.status === 'located' && source.start !== undefined && source.end !== undefined ? body.slice(source.start, source.end) : undefined
  const system = input && 'system' in input ? input.system : undefined
  const title = page.kind === 'input' || page.kind === 'source' ? t('inputNumber', { n: page.index + 1 }) : label
  const text = page.kind === 'settings' ? system : page.kind === 'result' && !resultHidden && result && 'output' in result && Array.isArray(result.output) ? result.output.map(b => textBlock(b) ?? json(b)).join('\n\n') : excerpt ?? body
  if (page.kind === 'invocation') {
    const invocation = input && source?.status === 'located' ? source.invocation : undefined
    return <div className={css.stack} data-selected-call={row.seq}><h3 tabIndex={-1}>{t('toolCallRecord')}</h3><Card>
      {invocation ? <><strong>{invocation.name}</strong><pre>{invocation.arguments}</pre><small>{t('evidenceAt',{n:invocation.eventSeq})}</small>{toolLinks}</> : <p>{t(admitted?'sourceMissing':'beforeDispatch')}</p>}
    </Card></div>
  }
  return <div className={css.stack} data-selected-call={row.seq}>
    <header className={css.heading}><small>{page.kind === 'summary' ? purpose(t, row) : label}</small><h3 tabIndex={-1}>{page.kind === 'summary' ? label : page.kind === 'input' ? title : t(page.kind === 'source' ? 'sourceRecord' : page.kind === 'settings' ? 'requestSettings' : page.kind === 'result' ? 'requestResult' : 'requestInputs')}</h3></header>
    {!input && (page.kind==='inputs' || page.kind==='input' || page.kind==='source') && <Card><p>{t(admitted?'requestUnavailable':'beforeDispatch')}</p></Card>}
    {page.kind === 'summary' && <>
      <Card title={t('requestTitle')}>{row.prompt?.preview && <p>{row.prompt.preview}</p>}
        <small>{t(call.status === 'unavailable' && 'reason' in call && call.reason === 'identity' ? 'attemptMismatch' : row.evidence === 'packing' && row.closedBeforeDispatch && point === steps.at(-1) ? 'endedBeforeDispatch' : !admitted ? 'beforeDispatch' : call.status === 'legacy-submission-prefix' ? 'callLegacy' : call.status === 'owner-record' ? 'callUnconfirmed' : call.status === 'unavailable' ? 'requestUnavailable' : 'stageSubmitted')}</small></Card>
      <Card><Row onClick={() => go({ kind: 'steps' })} secondary={t('packingCount', { n: steps.length })}>{t('requestSteps')}</Row>
        <Row onClick={() => go({ kind: 'sent' })}>{t(row.evidence==='packing'?'openPreparedContent':'openRequestContent')}</Row>
        {input && <Row onClick={() => go({ kind: 'inputs', offset: 0 })} secondary={t('inputCount', { n: messages.length })}>{t('requestInputs')}</Row>}
        {input && <Row onClick={() => go({ kind: 'settings' })}>{t('requestSettings')}</Row>}
        {admitted && 'result' in call && <Row onClick={() => go({ kind: 'result' })} secondary={resultLabel()}>{t('requestResult')}</Row>}</Card>
      {input && <Card title={t('inputParts')}>{Array.from(composition, ([key, n]) => <div className={css.stat} key={key}><span>{t(key)}</span><b>{n}</b></div>)}</Card>}
      {call.status === 'owner-record' && admitted && call.evidence && <OceanDisclosure title={t('sourceRecord')}><pre>{json(call.evidence)}</pre></OceanDisclosure>}
    </>}
    {page.kind === 'inputs' && input && <><Card><div className={css.nav}><button onClick={() => group(0)}>{t('inputFirst')}</button>
      {messages.some(m => row.prompt !== undefined && m.eventSeq === row.prompt.seq) && <button onClick={() => openInput(messages.findIndex(m => m.eventSeq === row.prompt?.seq))}>{t('inputPrompt')}</button>}
      {messages.length > 0 && <button onClick={() => openInput(messages.length - 1)}>{t('inputLast')}</button>}</div>
      {messages.slice(page.offset, page.offset + batch).map((m, i) => <Row data-input-index={page.offset + i + 1} key={i} onClick={() => openInput(page.offset + i)} secondary={m.content.map(textBlock).find(Boolean)?.slice(0, 90)}>{page.offset + i + 1} · {t(inputCategory(m))}</Row>)}
      {messages.length > batch && <div className={css.pager}><button aria-label={t('groupPrev')} disabled={!page.offset} onClick={() => group(page.offset - batch)}>‹</button><span>{page.offset + 1}–{Math.min(messages.length, page.offset + batch)} / {messages.length}</span><button aria-label={t('groupNext')} disabled={page.offset + batch >= messages.length} onClick={() => group(page.offset + batch)}>›</button></div>}</Card></>}
    {page.kind === 'input' && input && message && <>
      <nav className={css.pager} aria-label={t('requestInputs')}><button type="button" aria-label={t('previousInput')} disabled={page.index===0} onClick={()=>go({kind:'input',index:page.index-1},true)}>‹</button>
        <span>{page.index+1} / {messages.length}</span><button type="button" aria-label={t('nextInput')} disabled={page.index+1>=messages.length} onClick={()=>go({kind:'input',index:page.index+1},true)}>›</button></nav>
      <Card title={t(inputCategory(message))}><p className={css.prose}>{body.slice(0, 480)}{body.length > 480 ? '…' : ''}</p>{body.length > 480 && <button className={css.link} onClick={() => setModal('text')}>{t('readLarge')}</button>}
        {(message.status === 'withheld' || message.sources?.some(s => s.status === 'withheld')) && <small>{t('hiddenContent')}</small>}</Card>
      <Card title={t('inputSource')}>{message.sources?.length ? message.sources.map((s, i) => <Row key={i} onClick={() => go({ kind: 'source', index: page.index, source: i })} secondary={s.revision !== undefined ? t('sourceVersion', { n: s.revision }) : undefined}>{s.status === 'withheld' ? t('hiddenContent') : sourceTitle(s)}</Row>) : <small>{t('sourceMissing')}</small>}</Card>
      {toolResult && message.sources?.some(s => s.invocation) ? <Card>{message.sources.map((s,i) => s.invocation && <Row key={i} onClick={()=>go({kind:'invocation',index:page.index,source:i})}>{t('toolInvocation',{name:s.invocation.name})}</Row>)}</Card> : !!toolLinks.length && <Card>{toolLinks}</Card>}
    </>}
    {page.kind === 'source' && input && source && <Card title={source.status === 'withheld' ? t('inputSource') : sourceTitle(source)}>
      {source.status === 'withheld' ? <p>{t('hiddenContent')}</p> : <>{source.status === 'detail-missing' && <p>{t('sourceMissing')}</p>}{excerpt && <p className={css.prose}>{excerpt.slice(0, 480)}</p>}{(excerpt?.length ?? 0) > 480 && <button className={css.link} onClick={() => setModal('text')}>{t('readLarge')}</button>}{name(source.id) && <Row onClick={() => locateSource(source.id)}>{t('jumpToScene')}</Row>}</>}
      {source.status !== 'withheld' && <>
        {source.diary && <p>{t('diaryPageAt',{n:source.diary.pageSeq,paragraph:source.diary.paragraph})}{source.diary.replySeq !== undefined && <> · {t('diaryReplyAt',{n:source.diary.replySeq})}</>}</p>}
        {message?.eventSeq !== undefined && <small>{t('inputAt',{n:message.eventSeq})}</small>}
        {source.paragraphText !== undefined && <OceanDisclosure title={t('originalParagraph')}><p className={css.prose}>{source.paragraphText}</p></OceanDisclosure>}
        {source.invocation ? <Row onClick={()=>go({kind:'invocation',index:page.index,source:page.source})}>{t('toolInvocation',{name:source.invocation.name})}</Row> : toolResult && (toolLinks.length ? toolLinks : <small>{t('invocationMissing')}</small>)}
        {references}
      </>}
      <small>{source.revision !== undefined ? t('sourceVersion', { n: source.revision }) : null} {source.eventSeqs?.map(n => t('evidenceAt', { n })).join(' · ')}</small>
      <OceanDisclosure title={t('technicalDetails')}><pre>{json(source)}</pre></OceanDisclosure></Card>}
    {page.kind === 'settings' && input && <><Card title={t('requestSettings')}>{system && <button className={css.link} onClick={() => setModal('text')}>{t('systemPrompt')} · {t('readLarge')}</button>}
      {Object.entries(input).filter(([key]) => key !== 'messages' && key !== 'system').map(([key, value]) => <OceanDisclosure key={key} title={t(({ config: 'callConfig', tools: 'callTools', toolHistory: 'toolChanges', provider: 'modelProvider', model: 'callModel' } as Record<string, ConsciousOceanKey>)[key] ?? 'technicalDetails') + (['config', 'tools', 'toolHistory', 'provider', 'model'].includes(key) ? '' : ' · ' + key)}><pre>{json(value)}</pre></OceanDisclosure>)}</Card>
      <Card title={t('received')}>{receipt ? <Row onClick={() => setModal('compare')}>{t('compareInputs')}</Row> : <small>{t('adapter' in call && 'status' in call.adapter && call.adapter.status === 'invalid-receipt' ? 'compareMissing' : 'noReceipt')}</small>}</Card></>}
    {page.kind === 'result' && <Card title={t('requestResult')}><p>{resultLabel()}{settlement?.sessionSeq !== undefined && <small>{t('evidenceAt', { n: settlement.sessionSeq })}</small>}</p>{text && <p className={css.prose}>{text.slice(0, 480)}</p>}{(text?.length ?? 0) > 480 && <button className={css.link} onClick={() => setModal('text')}>{t('readLarge')}</button>}{result && !resultHidden && <OceanDisclosure title={t('technicalDetails')}><pre>{json(result)}</pre></OceanDisclosure>}</Card>}
    {page.kind === 'result' && !resultHidden && <Card title={t('fullUsage')}>{usage ? t('usageNumbers', {
      input: tokenCount('inputTokens'), output: tokenCount('outputTokens'), total: tokenCount('totalTokens'),
    }) : t('usageMissing')}</Card>}
    {modal && <OceanReadingDialog title={t(modal === 'compare' ? 'compareInputs' : 'readLarge')} closeLabel={t('readClose')}
      description={label + (page.kind === 'input' ? ' · ' + title : '')} close={() => setModal(undefined)}>
      {modal === 'compare' && receipt && input ? <Compare t={t} before={input} after={receipt.input} /> : <div className={css.fullText}>{text}</div>}</OceanReadingDialog>}
  </div>
}
