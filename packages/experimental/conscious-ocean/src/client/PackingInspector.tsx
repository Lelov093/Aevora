/** Recorded candidate, stage, and contribution details in the existing inspector. */
import type { ReactNode } from 'react'
import type { ConsciousOceanProps } from './OceanTab.tsx'
import type { PackingCandidate, PackingContribution } from './packing-journey.ts'
import { contributionTitles, packingPhase, phaseTitles } from './packing-journey.ts'
import { PackingCandidateLinks, PackingContributionLinks, candidateGroup, candidateReason, candidateReasonText, candidateState, contributionCaption, type PackingControls } from './PackingJourney.tsx'
import type { PackingStep } from './request-timeline.ts'
import { StepCard } from './RequestCards.tsx'
import css from './RequestCards.module.css'

type T = ConsciousOceanProps['t']

function Action({children,run}:{children:ReactNode;run:()=>void}) {
  return <button type="button" className={css.row} onClick={run}><span>{children}</span><i aria-hidden="true">›</i></button>
}

function MessageLinks({t,positions,read}:{t:T;positions:readonly number[];read:(position:number)=>void}) {
  return <>{positions.map(position=><Action key={position} run={()=>read(position)}>{t('packingReadMessage',{n:position+1})}</Action>)}</>
}

/** @param props - Active replay step and its evidenced subjects. @returns The stage explanation inside the inspector. */
export function PackingStage({t,point,prompt,controls,locate,name,compiled,summary}: {
  t:T; point:PackingStep; prompt:string|undefined; controls:PackingControls; locate:(id:string)=>void
  name:(id:string)=>string|undefined; compiled:readonly string[]|undefined; summary:()=>void
}) {
  const {journey,chooseCandidate,chooseContribution}=controls
  const phase=packingPhase(point)
  const involved=journey.candidates.filter(candidate=>candidate.attachment===point || candidate.evidence.includes(point))
  const contributions=phase==='assemble'||phase==='dispatch'||phase==='outcome' ? journey.contributions : undefined
  return <div className={css.stack} data-packing-stage={phase}>
    <header className={css.heading}><small>{t('packingStageNow')} · {t(phaseTitles[phase])}</small>
      {phase==='prepare' && prompt && <strong>{prompt}</strong>}
    </header>
    <StepCard t={t} step={point} name={name} locate={locate} compiled={compiled} primary hideSubjects={involved.length>0}/>
    {involved.length>0 && <section className={css.card}>
      <h4>{candidateGroup(t,involved)}</h4>
      <PackingCandidateLinks t={t} candidates={involved} selected={controls.candidate} name={controls.name}
        open={chooseCandidate} location="stage"/>
    </section>}
    {contributions && contributions.size>0 && <section className={css.card}>
      <h4>{t('packingSources')}</h4>
      <PackingContributionLinks t={t} contributions={contributions.values()} open={chooseContribution}/>
    </section>}
    <Action run={summary}>{t('requestTitle')}</Action>
  </div>
}

/** @param props - One candidate and its current evidence. @returns The decision, timing, and any verified sent-message positions. */
export function PackingCandidateDetails({t,candidate,name,point,seek,read,locate}: {
  t:T; candidate:PackingCandidate; name:string|undefined; point:PackingStep|undefined
  seek:(step:PackingStep)=>void;read:(position:number)=>void;locate:(()=>void)|undefined
}) {
  const reason=candidateReasonText(t,candidateReason(candidate))
  const stopped=candidate.state==='denied'||candidate.state==='omitted'
  const {nextAttachment,attachment}=candidate
  const label=t('packingCandidate',{n:candidate.ordinal})
  return <div className={css.stack} data-packing-candidate-detail={candidate.ordinal}>
    <header className={css.heading}><small>{candidateGroup(t,[candidate])}</small><h3 tabIndex={-1}>{label}</h3></header>
    <section className={css.card}>
      <h4>{candidateState(t,candidate)}</h4>
      {name && <p>{name}</p>}
      {reason && <p>{reason}</p>}
      {!name && nextAttachment && !attachment && <p>{t('packingCandidateTextAtAttachment')}</p>}
      {stopped && <p>{t('packingNeverSent')}</p>}
      {candidate.state==='attached' && <p>{t('packingAttachedOnly')}</p>}
      {locate && <Action run={locate}>{t('packingLocateMemory')}</Action>}
      <MessageLinks t={t} positions={candidate.sentPositions} read={read}/>
      {attachment && !candidate.sentPositions.length && <small>{t('packingUnmapped')}</small>}
      {!attachment && nextAttachment && !stopped && <Action run={()=>seek(nextAttachment)}>{t('packingReviewAttachment')}</Action>}
    </section>
    <section className={css.card}>
      <h4>{t('stageEvidence')}</h4>
      {candidate.evidence.map(step=>{
        const why=candidateReasonText(t,step.activation?.reasonCode)
        return <Action key={step.eventSeq} run={()=>seek(step)}>
          {t(step.label)}{why && ' · '+why}
          {step===point && <small>{t('directoryCurrentStep')}</small>}
        </Action>
      })}
      {attachment && <Action run={()=>seek(attachment)}>{t('packingReviewAttachment')}</Action>}
    </section>
  </div>
}

/** @param props - One contribution and the text evidenced by the selected attachment. @returns Its path into the request. */
export function PackingContributionDetails({t,contribution,fragments,seek,read,full}: {
  t:T; contribution:PackingContribution; fragments:readonly {text?:string;withheld?:boolean}[]
  seek:(step:PackingStep)=>void;read:(position:number)=>void;full:()=>void
}) {
  const last=contribution.attachments?.at(-1)
  return <div className={css.stack} data-packing-contribution-detail={contribution.kind}>
    <header className={css.heading}><small>{t('packingPath')}</small>
      <h3 tabIndex={-1}>{t(contributionTitles[contribution.kind])} → {t('aggregationCore')}</h3>
    </header>
    <section className={css.card}>
      <h4>{contributionCaption(t,contribution)}</h4>
      {!contribution.sent && <p>{t('packingAttachedOnly')}</p>}
      {fragments.map((fragment,i)=><p key={i} className={css.prose}>{fragment.text ?? t(fragment.withheld?'hiddenContent':'sourceMissing')}</p>)}
      <MessageLinks t={t} positions={contribution.positions} read={read}/>
      {contribution.sent && !contribution.positions.length && <Action run={full}>{t('openRequestContent')}</Action>}
      {last && <Action run={()=>seek(last)}>{t('packingReviewAttachment')}</Action>}
    </section>
  </div>
}
