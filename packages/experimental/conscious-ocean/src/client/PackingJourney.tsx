/** The recorded packing journey in the left directory and on the map. */
import type { ConsciousOceanProps } from './OceanTab.tsx'
import type { ConsciousOceanKey } from './locales.ts'
import { OceanDisclosure } from './OceanDisclosure.tsx'
import { packingReason } from './RequestCards.tsx'
import { contributionTitles, phaseTitles, type PackingCandidate, type PackingContribution, type PackingJourney as Journey } from './packing-journey.ts'
import type { PackingStep } from './request-timeline.ts'
import { stepGlyph } from './step-feedback.ts'
import css from './PackingJourney.module.css'

type T = ConsciousOceanProps['t']
const states = {
  discovered:'packingFound',assessed:'packingAssessed',activated:'packingActivated',selected:'packingSelected',
  compiled:'fragmentCompiled',attached:'packingAttached',submitted:'fragmentSubmitted',denied:'packingRejected',omitted:'packingOmitted',
} as const satisfies Record<PackingCandidate['state'],ConsciousOceanKey>

/** @param t - Locale. @param candidate - Observed candidate. @returns Its current, readable status. */
export function candidateState(t:T,candidate:PackingCandidate) { return t(states[candidate.state]) }

/** @param candidate - Observed candidate. @returns The most recent reason with a reader-facing translation. */
export function candidateReason(candidate:PackingCandidate) {
  return candidate.evidence.map(step=>step.activation?.reasonCode).findLast(reason=>packingReason(reason)!==undefined)
}

/** @param t - Locale. @param reason - Recorded reason code. @returns The reader-facing reason when available. */
export function candidateReasonText(t:T,reason:string|undefined) {
  const key=reason==='memory-forgotten'?'packingForgotten':packingReason(reason)
  return key && t(key)
}

/** @param t - Locale. @param candidates - Candidate list visible at the cursor. @returns Its heading. */
export function candidateGroup(t:T,candidates:readonly PackingCandidate[]) {
  return t(candidates.every(candidate=>candidate.id.startsWith('memory:'))?'packingMemoryCandidates':'packingCandidates')
}

interface CandidateLinks {
  t:T
  candidates: readonly PackingCandidate[]
  selected: PackingCandidate | undefined
  point?: PackingStep | undefined
  name:(candidate:PackingCandidate)=>string|undefined
  open:(candidate:PackingCandidate)=>void
  location:'directory'|'canvas'|'stage'
}

/** @param props - Allowed labels, current states and selection. @returns Candidate controls in recorded order. */
export function PackingCandidateLinks({t,candidates,selected,point,name,open,location}:CandidateLinks) {
  function items(entries:readonly PackingCandidate[]) {
    return entries.map(candidate=>{
      const heading=t('packingCandidate',{n:candidate.ordinal})
      const subject=name(candidate)
      const status=candidateState(t,candidate)
      const reason=candidateReasonText(t,candidateReason(candidate))
      return <button type="button" className={css.item} key={candidate.id} aria-pressed={selected?.id===candidate.id}
        data-packing-candidate={candidate.ordinal} data-packing-location={location} data-candidate-state={candidate.state}
        data-packing-current={point && (candidate.attachment===point || candidate.evidence.includes(point)) || undefined} onClick={()=>open(candidate)}>
        <span>{heading}{subject && location!=='canvas' ? ' · '+subject : ''}</span>
        <small>{status}{reason && location!=='canvas' && (candidate.state==='denied'||candidate.state==='omitted') ? ' · '+reason : ''}</small>
      </button>
    })
  }
  return <div className={css.rows}>{items(candidates.slice(0,8))}
    {candidates.length>8 && <OceanDisclosure title={t('moreReferences')}>{items(candidates.slice(8))}</OceanDisclosure>}
  </div>
}

/** @param t - Locale. @param contribution - Observed contribution. @returns Its size or current state. */
export function contributionCaption(t:T,contribution:PackingContribution) {
  if (!contribution.sent) return t('packingAttached')
  if (contribution.tools) return t('sentToolCount',{n:contribution.tools})
  if (contribution.positions.length===1) return t('sentMessageNumber',{n:contribution.positions[0]!+1})
  return contribution.positions.length ? t('sentMessageCount',{n:contribution.positions.length}) : t('fragmentSubmitted')
}

interface ContributionLinks {
  t:T
  contributions: Iterable<PackingContribution>
  selected?: PackingContribution | undefined
  open:(contribution:PackingContribution)=>void
}

