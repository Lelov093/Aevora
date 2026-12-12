/** Read-only source comparison in the existing Aevora reader. */
import { useEffect, useState } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { countableDiary, recallFootprint, type ReadRecallImpact } from '../recall-impact.ts'
import type { CognitiveSourceId, CognitiveWorldSnapshot, RecallFootprint, RecallImpact } from '../types.ts'
import type { ConsciousOceanProps } from './OceanTab.tsx'
import type { RequestNavigation } from './use-request-navigation.ts'
import { OceanDisclosure } from './OceanDisclosure.tsx'
import { OceanReadingDialog } from './OceanReadingDialog.tsx'
import { requestStamp } from './RequestCards.tsx'
import { explainRecall } from './recall-explanation.ts'
import cards from './RequestCards.module.css'
import css from './RecallExplanation.module.css'

type T = ConsciousOceanProps['t']

/** Owner-scoped lookup, available only when the Profile provides a reader. */
export interface RecallReview {
  read: ReadRecallImpact
  title: (session: SessionId) => string | undefined
}

interface EvidenceProps {
  t: T
  session: SessionId
  id: CognitiveSourceId
  request: RequestNavigation
  world: CognitiveWorldSnapshot | undefined
  complete: boolean
  review: RecallReview | undefined
  selection: { index?: number; paragraph?: number; fragment?: string }
}

function Counts({ value, t }: { value: RecallFootprint; t: T }) {
  return <>
    <p>{t('impactCounts', { current: value.current, pages: value.diaryPages, excerpts: value.excerpts })}</p>
    {value.earlier > 0 && <small>{t('impactRetired', { n: value.earlier })}</small>}
  </>
}

function OtherChats({ t, session, id, review, revision }: Pick<EvidenceProps, 't'|'session'|'id'|'review'> & { revision: number }) {
  const [attempt, retry] = useState(0)
  const [result, setResult] = useState<RecallImpact | null>()
  useEffect(() => {
    if (!review) return
    const controller = new AbortController()
    const accept = (value: RecallImpact | null) => { if (!controller.signal.aborted) setResult(value) }
    void review.read(session, id, revision, controller.signal).then(accept, () => accept(null))
    return () => controller.abort()
  }, [session, id, revision, review, attempt])
  if (review && result === undefined) return <p role="status">{t('impactPending')}</p>
  return <>
    {result ? <>
      <h4>{t('impactSummary')}</h4>
      {result.topics.length ? <><p>{t('impactTopics')}</p><ul>{result.topics.map(title => <li key={title}>{title}</li>)}</ul></>
        : <p>{t('impactNoTopic')}</p>}
      <h4>{t('impactOthers')}</h4>
      <p>{t('impactScope')}</p>
      {result.chats.length ? <ul>{result.chats.map((chat, index) => <li key={chat.sessionId}>
        <strong>{review?.title(chat.sessionId) || t('impactChat', { n: index + 1 })}</strong>
        <Counts t={t} value={chat} />
      </li>)}</ul> : <p>{t('impactNoChats')}</p>}
      {result.incomplete && <p role="status">{t('impactPartial')}</p>}
    </> : <p role="status">{t('impactMissing')}</p>}
    {review && <button type="button" className={cards.link} onClick={() => { setResult(undefined); retry(n => n + 1) }}>
      {t('impactRetry')}
    </button>}
  </>
}

function Impact({ props, revision, diary }: { props: EvidenceProps; revision: number; diary: boolean }) {
  const { id, request: { durable, cutoff }, session, complete, t, review } = props
  const visible = cutoff === undefined ? durable : durable.filter(e => e.seq <= cutoff)
  const counts = recallFootprint(session, visible, id, revision, countableDiary(session, durable, complete))
  return <section className={css.impact} data-recall-impact="">
    <p>{t(diary ? 'impactPage' : 'impactOnly')}</p>
    <h4>{t('impactThis')}</h4>
    <Counts t={t} value={counts} />
    {!complete && <p role="status">{t('impactPartial')}</p>}
    {!diary && <OtherChats key={revision} t={t} session={session} id={id} revision={revision} review={review}/>}
  </section>
}

