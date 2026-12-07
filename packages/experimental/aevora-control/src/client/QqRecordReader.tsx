/** A desktop-only transcript for one recipient, with an optional original-Session filter. */
import { useEffect, useRef, useState } from 'react'
import type { QqReviewPage, QqReviewQuery, QqReviewSource, QqReviewTarget } from '../qq-social-types.ts'
import type { QqSocialApi } from './QqSocialPanel.tsx'
import type { AevoraControlKey } from './locales.ts'
import { Button, Choice, Input, sessionChoices } from './QqControls.tsx'
import css from './QqConversation.module.css'

function refOf({ sessionId, seq, revision }: QqReviewSource): QqReviewSource { return { sessionId, seq, revision } }
function rowKey(ref: QqReviewSource) { return JSON.stringify([ref.sessionId, ref.seq, ref.revision]) }

export function QqRecordReader({ api, target, label, companion, active, t, onBack }: {
  api: QqSocialApi; target: QqReviewTarget; label: string; companion: string; active: boolean
  t: (key: AevoraControlKey) => string; onBack: () => void
}) {
  const [filter, setFilter] = useState('')
  const [loaded, setLoaded] = useState<{
    target: QqReviewTarget; api: QqSocialApi; currentSession: string; sessions: QqReviewPage['sessions']; page?: QqReviewPage
  }>()
  const catalog = loaded?.target === target && loaded.api === api ? loaded : undefined
  const page = catalog?.page
  const [question, setQuestion] = useState(''), [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState('')
  const version = useRef(0), heading = useRef<HTMLHeadingElement>(null), log = useRef<HTMLElement>(null)
  const pendingFocus = useRef('')
  const run = async (action: () => Promise<QqReviewPage>, failure: AevoraControlKey, success = '') => {
    const token = ++version.current
    setBusy(true); setNotice('')
    try {
      const result = await action()
      if (version.current === token) {
        setLoaded({ target, api, currentSession: result.sessionId, sessions: result.sessions, page: result })
        setNotice(success)
      }
    } catch { if (version.current === token) setNotice(t(failure)) }
    finally { if (version.current === token) setBusy(false) }
  }
  const browse = (sessionId: string, cursor: Pick<QqReviewQuery, 'before' | 'focus'> = {}) => {
    setFilter(sessionId); setQuestion('')
    setLoaded(last => last && { target: last.target, api: last.api, currentSession: last.currentSession, sessions: last.sessions })
    pendingFocus.current = cursor.focus ? rowKey(cursor.focus) : ''
    return run(() => api.browse({ ...target, ...(sessionId && { sessionId }), ...cursor }), 'qqReadFailed')
  }
  useEffect(() => {
    heading.current?.focus()
    void browse('')
    return () => { version.current++ }
  }, [api, target])
  useEffect(() => {
    if (!page || !pendingFocus.current) return
    const node = Array.from(log.current?.querySelectorAll<HTMLElement>('[data-record]') ?? []).find(el => el.dataset.record === pendingFocus.current)
    node?.focus()
    pendingFocus.current = ''
  }, [page])
  const options = sessionChoices((catalog?.sessions ?? []).map(s => s.title || !s.id.startsWith('session-aevora-qq-') ? s :
    { ...s, title: t(target.kind === 'group' ? 'qqGroupDedicated' : 'qqDedicated') }), t('qqUntitled'))
  const messages = page?.rows.filter(row => row.direction !== 'shared') ?? []
  const shares = page?.rows.filter(row => row.direction === 'shared') ?? []
  const date = (at: number) => new Date(at).toLocaleDateString()
  const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return <section ref={log} className={css.reader} aria-label={label} aria-busy={busy}>
    <header><div className={css.toolbar}><Button onClick={onBack}>{t('qqReviewClose')}</Button>
      <small className={css.meta}>{t(target.kind === 'group' ? 'qqGroupSource' : 'qqSource')}</small></div>
      <h1 ref={heading} tabIndex={-1}>{label}</h1>
      <Choice label={t('qqReviewSession')} value={filter}
        items={[{ id: '', label: t('qqAllSessions') }, ...options.map(o => ({ ...o,
          label: o.id === catalog?.currentSession ? o.label + ' · ' + t('qqCurrentBinding') : o.label }))]}
        disabled={busy || !catalog} onChange={id => void browse(id)} />
    </header>
    {notice && <p role="status">{notice}</p>}
    {!page && (busy ? <p role="status">{t('qqLoading')}</p> : <Button onClick={() => void browse(filter)}>{t('qqRefresh')}</Button>)}
    {page && <>
      <div className={css.toolbar}>{page.before && <Button disabled={busy} onClick={() => void browse(filter, { before: page.before! })}>{t('qqOlder')}</Button>}
        <Button disabled={busy} onClick={() => void browse(filter)}>{t('qqLatest')}</Button></div>
      {!messages.length && <p>{t('qqReviewEmpty')}</p>}
      <ol className={css.log}>{messages.map((row, index) => {
        const previous = messages[index - 1]
        const speaker = row.own ? companion : target.kind === 'private' ? label : t('qqMember') + (row.member ? ' ' + row.member : '')
        return <li key={rowKey(row)} data-record={rowKey(row)} data-companion={row.own} tabIndex={-1} className={css.message}>
          {(!previous || date(previous.at) !== date(row.at)) && <small className={css.date}>{date(row.at)}</small>}
          <span className={css.meta}>{speaker} · <time dateTime={new Date(row.at).toISOString()}>{time(row.at)}</time></span>
          <p className={css.bubble}>{row.text}</p>
          {active && row.sessionId === page.sessionId && row.seq === page.replySeq && <Button disabled={busy} onClick={() => void run(async () => {
            await api.replyFromDesktop(target, row.sessionId, row.seq)
            return api.browse({ ...target, ...(filter && { sessionId: filter }) })
          }, 'qqReviewError', t('qqSent'))}>{t('qqReplyAsGroup')} · {label}</Button>}
        </li>
      })}</ol>
      {page.delivery && <p className={css.meta}>{t('qqReceipt')} · {t(page.delivery.status === 'sent' ? 'qqSent' : 'qqUncertain')}</p>}
      {shares.length > 0 && <aside className={css.lookup}><h3>{t('qqShareWith')}</h3>{shares.map(row =>
        <p tabIndex={-1} data-record={rowKey(row)} key={rowKey(row)}>{row.text}</p>)}</aside>}
      {(active && page.rows.length > 0 || page.answers.length > 0) && <aside className={css.lookup}>
        <Button aria-expanded={asking} onClick={() => setAsking(!asking)}>{t('qqPrivateLookup')}</Button>
        {asking && <>
          {page.answers.map((answer, index) => <div className={css.lookup} key={index}><strong>{answer.question}</strong><p>{answer.text}</p>
            <div className={css.toolbar}><span className={css.source}>{t('qqEvidence')} · {label}</span>
              {answer.sources.map((ref, i) => <Button key={rowKey(ref)} disabled={busy} onClick={() => void browse(filter, { focus: ref })}>{t('qqSeeOriginal')} {i + 1}</Button>)}</div></div>)}
          {active && page.rows.length > 0 && <form className={css.lookup} onSubmit={e => {
            e.preventDefault()
            const q = question.trim()
            if (!q || busy) return
            void run(async () => {
              const answer = await api.askRecords(target, page.rows.map(refOf), q)
              return { ...page, answers: [...page.answers, answer] }
            }, 'qqAskFailed')
          }}><label>{t('qqAskPrivate')}<Input value={question} onChange={e => setQuestion(e.currentTarget.value)} /></label>
            <Button type="submit" disabled={busy || !question.trim()}>{t('qqAskAction')}</Button></form>}
        </>}
      </aside>}
    </>}
  </section>
}
