/** Compare the latest retained passage per approved source and expand earlier versions in place. */
import { useState } from 'react'
import type { ReadingActivitySnapshot, ResearchEvidence, ResearchStudy } from '../reading-activity-types.ts'
import { Button } from './AevoraControls.tsx'
import type { AevoraControlKey } from './locales.ts'
import css from './ResearchResults.module.css'

type Label = (key: AevoraControlKey, values?: Record<string, string>) => string
const status = {
  unresolved: 'researchUnresolved', compare: 'researchCompare', conflict: 'researchConflict', observed: 'researchObserved',
} as const

function Passage({ item, t }: { item: ResearchEvidence; t: Label }) {
  return <div data-research-version={item.version}>
    <div className={css.row}>
      <strong>{t('researchVersion', { version: String(item.version) })}</strong>
      <time dateTime={item.readAt}>{new Date(item.readAt).toLocaleString()}</time>
    </div>
    {!item.matched && <small>{t('researchMiss')}</small>}
    <blockquote>{item.excerpt}</blockquote>
    <small>{t('researchLocation', { seq: String(item.seq), start: String(item.offset + 1), end: String(item.offset + item.excerpt.length) })}</small>
  </div>
}

function Source({ items, t }: { items: ResearchEvidence[]; t: Label }) {
  const [expanded, setExpanded] = useState(false)
  const [latest, ...prior] = items.toReversed()
  if (!latest) return null
  return <article className={css.source}>
    <a href={latest.source} target="_blank" rel="noreferrer">{latest.source}</a>
    <Passage item={latest} t={t} />
    {prior.length > 0 && <Button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {t(expanded ? 'researchCollapse' : 'researchEarlier', { count: String(prior.length) })}
    </Button>}
    {expanded && prior.map(item => <Passage key={item.seq} item={item} t={t} />)}
  </article>
}

function Study({ study, t, current }: { study: ResearchStudy; t: Label; current: boolean }) {
  const [expanded, setExpanded] = useState(current)
  const sources = Map.groupBy(study.evidence, item => item.source)
  return <section data-research-status={study.status}>
    {!current && <Button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {study.question} · {new Date(study.evidence[0]!.readAt).toLocaleDateString()}
    </Button>}
    {expanded && <>
      {!current && study.condition && <p>{t('researchScope')} · {study.condition}</p>}
      {!current && study.keyword && <p>{t('researchAnchor')} · {study.keyword}</p>}
      <strong className={css.status}>{t(status[study.status])}</strong>
      <small>{t('researchMethod')}</small>
      {[...sources].map(([source, items]) => <Source key={source} items={items} t={t} />)}
    </>}
  </section>
}

/**
 * @param props - The current owner's schedule and verified reading history.
 * @returns Current evidence followed by closed studies from the same chat.
 */
export function ResearchResults({ snapshot, t }: { snapshot: ReadingActivitySnapshot; t: Label }) {
  const { activity, studies = [] } = snapshot
  if (!activity && !studies.length) return null
  const current = studies.find(study => study.id === activity?.id)
  const history = studies.filter(study => study !== current)
  return <div className={css.results}>
    {activity && <h3>{t('researchEvidence')}</h3>}
    {current ? <Study key={current.id} study={current} current t={t} />
      : activity && <small>{t('researchPending')}</small>}
    {history.length > 0 && <h3>{t('researchHistory')}</h3>}
    {history.map(study => <Study key={study.id} study={study} current={false} t={t} />)}
  </div>
}
