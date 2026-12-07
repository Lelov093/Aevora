/** Current playback position and its evidence entry beside the canvas. */
import type { ConsciousOceanProps } from './OceanTab.tsx'
import type { PackingStep } from './request-timeline.ts'
import { stepGlyph } from './step-feedback.ts'
import css from './OceanTab.module.css'

interface ReplayPositionProps {
  t: ConsciousOceanProps['t']
  point: PackingStep | undefined
  position: number
  total: number
  frozen: boolean
  targets: string[]
  edge: (string | undefined)[] | undefined
  note: string | undefined
  inspectorId: string
  inspect: () => void
}

/** @param props - Recorded cursor and the action that opens its evidence. @returns The canvas status card. */
export function ReplayPositionCard({t,point,position,total,frozen,targets,edge,note,inspectorId,inspect}: ReplayPositionProps) {
  const label = t(frozen ? 'replayPosition' : 'liveProgress')
  const objects = edge?.every(Boolean) ? edge.join(' → ') : targets.slice(0,2).join(' · ')
  const summary = [objects ? objects + (targets.length > 2 ? ' …' : '') : undefined,note].filter(Boolean).join(' · ')
  return <section className={css['replay-card']} aria-label={label} data-replay-position data-cursor-step={point?.eventSeq} data-session-seq={point?.sessionSeq}>
    <div className={css['replay-card-header']}><span>{label}</span>{point && <span>{t('replayCount',{n:position,total})}</span>}</div>
    {point ? <div className={css['replay-card-main']}>
      <span className={css['replay-card-glyph']} aria-hidden="true">{stepGlyph(point)}</span>
      <div className={css['replay-card-detail']}><strong>{t(point.label)}</strong>{summary && <small>{summary}</small>}</div>
      <button type="button" className={css['replay-card-action']} onClick={inspect} aria-controls={inspectorId}>{t('viewStepEvidence')} <span aria-hidden="true">›</span></button>
    </div> : <small>{t('noSteps')}</small>}
  </section>
}
