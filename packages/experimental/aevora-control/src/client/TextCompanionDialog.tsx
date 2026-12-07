/** Selected-window observation controls for the desktop pet's bound Session. */
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { Button, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import css from './AevoraPluginsTab.module.css'

type State = { readonly phase: 'idle' } | {
  readonly phase: 'waiting' | 'observing' | 'paused'
  readonly window: string
  readonly samples: number
  readonly edge?: { readonly pairing?: { readonly port: number; readonly code: string }; readonly comparisonReady: boolean }
}

/** Primary Desktop commands scoped to one dialog instance. */
export interface TextCompanionPanelApi {
  start(viewId: string, windowId: string, sessionId: string): Promise<boolean>
  state(viewId: string): Promise<State>
  pause(viewId: string): Promise<void>
  stop(viewId: string): Promise<void>
  ask(viewId: string, question: string): Promise<'declined' | 'unavailable' | 'accepted' | 'unknown'>
}

/** One opening of the pet's companionship controls. */
export interface TextCompanionView {
  readonly id: string
  readonly sessionId: SessionId
}

type WindowRows = readonly { readonly id: string; readonly label: string }[]
type DialogProps = Pick<PropsRuntime<'conversation.input.overlay'>, 'useSession'> & PropsLocale<'settings.aevoraControl'> & InjectFace<{
  readonly api: TextCompanionPanelApi
  readonly list: () => Promise<WindowRows>
  readonly sessionId: SessionId
  readonly companionView: SnapshotStore<TextCompanionView | undefined>
  readonly close: (viewId: string) => void
}>

function Controls({ view, api, list, t, replying }: Pick<DialogProps, 'api' | 'list' | 't'> & {
  readonly view: TextCompanionView
  readonly replying: boolean
}): ReactNode {
  const [state, setState] = useState<State>({ phase: 'idle' })
  const [rows, setRows] = useState<WindowRows>()
  const [chosen, setChosen] = useState('')
  const [question, setQuestion] = useState('')
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<'failed' | 'accepted' | 'unknown'>()
  const { id, sessionId } = view

  useEffect(() => {
    let mounted = true
    let polling = false
    const refresh = async (): Promise<void> => {
      if (polling) return
      polling = true
      try {
        const snapshot = await api.state(id)
        if (mounted) setState(snapshot)
      } catch (_error: unknown) {
        if (mounted) setFeedback('failed')
      } finally { polling = false }
    }
    const timer = setInterval(() => { void refresh() }, 500)
    return () => {
      mounted = false
      clearInterval(timer)
      void api.stop(id).catch(() => undefined)
    }
  }, [api, id])

  const perform = async (action: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setFeedback(undefined)
    try { await action() }
    catch (_error: unknown) { setFeedback('failed') }
    finally { setBusy(false) }
  }
  const refreshWindows = (): void => {
    void perform(async () => {
      setChosen('')
      setRows(await list())
    })
  }
  const start = (): void => {
    void perform(async () => {
      setRows(undefined)
      setChosen('')
      if (await api.start(id, chosen, sessionId)) setState(await api.state(id))
      else setFeedback('failed')
    })
  }
  const ask = (): void => {
    void perform(async () => {
      const result = await api.ask(id, question.trim())
      if (result === 'accepted') { setQuestion(''); setFeedback('accepted') }
      if (result === 'unknown') { setQuestion(''); setFeedback('unknown') }
      if (result === 'unavailable') setFeedback('failed')
    })
  }
  const status = state.phase === 'waiting' ? t('observationWaiting', { name: state.window })
    : state.phase === 'observing' || state.phase === 'paused'
      ? t(state.phase === 'paused' ? 'textCompanionPaused'
        : state.edge === undefined ? 'textCompanionRunning' : 'textCompanionEdgeRunning', {
        name: state.window, count: String(state.samples),
      }) : undefined
  const edge = state.phase === 'idle' ? undefined : state.edge
  const questionLabel = t(edge === undefined ? 'textCompanionQuestion' : 'textCompanionEdgeQuestion')
  return (
    <div className={css.keyFrameDialogBody}>
      {state.phase === 'idle' && <p className={css.notice}>{t('textCompanionHint')}</p>}
      {status !== undefined && <p role="status" className={css.notice}>{status}</p>}
      {state.phase === 'idle' ? (
        <>
          {rows !== undefined && rows.length > 0 && (
            <label>
              {t('observationWindow')}
              <select value={chosen} disabled={busy} onChange={(event) => { setChosen(event.target.value) }}>
                <option value="">{t('observationWindow')}</option>
                {rows.map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
              </select>
            </label>
          )}
          {rows?.length === 0 && <p role="status">{t('textCompanionUnavailable')}</p>}
          <div>
            <Button size="sm" disabled={busy} onClick={refreshWindows}>{t('observationList')}</Button>{' '}
            <Button size="sm" disabled={busy || chosen === ''} onClick={start}>{t('observationStart')}</Button>
          </div>
        </>
      ) : (
        <>
          {edge?.pairing !== undefined && <p className={css.notice}>
            {t('textCompanionEdgePair')} <code>{`p:${edge.pairing.port}:${edge.pairing.code}`}</code>
          </p>}
          <div>
            {state.phase !== 'paused' && (
              <Button size="sm" onClick={() => { void perform(async () => { await api.pause(id); setState(await api.state(id)) }) }}>
                {t('textCompanionPause')}
              </Button>
            )}{' '}
            <Button size="sm" onClick={() => {
              void perform(async () => { await api.stop(id); setQuestion(''); setState({ phase: 'idle' }) })
            }}>{t('observationStop')}</Button>
          </div>
          {edge !== undefined && edge.pairing === undefined && !edge.comparisonReady && (
            <p className={css.notice}>{t('textCompanionEdgeNeedTwo')}</p>
          )}
          {(edge === undefined ? state.samples > 0 : edge.comparisonReady) && (
            <div className={css.frameQuestion}>
              <Input aria-label={questionLabel} placeholder={questionLabel} maxLength={512}
                disabled={busy || replying} value={question} onChange={(event) => { setQuestion(event.target.value) }} />
              <Button size="sm" disabled={busy || replying || question.trim() === ''} onClick={ask}>{t('textCompanionAsk')}</Button>
            </div>
          )}
        </>
      )}
      {feedback === 'accepted' && <p role="status">{t(replying ? 'textCompanionReplying' : 'textCompanionAccepted')}</p>}
      {feedback === 'unknown' && <p role="alert">{t('textCompanionUnknown')}</p>}
      {feedback === 'failed' && <p role="alert">{t('textCompanionUnavailable')}</p>}
    </div>
  )
}

/**
 * Open the controls in the same ordinary Session the pet already uses.
 * @param props - Bound Session overlay and native Desktop controls.
 * @returns The modal for the selected Session.
 */
export function TextCompanionDialog({ api, list, sessionId, companionView, close, t, useSession }: DialogProps): ReactNode {
  const view = useSyncExternalStore(listener => companionView.subscribe(listener), () => companionView.getSnapshot())
  const available = useSession(session => session.subagent === null && !session.removed)
  const replying = useSession(session => session.running)
  if (!available || view?.sessionId !== sessionId) return null
  return (
    <Modal key={view.id} open title={t('textCompanionTitle')} closeLabel={t('textCompanionClose')}
      className={css.keyFrameDialog ?? ''} contentClassName={css.keyFrameDialogContent ?? ''} onClose={() => { close(view.id) }}>
      <Controls view={view} api={api} list={list} t={t} replying={replying} />
    </Modal>
  )
}
