/** Controls for the Windows Desktop-owned external observation surface. */
import { useEffect, useState, type ReactNode } from 'react'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import type { AevoraControlKey } from './locales.ts'
import type { TextCompanionPanelApi } from './TextCompanionDialog.tsx'
import { videoIdFromUrl, type EdgeReviewPanelApi } from './EdgeReviewPanel.tsx'
import css from './AevoraPluginsTab.module.css'
import { SettingsChoice } from './SettingsChoice.tsx'

const keyFrameFailureMessage = {
  'window-not-reached': 'keyFrameWindowNotReached',
  'foreground-lost': 'keyFrameForegroundLost',
  'capture-timeout': 'keyFrameCaptureTimeout',
  'capture-unavailable': 'keyFrameCaptureUnavailable',
} as const satisfies Record<string, AevoraControlKey>

interface State {
  readonly phase: 'idle' | 'waiting' | 'observing'
  readonly window?: string
  readonly frames: number
  readonly tabAudio: 'off' | 'waiting' | 'receiving'
  readonly audioChunks: number
  readonly audioLevel: number
  readonly keyFrame:
    | { readonly phase: 'idle' }
    | { readonly phase: 'failed'; readonly reason?: keyof typeof keyFrameFailureMessage }
    | { readonly phase: 'waiting' | 'capturing'; readonly window: string }
    | { readonly phase: 'ready'; readonly window: string; readonly id: string }
}

type RetentionResult =
  | { readonly status: 'declined' | 'unavailable' }
  | { readonly status: 'retained' | 'unknown'; readonly operationId: string }

interface LocalImage {
  readonly mediaType: 'image/png' | 'image/jpeg' | 'image/webp'
  readonly data: string
}

/** Restricted preload face provided only by the native application. */
export interface ExternalObservationPanelApi {
  readonly textCompanion?: TextCompanionPanelApi
  readonly edgeReview?: EdgeReviewPanelApi
  list(): Promise<readonly { readonly id: string; readonly label: string; readonly edge?: true }[]>
  start(id: string): Promise<boolean>
  stop(): Promise<void>
  state(): Promise<State>
  pairAudio(): Promise<{ readonly port: number; readonly code: string } | null>
  stopAudio(): Promise<void>
  requestKeyFrame(id: string): Promise<boolean>
  readKeyFrame(id: string): Promise<LocalImage | null>
  retainKeyFrame?(id: string, sessionId: string): Promise<RetentionResult>
  sendKeyFrame?(id: string, sessionId: string, question: string): Promise<'declined' | 'unavailable' | 'accepted' | 'unknown'>
  cancelKeyFrameModel?(id: string): Promise<void>
  discardKeyFrame(): Promise<void>
}

/** Resolve the optional Windows Desktop transport without creating a Web fallback. */
export function desktopObservationApi(): ExternalObservationPanelApi | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as Window & { dshDesktop?: { externalObservation?: ExternalObservationPanelApi } })
    .dshDesktop?.externalObservation
}

