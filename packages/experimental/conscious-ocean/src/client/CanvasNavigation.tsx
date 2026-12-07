/** Spatial path and links to the active request and selected object. */
import { useLayoutEffect, useRef } from 'react'
import type { SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { ConsciousOceanProps } from './OceanTab.tsx'
import css from './OceanTab.module.css'

interface CanvasNavigationProps {
  t: ConsciousOceanProps['t']
  path: readonly {id: string; label: string}[]
  request: {seq: SessionSeq; label: string} | undefined
  selection: {label: string; locate: string | undefined} | undefined
  selectionUnavailable: boolean
  openRequest: () => void
  locateSelection: () => void
  backTo: (depth: number) => void
}

/** @param props - Active canvas context and its actions. @returns The canvas navigation controls. */
export function CanvasNavigation({t, path, request, selection, selectionUnavailable, openRequest, locateSelection, backTo}: CanvasNavigationProps) {
  const breadcrumbs = useRef<HTMLElement>(null)
  const current = path.at(-1)?.id
  useLayoutEffect(() => {
    const nav = breadcrumbs.current
    if (nav) nav.scrollLeft = nav.scrollWidth
  }, [current])

  return <>
    <div className={css['canvas-path']}>
      {path.length > 0 && <button type="button" className={css['drilldown-crumb']} onClick={()=>backTo(path.length-1)}>{t('canvasUp')}</button>}
      <nav ref={breadcrumbs} className={css['drilldown-bar']} aria-label={t('path')}>
        {path.length === 0 ? <span data-canvas-crumb aria-current="page">{t('canvasOverview')}</span>
          : <button type="button" className={css['drilldown-crumb']} data-canvas-crumb onClick={()=>backTo(0)}>{t('canvasOverview')}</button>}
        {path.map((frame, index) => <span key={frame.id} className={css.crumb}>
          <span className={css['drilldown-separator']} aria-hidden="true">›</span>
          {index === path.length-1 ? <span data-canvas-crumb aria-current="page">{frame.label}</span>
            : <button type="button" className={css['drilldown-crumb']} data-canvas-crumb onClick={()=>backTo(index+1)}>{frame.label}</button>}
        </span>)}
      </nav>
    </div>
    <div className={css['canvas-anchors']}>
      {request && <button type="button" className={css['canvas-request']} data-current-request={request.seq} onClick={openRequest}>
        <span><small>{t('canvasRequest')}</small><strong>{request.label}</strong></span><span aria-hidden="true">›</span>
      </button>}
      <div className={css['canvas-selection']} data-canvas-selection>
        <span><small>{t('canvasSelection')}</small><strong>{selection?.label ?? t(selectionUnavailable?'canvasSelectionUnavailable':'canvasNoSelection')}</strong></span>
        {selection?.locate && <button type="button" onClick={locateSelection}>{selection.locate}</button>}
        {selection && !selection.locate && <small>{t('canvasNotShown')}</small>}
      </div>
    </div>
  </>
}
