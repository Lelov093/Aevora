/** Shared playback timer, step controls and timeline. */
import { useEffect, useLayoutEffect, useRef, type CSSProperties, type Dispatch, type SetStateAction } from 'react'
import type { ConsciousOceanProps } from './OceanTab.tsx'
import type { Cursor } from './use-request-navigation.ts'
import type { ConsciousOceanKey } from './locales.ts'
import type { PackingStep } from './request-timeline.ts'
import { stepGlyph } from './step-feedback.ts'
import css from './OceanTab.module.css'

interface ReplayProps {
  t:ConsciousOceanProps['t']; events:PackingStep[]; point:PackingStep|undefined; playing:boolean; active:boolean; frozen:boolean
  traceId:string|undefined; statusKey:ConsciousOceanKey; selectEvent:(step:PackingStep)=>void; toggle:()=>void; follow:()=>void
  setPlaying:Dispatch<SetStateAction<boolean>>;setCursor:Dispatch<SetStateAction<Cursor|undefined>>
}
/** @param props - Visible Session steps and playback state. @returns Navigation controls for the same cursor used by the map. */
export function ReplayControls({t,events,point,playing,active,frozen,traceId,statusKey,selectEvent,toggle,follow,setPlaying,setCursor}:ReplayProps) {
  const shownEvent = point?.eventSeq
  const timelineScroll = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const scroll = timelineScroll.current
    const current = scroll?.querySelector('[aria-current="step"]')
    if (!scroll || !current) return
    const keepCurrentVisible = () => {
      const container = scroll.getBoundingClientRect(), button = current.getBoundingClientRect()
      if (button.left < container.left) scroll.scrollLeft += button.left - container.left
      else if (button.right > container.right) scroll.scrollLeft += button.right - container.right
    }
    keepCurrentVisible()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(keepCurrentVisible) : undefined
    observer?.observe(scroll)
    return () => observer?.disconnect()
  }, [shownEvent, traceId])
  useEffect(() => {
    if (!playing || !active || !traceId || !events?.length) return
    if (shownEvent === events.at(-1)?.eventSeq) { setPlaying(false); return }
    const timer = window.setInterval(() => {
      setCursor(previous => {
        const position = previous?.traceId === traceId ? events.findIndex(event => event.eventSeq === previous.eventSeq) : -1
        const next = events[(position + 1) % events.length]
        return next ? { traceId, eventSeq: next.eventSeq } : undefined
      })
    }, 900)
    return () => { window.clearInterval(timer) }
  }, [playing, active, traceId, events, shownEvent, setPlaying, setCursor])

  function moveStep(direction: number) {
    if (!point) return
    const target = events[events.indexOf(point) + direction]
    if (target) selectEvent(target)
  }
  return <footer className={css['bottom-bar']}>
      <div className={css['bottom-actions']}>
        <button type="button" aria-pressed={playing} disabled={!events?.length} onClick={toggle}>{t(playing ? 'pause' : 'play')}</button>
        <button type="button" aria-label={t('previousStage')} title={t('previousStage')} disabled={!point || point === events[0]} onClick={() => moveStep(-1)}>‹</button>
        <button type="button" aria-label={t('nextStage')} title={t('nextStage')} disabled={!point || point === events.at(-1)} onClick={() => moveStep(1)}>›</button>
        {frozen && <button type="button" onClick={follow}>{t('followLatest')}</button>}
      </div>
      <div ref={timelineScroll} className={css['timeline-scroll']}>
        <div className={css.timeline} style={{ '--event-count': Math.max(1, events?.length ?? 0) } as CSSProperties} aria-label={t('timeline')}>
          {events?.map((event, index) => <div key={event.eventSeq} className={css['timeline-step']}
            data-state={event.eventSeq === shownEvent ? 'current' : event.eventSeq < (shownEvent ?? -Infinity) ? 'done' : 'future'}>
            <button type="button" aria-label={`${t('replayStep',{n:index+1})} · ${t(event.label)}`} aria-current={event.eventSeq === shownEvent ? 'step' : undefined}
              data-event-seq={event.eventSeq} data-session-seq={event.sessionSeq} title={t(event.label)} onClick={() => selectEvent(event)}>{index+1}</button>
            <span><b aria-hidden="true">{stepGlyph(event)} </b>{t(event.label)}</span>
          </div>)}
        </div>
      </div>
      <span className={css['bottom-status']}>{t(statusKey)}</span>
    </footer>
}