/** Aevora Plugins page controls for local window observation and Edge audio. */
export function ExternalObservationPanel({ api, t, sessionId }: {
  api: ExternalObservationPanelApi
  t: (key: AevoraControlKey, params?: Record<string, string>) => string
  sessionId?: string
}): ReactNode {
  const [rows, setRows] = useState<Awaited<ReturnType<ExternalObservationPanelApi['list']>>>([])
  const [chosen, setChosen] = useState('')
  const [tabUrl, setTabUrl] = useState('')
  const [tabCode, setTabCode] = useState<string>()
  const [state, setState] = useState<State>()
  const [code, setCode] = useState<string>()
  const [preview, setPreview] = useState<{ readonly id: string; readonly image: LocalImage }>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<'observationError' | 'keyFrameFailed'>()
  const [retained, setRetained] = useState<RetentionResult>()

  useEffect(() => {
    let mounted = true
    let inFlight = false
    const refresh = async (): Promise<void> => {
      if (inFlight) return
      inFlight = true
      try {
        const next = await api.state()
        if (mounted) setState(next)
      } catch (_error) {
        if (mounted) setFailed('observationError')
      } finally {
        inFlight = false
      }
    }
    void refresh()
    const timer = setInterval(() => { void refresh() }, 500)
    return () => {
      mounted = false
      clearInterval(timer)
      void api.discardKeyFrame().catch(() => undefined)
    }
  }, [api])

  const keyFrame = state?.keyFrame
  const readyId = keyFrame?.phase === 'ready' ? keyFrame.id : undefined
  useEffect(() => {
    setPreview(current => readyId === current?.id ? current : undefined)
  }, [readyId])

  const run = async (task: () => Promise<void>, error: 'observationError' | 'keyFrameFailed' = 'observationError'): Promise<void> => {
    setBusy(true)
    setFailed(undefined)
    try { await task(); setState(await api.state()) }
    catch (_error) { setFailed(error) }
    finally { setBusy(false) }
  }
  const active = state?.phase !== undefined && state.phase !== 'idle'
  const framePending = keyFrame?.phase === 'waiting' || keyFrame?.phase === 'capturing'
  const edgeFrame = sessionId !== undefined && api.edgeReview !== undefined && rows.some(row => row.id === chosen && row.edge === true)
  const targetVideo = videoIdFromUrl(tabUrl.trim())
  return (
    <article className={css.card}>
      <div className={css.cardCopy}>
        {sessionId === undefined && <h3>{t('observationTitle')}</h3>}
        {state?.phase === 'waiting' ? <p role="status">{t('observationWaiting', { name: state.window ?? '' })}</p> : null}
        {state?.phase === 'observing' ? <p role="status">{t('observationRunning', {
          name: state.window ?? '', frames: String(state.frames), audio: String(state.audioChunks), level: String(state.audioLevel),
        })}</p> : null}
        {keyFrame?.phase === 'waiting' ? <p role="status">{t('keyFrameWaiting', { name: keyFrame.window })}</p> : null}
        {framePending && tabCode !== undefined && <p role="status">{t('tabFramePair')} <code>{tabCode}</code></p>}
        {keyFrame?.phase === 'capturing' ? <p role="status">{t('keyFrameCapturing')}</p> : null}
        {keyFrame?.phase === 'ready' ? <p role="status">{t('keyFrameReady', { name: keyFrame.window })}</p> : null}
        {keyFrame?.phase === 'failed' ? (
          <p role="alert">{t(keyFrame.reason === undefined ? 'keyFrameFailed' : keyFrameFailureMessage[keyFrame.reason])}</p>
        ) : null}
        {preview !== undefined && preview.id === readyId ? (
          <img className={css.keyFramePreview} src={`data:${preview.image.mediaType};base64,${preview.image.data}`}
            alt={t('keyFrameImage')} />
        ) : null}
        {active && state.tabAudio === 'waiting' && code !== undefined ? (
          <p>{t('observationPairHint')} <code>{code}</code></p>
        ) : null}
        {failed && keyFrame?.phase !== 'failed' ? <p role="alert">{t(failed)}</p> : null}
        {retained?.status === 'retained' ? <p role="status">{t('keyFrameRetained', { id: retained.operationId })}</p> : null}
        {retained?.status === 'unknown' ? <p role="alert">{t('keyFrameRetainUnknown', { id: retained.operationId })}</p> : null}
        {retained?.status === 'unavailable' ? <p role="alert">{t('keyFrameRetainUnavailable')}</p> : null}
        {!active && !framePending && readyId === undefined && rows.length !== 0 ? (
          <SettingsChoice label={t('observationWindow')} value={chosen} disabled={busy}
            items={[{ id: '', label: t('noWindowSelected') }, ...rows]} onChange={setChosen} />
        ) : null}
        {edgeFrame && !framePending && readyId === undefined && <Input value={tabUrl} disabled={busy}
          aria-label={t('reviewUrl')} placeholder={t('reviewUrl')} onChange={(event) => { setTabUrl(event.target.value) }} />}
        <div>
          {active ? (
            <>
              <Button size="sm" onClick={() => { void run(async () => { await api.stop(); setCode(undefined) }) }}>
                {t('observationStop')}
              </Button>{' '}
              {state.tabAudio !== 'off' ? (
                <Button size="sm" disabled={busy} onClick={() => {
                  void run(async () => { await api.stopAudio(); setCode(undefined) })
                }}>{t('observationStopAudio')}</Button>
              ) : state.phase === 'waiting' && sessionId === undefined ? (
                <Button size="sm" disabled={busy} onClick={() => {
                  void run(async () => {
                    const pairing = await api.pairAudio()
                    if (pairing === null) setFailed('observationError')
                    else setCode(String(pairing.port) + ':' + pairing.code)
                  })
                }}>{t('observationPair')}</Button>
              ) : null}
            </>
          ) : framePending || readyId !== undefined ? (
            <>
              {readyId === undefined || preview?.id === readyId ? null : (
                <Button size="sm" disabled={busy} onClick={() => { void run(async () => {
                  const image = await api.readKeyFrame(readyId)
                  if (image === null) setFailed('keyFrameFailed')
                  else setPreview({ id: readyId, image })
                }, 'keyFrameFailed') }}>{t('keyFrameShow')}</Button>
              )}{' '}
              <Button size="sm" disabled={busy && readyId !== undefined} onClick={() => {
                setPreview(undefined)
                setTabCode(undefined)
                void run(() => api.discardKeyFrame(), 'keyFrameFailed')
              }}>
                {t(framePending ? 'keyFrameCancel' : 'keyFrameDiscard')}
              </Button>
              {sessionId === undefined || readyId === undefined || preview?.id !== readyId
                || retained?.status === 'retained' || retained?.status === 'unknown' ? null : (
                  <Button size="sm" disabled={busy} onClick={() => { void run(async () => {
                    setRetained(await api.retainKeyFrame?.(readyId, sessionId))
                  }, 'keyFrameFailed') }}>{t('keyFrameRetain')}</Button>
                )}
            </>
          ) : (
            <>
              <Button size="sm" disabled={busy} onClick={() => {
                void run(async () => {
                  const options = await api.list()
                  setRows(options)
                  setChosen('')
                })
              }}>{t('observationList')}</Button>{' '}
              {chosen !== '' ? (
                <>
                  {sessionId === undefined ? <Button size="sm" disabled={busy} onClick={() => {
                    void run(async () => {
                      setCode(undefined)
                      const started = await api.start(chosen)
                      setRows([])
                      setChosen('')
                      if (!started) setFailed('observationError')
                    })
                  }}>{t('observationStart')}</Button> : null}{' '}
                  {typeof api.requestKeyFrame === 'function' ? (
                    <Button size="sm" disabled={busy} onClick={() => { void run(async () => {
                      setTabCode(undefined)
                      setRows([])
                      setChosen('')
                      setRetained(undefined)
                      if (!await api.requestKeyFrame(chosen)) setFailed('keyFrameFailed')
                    }, 'keyFrameFailed') }}>{t('keyFrameStart')}</Button>
                  ) : null}
                  {edgeFrame && <Button size="sm" disabled={busy || targetVideo === undefined} onClick={() => {
                    void run(async () => {
                      if (targetVideo === undefined) return
                      setRetained(undefined)
                      const pairing = await api.edgeReview?.capture(chosen, targetVideo)
                      if (pairing) {
                        setRows([])
                        setChosen('')
                        setTabCode(`f:${pairing.port}:${pairing.code}`)
                      } else setFailed('keyFrameFailed')
                    }, 'keyFrameFailed')
                  }}>{t('tabFrameStart')}</Button>}
                </>
              ) : null}
            </>
          )}
        </div>
      </div>
    </article>
  )
}