/** @param props - Evidence-backed contribution links. @returns Their reader-facing list. */
export function PackingContributionLinks({t,contributions,selected,open}:ContributionLinks) {
  return <div className={css.rows}>{[...contributions].map(contribution=>
    <button type="button" className={css.item} key={contribution.kind} aria-pressed={selected?.kind===contribution.kind}
      data-packing-contribution={contribution.kind} onClick={()=>open(contribution)}>
      <span>{t(contributionTitles[contribution.kind])}</span><small>{contributionCaption(t,contribution)}</small>
    </button>)}</div>
}

export interface PackingControls {
  journey: Journey
  point: PackingStep | undefined
  candidate: PackingCandidate | undefined
  contribution: PackingContribution | undefined
  name:(candidate:PackingCandidate)=>string|undefined
  chooseCandidate:(candidate:PackingCandidate)=>void
  chooseContribution:(contribution:PackingContribution)=>void
}

/** @param props - Navigation for the current phase, decisions and input contributions. @returns The request directory. */
export function PackingDirectory({t,point,seek,controls}: {t:T;point:PackingStep|undefined;seek:(step:PackingStep)=>void;controls:PackingControls}) {
  const {journey,candidate,contribution,name,chooseCandidate,chooseContribution}=controls
  const active=journey.activePhase
  const steps=active ? journey.phases.get(active)?.filter(step=>step.eventSeq<=(point?.eventSeq??-1)) ?? [] : []
  const groupLabel=journey.candidates.length>0 && candidateGroup(t,journey.candidates)+' · '+journey.candidates.length
  const candidates=<PackingCandidateLinks t={t} candidates={journey.candidates} selected={candidate} point={point}
    name={name} open={chooseCandidate} location="directory"/>
  return <div className={css.directory} data-packing-directory>
    <div className={css.phases}>{[...journey.phases].map(([key,phaseSteps])=>
      <button type="button" className={css.phase} data-packing-phase={key} aria-current={key===active||undefined}
        key={key} onClick={()=>seek(key===active && point ? point : phaseSteps[0]!)}>{t(phaseTitles[key])}
        <span aria-hidden="true">{key===active?'·':'›'}</span>
      </button>)}</div>
    {groupLabel && (active==='dispatch'||active==='outcome') && !candidate
      ? <OceanDisclosure title={groupLabel}>{candidates}</OceanDisclosure>
      : groupLabel && <section className={css.group}><h3>{groupLabel}</h3>{candidates}</section>}
    {journey.contributions.size>0 && <section className={css.group}>
      <h3>{t('packingSources')}</h3>
      <PackingContributionLinks t={t} contributions={journey.contributions.values()} selected={contribution} open={chooseContribution}/>
    </section>}
    {steps.length>0 && <div className={css.steps} aria-label={t('replaySteps')}>{steps.map(step=>
      <button key={step.eventSeq} type="button" className={css.step} data-nav-step={step.eventSeq} aria-current={step===point||undefined}
        onClick={()=>seek(step)}><span><i aria-hidden="true">{stepGlyph(step)}</i> {t(step.label)}</span>
        {step===point && <small>{t('directoryCurrentStep')}</small>}</button>)}</div>}
  </div>
}

/** @param props - The observed phase and selection. @returns The current candidate markers or contribution action on the canvas. */
export function PackingCanvasGuide({t,controls}: {t:T;controls:PackingControls}) {
  const {journey,point,candidate,contribution,name,chooseCandidate,chooseContribution}=controls
  const active=journey.activePhase
  const shown=contribution ?? journey.contributions.get('recall') ?? journey.contributions.values().next().value
  if (!contribution && (active==='recall' || candidate && !candidate.attachment)) {
    if (!journey.candidates.length) return null
    return <section className={css.guide} data-packing-canvas aria-label={candidateGroup(t,journey.candidates)}>
      <h3>{candidateGroup(t,journey.candidates)}</h3>
      <PackingCandidateLinks t={t} candidates={journey.candidates} selected={candidate} point={point} name={name} open={chooseCandidate} location="canvas"/>
    </section>
  }
  if (!shown) return null
  return <section className={css.guide} data-packing-canvas aria-label={t('packingPath')}>
    <h3>{t('packingPath')}</h3>
    <button type="button" className={css.path} data-canvas-contribution={shown.kind} onClick={()=>chooseContribution(shown)}>
      <span>{t(contributionTitles[shown.kind])} <i aria-hidden="true">→</i> {t('aggregationCore')}</span>
      <small>{contributionCaption(t,shown)}</small>
    </button>
  </section>
}
