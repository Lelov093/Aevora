/** Read a saved diary and address a question to one of its original paragraphs. */
import type { Context } from '@deepseek-ai/cordis'
import type { ReactNode } from 'react'
import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ConversationNodeDefinitionInput } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { useState } from 'react'
import { Button, TextArea } from './AevoraControls.tsx'
import css from './CompanionDiary.module.css'
import { DIARY_PAGE, diaryPage, type DiaryPage } from '../diary-record.ts'
import type { AevoraControlKey } from './locales.ts'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    /** One dated diary entry or its paragraph reply in this conversation. */
    'aevora-diary': DiaryPage
  }
}

const definition: ConversationNodeDefinitionInput<DiaryPage> = {
  kind: 'aevora-diary', target: 'chat',
  match: { [DIARY_PAGE]: e => {
    const page = diaryPage.safeParse(e.data).data
    return 'ignorable' in e && e.ignorable === true && page ? { id: page.id, role: 'start' } : null
  } },
  start: (_ctx, m) => diaryPage.parse(m.event.data),
  update: ctx => ctx.state,
  buildViewNode: ctx => ctx.start && ctx.state ? { id: ctx.id, key: ctx.key, kind: 'aevora-diary', target: 'chat',
    anchorSeq: ctx.start.event.seq, location: { kind: 'session' }, visibility: 'visible', data: ctx.state } : null,
}

type Labels = (key: AevoraControlKey) => string
type DiaryProps = {
  node: Pick<ChatNode<'aevora-diary'>, 'data'>
  label: Labels
} & ({ submit(line: string): Promise<void>; paragraph?: number; openParagraph?: never }
  | { openParagraph(index: number): void; submit?: never; paragraph?: never; writtenTime: string; memoryControl?: ReactNode })

const sourceLabels = { user: 'diaryUser', companion: 'diaryCompanion', activity: 'diaryActivity', reading: 'diaryReading' } as const

/** @param props - Saved evidence and diary labels. @returns The original source list or reading link. */
export function DiarySources({ page, label }: { page: Pick<DiaryPage, 'sources' | 'url'>; label: Labels }) {
  if (page.sources?.length) return <details className={css.sources}>
    <summary>{label('diarySources')} ({page.sources.length})</summary>
    <ul>{page.sources.map(item => <li key={item.seq}>
      <time dateTime={item.at}>{new Date(item.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</time>
      <span>{label(sourceLabels[item.kind])}</span>
      {item.url ? <a href={item.url} target="_blank" rel="noreferrer">{item.label || item.url}</a> : item.label && <span>{item.label}</span>}
    </li>)}</ul>
  </details>
  return page.url && <footer className={css.source}><span>{label('diarySource')}</span>
    <a href={page.url} target="_blank" rel="noreferrer">{new URL(page.url).hostname}</a></footer>
}

/**
 * @param props - Saved entry and the command sender bound to its conversation.
 * @returns The diary reader or its paragraph reply.
 */
export function DiaryRow(props: DiaryProps) {
  const { node, label, submit } = props
  const page = node.data
  const [selected, select] = useState<number | undefined>(props.paragraph)
  const [question, edit] = useState('')
  const [busy, wait] = useState(false)
  const [error, report] = useState('')
  const source = <DiarySources page={page} label={label} />
  if (page.followup) return <article className={css.paper}>
    <header className={css.title}>{page.author} · {label('diaryReply')}</header>
    <blockquote className={css.quote}>{page.followup.quote}</blockquote><p>{page.followup.question}</p>
    {page.paragraphs.map((p, i) => <p key={i} className={css.prose}>{p}</p>)}{source}
  </article>
  const form = selected !== undefined && submit && <form className={css.question} onSubmit={async e => {
      e.preventDefault()
      if (busy || !question.trim()) return
      wait(true); report('')
      try {
        await submit('/aevora-diary ask ' + page.readSeq + ' ' + (selected + 1) + ' ' + question.trim())
        edit(''); select(undefined)
      } catch (cause) { report(cause instanceof Error ? cause.message : label('diaryError')) }
      finally { wait(false) }
    }}>
      <blockquote className={css.quote}>{page.paragraphs[selected]}</blockquote>
      <label>{label('diaryQuestion')} <TextArea rows={3} maxLength={500} disabled={busy} value={question} onChange={e => edit(e.target.value)} /></label>
      <Button type="submit" disabled={busy || !question.trim()}>{label(busy ? 'diarySending' : 'diarySend')}</Button>
      {error && <p role="alert">{error}</p>}
    </form>
  if (props.paragraph !== undefined) return <>{form}{source}</>
  return <details open className={css.paper}>
    <summary className={css.heading}><span className={css.title}>{page.author} · {label('diaryTitle')}</span>
      <time dateTime={page.writtenAt}>{props.openParagraph ? props.writtenTime : new Date(page.writtenAt).toLocaleDateString()}</time>
      <i aria-hidden="true" /></summary>
    <small className={css.readAt}>{page.day
      ? <>{label('diaryDay')} <time dateTime={page.day}>{page.day}</time></>
      : <>{label('diaryReadAt')} <time dateTime={page.readAt}>{new Date(page.readAt).toLocaleString()}</time></>}</small>
    {page.paragraphs.map((p, i) => <section className={css.passage} data-selected={selected === i} key={i}><p className={css.prose}>{p}</p>
      <Button type="button" disabled={busy} aria-pressed={selected === i}
        onClick={() => { if (props.openParagraph) props.openParagraph(i); else { select(i); report('') } }}>{label('diaryAsk')} {i + 1}</Button>
    </section>)}
    {source}{props.openParagraph && props.memoryControl}{form}
  </details>
}

/** Submit an explicit paragraph question to the Session that owns the entry. */
export async function submitDiaryQuestion(ctx: Context, sessionId: SessionId, line: string, label: Labels): Promise<void> {
  const result = await ctx.remote.commands.execute(sessionId, line, [])
  if (!result.ok) throw Error(result.error.message)
  if (!result.value) throw Error(label('diaryError'))
  if (result.value.result.kind === 'error') throw Error(result.value.result.text)
}

/**
 * Attach diary rendering and paragraph commands to the Session owning each row.
 * @param ctx - Conversation and command Remote scope.
 * @param label - Companion locale binding.
 */
export function installCompanionDiaryRow(ctx: Context, label: Labels): void {
  ctx.slots.inject('conversation.chat.node', function* () {
    yield ctx.uiConversation.events.register(definition)
    yield ctx.slots.register({ name: 'conversation.chat.node', key: 'aevora-diary',
      inject: sessionId => ({ label, submit: (line: string) => submitDiaryQuestion(ctx, sessionId, line, label) }),
    }, DiaryRow)
  })
}
