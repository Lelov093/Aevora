/** On-demand observation dialog for one ordinary Session. */
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { Button, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { ExternalObservationPanel, type ExternalObservationPanelApi } from './ExternalObservationPanel.tsx'
import type { KeyFrameReceipt } from '../key-frame-receipt.ts'
import { EdgeReviewPanel } from './EdgeReviewPanel.tsx'
import css from './AevoraPluginsTab.module.css'

type DialogProps = PropsRuntime<'conversation.input.overlay'> & PropsLocale<'settings.aevoraControl'>
  & InjectFace<{
    readonly api: ExternalObservationPanelApi
    readonly sessionId: SessionId
    readonly dialogSession: SnapshotStore<SessionId | undefined>
    readonly close: (sessionId: SessionId) => void
    readonly readReviewNote?: (operationId: string) => string | undefined
  }>

function FrameQuestion({ api, t, receipt, sessionId }: Pick<DialogProps, 'api' | 't'> & {
  readonly receipt: KeyFrameReceipt
  readonly sessionId: string
}): ReactNode {
  const [question, setQuestion] = useState('')
  const [sending, setSending] = useState(false)
  const [outcome, setOutcome] = useState<'declined' | 'unavailable' | 'accepted' | 'unknown'>()
  const { operationId } = receipt
  useEffect(() => () => { void api.cancelKeyFrameModel?.(operationId).catch(() => undefined) }, [api, operationId])
  const send = async (): Promise<void> => {
    if (api.sendKeyFrame === undefined) return
    setSending(true)
    setOutcome(undefined)
    try { setOutcome(await api.sendKeyFrame(operationId, sessionId, question.trim())) }
    catch (_error: unknown) { setOutcome('unknown') }
    finally { setSending(false) }
  }
  return (
    <div className={css.frameQuestion}>
      {receipt.submission === 'available' && outcome !== 'accepted' && outcome !== 'unknown' && (
        <>
          <Input aria-label={t('keyFrameQuestion')} placeholder={t('keyFrameQuestion')} maxLength={512} value={question}
            disabled={sending} onChange={(event) => { setQuestion(event.target.value) }} />
          <Button size="sm" onClick={() => { void send() }} disabled={sending || question.trim() === ''}>
            {t('keyFrameAskModel')}
          </Button>
        </>
      )}
      {outcome === 'accepted' && <p role="status">{t('keyFrameModelAccepted')}</p>}
      {outcome === 'unavailable' && <p role="alert">{t('keyFrameModelUnavailable')}</p>}
      {outcome === 'unknown' && <p role="alert">{t('keyFrameModelUnknown', { id: operationId })}</p>}
      {receipt.submission === 'started' && outcome === undefined && !sending && <p>{t('keyFrameModelStarted')}</p>}
    </div>
  )
}

/**
 * Show the current Session's capture controls after a composer menu pick.
 * @param props - Session overlay scope, launcher selection, and Desktop observation channel.
 * @returns The dialog while open, or null.
 */
export function KeyFrameDialog({
  api, sessionId, t, dialogSession, close, useSession, useProjection, readReviewNote,
}: DialogProps): ReactNode {
  const selected = useSyncExternalStore(listener => dialogSession.subscribe(listener), () => dialogSession.getSnapshot())
  const available = useSession(session => session.subagent === null && !session.removed)
  const receipt = useProjection('aevora-control/key-frame')
  useEffect(() => () => { close(sessionId) }, [close, sessionId])
  if (!available || selected !== sessionId) return null
  return (
    <Modal key={sessionId} open title={t('keyFrameSessionTitle')} closeLabel={t('keyFrameClose')}
      className={css.keyFrameDialog ?? ''} contentClassName={css.keyFrameDialogContent ?? ''} onClose={() => { close(sessionId) }}>
      <div className={css.keyFrameDialogBody}>
        <ExternalObservationPanel api={api} t={t} sessionId={sessionId} />
        {receipt != null && <p className={css.notice}>{t('keyFrameReceipt', {
          id: receipt.operationId, date: new Date(receipt.capturedAt).toLocaleString(),
        })}</p>}
        {receipt != null && api.sendKeyFrame !== undefined && <FrameQuestion
          key={receipt.operationId} api={api} t={t} sessionId={sessionId} receipt={receipt} />}
        {receipt?.submission === 'started' && api.edgeReview !== undefined && readReviewNote !== undefined && <EdgeReviewPanel
          key={receipt.operationId} api={api.edgeReview} list={() => api.list()} sessionId={sessionId} t={t}
          readNote={() => readReviewNote(receipt.operationId)} />}
      </div>
    </Modal>
  )
}