function Evidence(props: EvidenceProps) {
  const { session, id, request, world, complete, selection, t } = props
  const view = explainRecall(session, id, request, world, complete, selection)
  if (view.hidden) return <p>{t('hiddenContent')}</p>
  const historical = view.used[0]?.source.revision ?? view.candidateRevision
  return <div className={css.review} data-recall-review="">
    <p>{t('explainVisible')}</p>
    <div className={css.compare}>
      <section>
        <h4>{t('explainAt')}</h4>
        <strong>{t(view.basis)}</strong>
        {historical !== undefined && <span>{t('sourceVersion', { n: historical })}</span>}
        {view.reasons.map(key => <p key={key}>{key === 'recallDirect' && view.matchCount !== undefined && view.candidateRevision !== undefined
          ? t('recallHits', { n: view.matchCount, revision: view.candidateRevision }) : t(key)}</p>)}
        {view.budget !== undefined && view.used.some(hit => !hit.inherited) && <p>{t('explainChosen')}</p>}
      </section>
      <section>
        <h4>{t('explainNow')}</h4>
        <strong>{t(view.status)}</strong>
        {view.now !== undefined && <span>{t('explainRevision', { n: view.now })}</span>}
        {view.now !== undefined && historical !== undefined && view.used.length > 0 && historical < view.now && <p>{t('explainOld')}</p>}
        {!view.current && view.status !== 'statusUnknown' && view.now !== undefined && <p>{t('explainInactive')}</p>}
        {view.conflicts > 0 && <p>{t('explainConflicts', { n: view.conflicts })}</p>}
      </section>
    </div>
    {view.used.map(hit => <section className={css.fragment} key={hit.index + '/' + hit.sourceIndex}>
      <h4>{t('inputNumber', { n: hit.index + 1 })}{hit.source.revision !== undefined && ' · ' + t('sourceVersion', { n: hit.source.revision })}</h4>
      {hit.inherited && <p>{t('explainEarlier')}</p>}
      {hit.source.diary && <p>{t('diaryPageAt', { n: hit.source.diary.pageSeq, paragraph: hit.source.diary.paragraph })}</p>}
      <p className={css.excerpt}>{hit.text ?? t('sourcePositionMissing')}</p>
      {hit.alias && <p>{t('explainAlias', { n: hit.alias })}</p>}
      <small>{hit.received === undefined ? t('explainNoReceipt') : t('explainReceived', { n: hit.received + 1 })}</small>
    </section>)}
    {view.removed.length > 0 && <OceanDisclosure title={t('explainPast') + ' · ' + view.removed.length}>
      {view.removed.map(entry => <p key={entry.seq}>{t('evidenceAt', { n: entry.seq })}
        {entry.revision !== undefined && ' · ' + t('sourceVersion', { n: entry.revision })} · {t(entry.why)}</p>)}
    </OceanDisclosure>}
    <section>
      <h4>{t('explainInput')}</h4>
      {view.used.map(hit => <p key={hit.index + '/' + hit.sourceIndex}>
        {t('inputNumber', { n: hit.index + 1 })} · {hit.estimated === undefined ? t('explainNoEstimate') : t('budgetCharge', { n: hit.estimated })}
      </p>)}
      {!view.used.length && view.budget !== undefined && <p>{t('explainBudget', { n: view.budget })}</p>}
      <p>{view.usage === undefined ? t('explainNoUsage') : t('explainUsage', { n: view.usage })}</p>
      <small>{t('explainSeparate')}</small>
    </section>
    {view.now === undefined || view.status === 'statusUnknown' ? <p>{t('impactUnverified')}</p> : view.current
      ? <OceanDisclosure title={t(view.diary ? 'impactDiary' : 'impactPreview')}>
        <Impact props={props} revision={view.now} diary={view.diary} />
      </OceanDisclosure> : <p>{t('impactClosed')}</p>}
  </div>
}

/** @param props - Active inspector, latest world and replay evidence. @returns A reader that never changes the inspector route. */
export function RecallExplanation({ pause, ...props }: EvidenceProps & { pause: () => void }) {
  const [open, setOpen] = useState(false)
  const { t, request } = props
  return <>
    <button type="button" className={cards.row} data-explain-recall="" aria-haspopup="dialog"
      onClick={() => { pause(); setOpen(true) }}>{t('explainOpen')}<i aria-hidden="true">›</i></button>
    {open && <OceanReadingDialog title={t('explainOpen')} closeLabel={t('readClose')}
      description={request.row ? requestStamp(t, request.row) : t('sourceRecord')} close={() => setOpen(false)}>
      <Evidence {...props} />
    </OceanReadingDialog>}
  </>
}
