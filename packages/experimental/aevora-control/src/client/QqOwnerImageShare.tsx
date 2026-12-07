/** Choose and preview an existing Session PNG before explicitly sending it to the bound owner. */
import { useEffect, useRef, useState } from 'react'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { QqOwnerImageActionId, QqOwnerImageChoice, QqOwnerImageResult } from '../qq-owner-image-record.ts'
import type { QqReviewTarget } from '../qq-social-types.ts'
import { Button, Choice } from './QqControls.tsx'
import type { QqSocialApi } from './QqSocialPanel.tsx'
import type { AevoraControlKey } from './locales.ts'
import css from './QqConversation.module.css'

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    aevoraOwnerQqImage: true
  }
}

type Loading = 'closed' | 'loading' | 'error' | QqOwnerImageChoice[]
function choiceKey(image: QqOwnerImageChoice) { return image.seq + ':' + image.index }
const outcomeLabel = { sent: 'qqImageSent', failed: 'qqImageFailed', unknown: 'qqImageUnknown' } as const

/** @param props - Current owner grant, bound Session, and scoped image operations.
 * @returns A chooser with an explicit send action and platform feedback.
 */
export function QqOwnerImageShare({ target, sessionId, api, disabled, t }: {
  target: QqReviewTarget; sessionId: SessionId; api: QqSocialApi; disabled: boolean; t: (key: AevoraControlKey) => string
}) {
  const [choices, setChoices] = useState<Loading>('closed')
  const [key, setKey] = useState('')
  const [preview, setPreview] = useState<{ image: QqOwnerImageChoice; url?: string }>()
  const [result, setResult] = useState<QqOwnerImageResult | 'sending'>()
  const sending = useRef(false)
  const image = Array.isArray(choices) ? choices.find(row => choiceKey(row) === key) : undefined
  useEffect(() => {
    if (!image) return
    const previewLifetime = new AbortController()
    const { signal } = previewLifetime
    api.previewOwnerImage(sessionId, image.attachment, signal).then(url => {
      if (!signal.aborted) setPreview({ image, url })
    }, () => { if (!signal.aborted) setPreview({ image }) })
    return () => previewLifetime.abort()
  }, [api, image, sessionId])

  const toggle = () => {
    if (choices !== 'closed') {
      setChoices('closed'); setPreview(undefined); setResult(undefined)
      return
    }
    setChoices('loading')
    api.ownerImageChoices(target, sessionId).then(rows => {
      setKey(rows[0] ? choiceKey(rows[0]) : '')
      setChoices(rows)
    }, () => setChoices('error'))
  }

  const send = async () => {
    if (!image || preview?.image !== image || !preview.url || disabled || sending.current || result) return
    sending.current = true
    setResult('sending')
    try {
      setResult(await api.sendOwnerImage(target, sessionId, { id: brandString<QqOwnerImageActionId>(crypto.randomUUID()),
        seq: image.seq, index: image.index, attachmentId: image.attachment.attachmentId }))
    } catch (error) {
      // A transport error reaching the Desktop does not say whether QQ accepted the send.
      setResult({ status: 'unknown' })
    } finally { sending.current = false }
  }

  return <div className={css.qqImageShare}>
    <div><Button aria-expanded={choices !== 'closed'} disabled={disabled || choices === 'loading' || result === 'sending'}
      onClick={toggle}>{choices === 'closed' ? t('qqImageOpen') : t('qqCancel')}</Button></div>
    {choices === 'loading' && <p role="status">{t('qqLoading')}</p>}
    {choices === 'error' && <p role="alert">{t('qqReadFailed')}</p>}
    {Array.isArray(choices) && (choices.length === 0 ? <p>{t('qqImageEmpty')}</p> : <>
      <Choice label={t('qqImageSelect')} value={key}
        items={choices.map(row => ({ id: choiceKey(row), label: (row.attachment.name || 'PNG') + ' · ' + new Date(row.time).toLocaleString() + ' · ' + (row.index + 1) }))}
        disabled={disabled || result === 'sending'} onChange={next => { setKey(next); setResult(undefined) }} />
      {preview?.image === image && (preview?.url ? <img className={css.qqImagePreview} src={preview.url} alt={t('qqImageSelect')} />
        : <p role="alert">{t('qqImagePreviewFailed')}</p>)}
      <div><Button disabled={disabled || !image || preview?.image !== image || !preview.url || !!result}
        onClick={() => void send()}>{result === 'sending' ? t('qqImageSending') : t('qqImageSend')}</Button></div>
      {result && result !== 'sending' && <p role="status">{t(outcomeLabel[result.status])}</p>}
    </>)}
  </div>
}
