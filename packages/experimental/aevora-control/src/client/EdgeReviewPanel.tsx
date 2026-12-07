/** Playback review controls for the current Session's retained frame. */
import { useEffect, useState, type ReactNode } from 'react'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { ExternalObservationPanelApi } from './ExternalObservationPanel.tsx'
import css from './AevoraPluginsTab.module.css'

type ReviewState = { readonly phase: 'idle' } | {
  readonly phase: 'pairing' | 'playing' | 'paused' | 'offered' | 'ended'
  readonly pairing?: { readonly port: number; readonly code: string }
}

const reviewMessages = { pairing: 'reviewWaiting', playing: 'reviewListening', paused: 'reviewWaiting',
  offered: 'reviewOffered', ended: 'reviewEnded' } as const

/** Restricted Desktop controls for a playback-only review. */
export interface EdgeReviewPanelApi {
  capture(id: string, videoId: string): Promise<{ readonly port: number; readonly code: string } | null>
  start(id: string, sessionId: string, videoId: string, summary: string): Promise<boolean>
  state(): Promise<ReviewState>
  stop(): Promise<void>
  subscribe(listener: (message: { readonly id: string; readonly sessionId: string; readonly summary: string } | null) => void): () => void
}

/** @param text - Public video URL entered by the user. @returns Its exact Douyin video id. */
export function videoIdFromUrl(text: string): string | undefined {
  try {
    const url = new URL(text)
    if (url.protocol !== 'https:' || !['www.douyin.com', 'douyin.com'].includes(url.hostname)
      || url.username || url.password) return undefined
    return /^\/video\/(\d{16,21})\/?$/u.exec(url.pathname)?.[1]
  } catch (_error: unknown) {
    return undefined
  }
}

type ReviewProps = PropsLocale<'settings.aevoraControl'> & {
  readonly api: EdgeReviewPanelApi
  readonly list: ExternalObservationPanelApi['list']
  readonly sessionId: string
  readonly readNote: () => string | undefined
}

/**
 * Show and revoke the one-note pairing in the frame's Session.
 * @param props - Scoped review controls and note reader.
 * @returns The playback-review controls for the retained frame.
 */
export function EdgeReviewPanel({ api, list, sessionId, readNote, t }: ReviewProps): ReactNode {
  const [state, setState] = useState<ReviewState>({ phase: 'idle' })
  const [rows, setRows] = useState<Awaited<ReturnType<ReviewProps['list']>>>([])
  const [windowId, setWindowId] = useState('')
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<'reviewUnavailable' | 'reviewNoNote'>()
  const videoId = videoIdFromUrl(url.trim())

  useEffect(() => {
    let active = true
    let polling = false
    const timer = setInterval(() => {
      if (polling) return
      polling = true
      void api.state().then((next) => { if (active) setState(next) }, () => {
        if (active) setError('reviewUnavailable')
      }).finally(() => { polling = false })
    }, 250)
    return () => {
      active = false
      clearInterval(timer)
      void api.stop().catch(() => undefined)
    }
  }, [api])

  function run(task: () => Promise<void>): void {
    setBusy(true)
    setError(undefined)
    void task().catch(() => { setError('reviewUnavailable') }).finally(() => { setBusy(false) })
  }

  function start(): void {
    const note = readNote()
    if (note === undefined) { setError('reviewNoNote'); return }
    if (videoId === undefined) return
    run(async () => {
      if (await api.start(windowId, sessionId, videoId, note)) setState(await api.state())
      else setError('reviewUnavailable')
    })
  }

  return <div className={css.frameQuestion}>
    {state.phase === 'idle' ? <>
      <Input aria-label={t('reviewUrl')} placeholder={t('reviewUrl')} value={url} disabled={busy}
        onChange={(event) => { setUrl(event.target.value) }} />
      <Button size="sm" disabled={busy} onClick={() => { run(async () => {
        const windows = (await list()).filter(row => row.edge === true)
        setRows(windows)
        setWindowId(windows.length === 1 ? windows[0]?.id ?? '' : '')
      }) }}>{t('reviewSelect')}</Button>
      {rows.length > 0 && <select aria-label={t('observationWindow')} value={windowId} disabled={busy}
        onChange={(event) => { setWindowId(event.target.value) }}>
        <option value="">{t('observationWindow')}</option>
        {rows.map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
      </select>}
      <Button size="sm" disabled={busy || videoId === undefined || !windowId} onClick={start}>{t('reviewStart')}</Button>
    </> : <>
      {state.pairing === undefined ? <p role="status">{t(reviewMessages[state.phase])}</p> : <p role="status">
        {t('reviewPair')} <code>{`r:${state.pairing.port}:${state.pairing.code}`}</code>
      </p>}
      <Button size="sm" onClick={() => { run(async () => { await api.stop(); setState({ phase: 'idle' }) }) }}>
        {t('reviewStop')}
      </Button>
    </>}
    {error !== undefined && <p role="alert">{t(error)}</p>}
  </div>
}
