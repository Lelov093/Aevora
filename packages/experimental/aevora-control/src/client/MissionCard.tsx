/** A saved task has one interactive card in its original chat. */
import type { Context } from '@deepseek-ai/cordis'
import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ConversationNodeDefinitionInput } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import type { Mission, MissionChange, MissionStep } from '../mission-types.ts'
import type { UsageAttempt } from '../usage-types.ts'
import { Button } from './AevoraControls.tsx'
import type { AevoraControlKey } from './locales.ts'
import { errors, NoteFields, phases, readNotes, type MissionApi, type MissionLabel } from './MissionDirectory.tsx'
import css from './Mission.module.css'

const marker = z.object({ sessionId: z.string().min(1).transform(SessionId), id: z.string().min(1), title: z.string() })
type Marker = z.infer<typeof marker>
declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    /** Address of a local task in its owning Session. */
    'aevora-mission': Marker
  }
}

const missionNode: ConversationNodeDefinitionInput<Marker> = {
  kind: 'aevora-mission', target: 'chat',
  match: { 'plugin:aevora-control/mission': event => {
    const row = marker.safeParse(event.data).data
    return 'ignorable' in event && event.ignorable === true && row ? { id: row.id, role: 'start' } : null
  } },
  start: (_context, match) => marker.parse(match.event.data),
  update: context => context.state,
  buildViewNode: (context): ChatNode<'aevora-mission'> | null => context.start && context.state ? {
    id: context.id, key: context.key, kind: 'aevora-mission', target: 'chat',
    anchorSeq: context.start.event.seq, location: { kind: 'session' }, visibility: 'visible', data: context.state,
  } : null,
}

const states = { ready: 'missionReady', running: 'missionRunning', done: 'missionDone', cancelled: 'missionCancelled',
  failed: 'missionFailed', timeout: 'missionTimeout', limit: 'missionLimit', invalid: 'missionInvalid', unknown: 'missionUnknown' } as const
const roles = { organize: 'missionOrganize', review: 'missionReview' } as const
type Action = Exclude<MissionChange, { action: 'create' | 'notes' }>
type Confirmation = Pick<Action, 'action' | 'step'>
type View = { task: Mission; t: MissionLabel }

function Product({ task, t }: View) {
  return <section className={css.stack} data-mission-product="">
    <h3>{task.plan.title}</h3>
    {task.steps.some(s => s.state !== 'done') && <strong>{t('missionPartial')}</strong>}
    <small>{t('missionAttribution')}</small>
    {task.plan.sources.map((source, index) => <article key={index} className={css.source}>
      <h4>{t('missionSource', { source: String(index + 1) })}</h4>
      {task.steps.map(item => <div key={item.id} data-mission-contribution={item.role}>
        <strong>{t(roles[item.role])}</strong>
        <p>{item.findings[index]?.text ?? t(states[item.state])}</p>
      </div>)}
      <blockquote>{source}</blockquote>
    </article>)}
  </section>
}

function Receipts({ task, t, api }: View & { api: MissionApi }) {
  const [attempts, setAttempts] = useState<UsageAttempt[]>([])
  useEffect(() => {
    const stop = new AbortController()
    void api.usage(task.sessionId, stop.signal).then(report => {
      if (!stop.signal.aborted) setAttempts(report?.groups.find(group => group.id === task.sessionId)?.attempts ?? [])
    }, () => { if (!stop.signal.aborted) setAttempts([]) })
    return () => stop.abort()
  }, [api, task.sessionId, task.revision])
  return <section className={css.stack} data-mission-receipts="">
    {task.steps.map(item => <div key={item.id} className={css.step}>
      <strong>{t(roles[item.role])} · {t(states[item.state])}</strong>
      <small>{t('missionRunId')} · {item.id}</small>
      {item.requestSeq !== null && <small>{t('missionRequest')} · #{item.requestSeq}</small>}
      {attempts.filter(row => row.purpose === 'mission' && row.operation === '#' + item.requestSeq).map(row =>
        <p key={row.seq}>#{row.seq} · {row.model} · {row.tokens === null ? t('missionNoUsage') : t('missionTimeBudget',
          { tokens: String(row.tokens), seconds: row.durationMs === null ? '—' : String(row.durationMs / 1000) })}
          {row.fee && ' · ' + row.fee.amount + ' ' + row.fee.currency}</p>)}
      {!attempts.some(row => row.purpose === 'mission' && row.operation === '#' + item.requestSeq) && <small>{t('missionNoUsage')}</small>}
    </div>)}
  </section>
}

/** @param props - Original chat identity and owner controls. @returns The last confirmed task and its explicitly opened results. */
export function MissionCard({ api, address, t }: { api: MissionApi; address: Marker; t: MissionLabel }) {
  const [task, setTask] = useState<Mission>()
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<Confirmation>()
  const [error, setError] = useState<AevoraControlKey>()
  const [refresh, reload] = useState(0)
  const [editing, edit] = useState(false)
  const [product, open] = useState(false)
  const [receipts, inspect] = useState(false)
  const [scope, show] = useState(false)
  const generation = useRef(0)
  const running = task?.steps.some(s => s.state === 'running')
  useEffect(() => {
    let live = true
    const request = ++generation.current
    const load = () => {
      void api.read(address.sessionId).then(next => {
        if (!live || request !== generation.current) return
        if (next && next.id === address.id && next.sessionId === address.sessionId) {
          setTask(next)
          setError(undefined)
        } else setError('missionUnavailable')
      }, () => { if (live && request === generation.current) setError('missionUnavailable') })
    }
    load()
    return () => { live = false }
  }, [api, address.id, address.sessionId, refresh])
  useEffect(() => {
    if (running && !busy && !editing && !confirm && !error) {
      const timer = window.setTimeout(() => reload(n => n + 1), 1500)
      return () => window.clearTimeout(timer)
    }
  }, [running, task, busy, editing, confirm, error])
  async function submit(change: MissionChange) {
    generation.current++
    setBusy(true)
    setConfirm(undefined)
    try {
      const result = await api.change(change)
      if (result.task?.id === address.id && result.task.sessionId === address.sessionId) setTask(result.task)
      if (result.kind !== 'ok') setError(errors[result.kind])
      else { setError(undefined); edit(false); show(false) }
    } catch (failure) { setError('missionUncertain') }
    finally { setBusy(false) }
  }
  const retry = <Button disabled={busy || editing} onClick={() => { setConfirm(undefined); reload(n => n + 1) }}>{t('refresh')}</Button>
  if (!task) return <section className={css.card}>
    <p role={error ? 'alert' : 'status'}>{t(error ?? 'missionPending')}</p>{retry}</section>
  const { plan, phase, steps, id, sessionId, revision } = task
  const ref = { id, sessionId, revision }
  const change = (action: Action['action'], step: Action['step'] = 'both') => submit({ ...ref, action, step })
  const closed = phase === 'completed' || phase === 'cancelled'
  const delivered = steps.some(s => s.state === 'done')
  const available = !busy && !error && !confirm && !editing
  const dispatching = confirm?.action === 'start'
  const status = (item: MissionStep) => t(states[item.state])
  return <article className={css.card} data-mission-card={phase} aria-busy={busy}>
    <header className={css.row}><span className={css.badge}>{t('missionTitle')} · {t(phases[phase])}</span>{retry}</header>
    <h3>{plan.title}</h3>
    <div><strong>{t('missionCriteria')}</strong><p>{plan.criteria}</p></div>
    {!editing && <section className={css.notice}>
      {plan.progress && <p><strong>{t('missionProgress')}</strong> · {plan.progress}</p>}
      {plan.dependencies && <p><strong>{t('missionDependencies')}</strong> · {plan.dependencies}</p>}
      <p><strong>{t('missionNext')}</strong> · {plan.next}</p>
    </section>}
    {editing && <form className={css.stack} noValidate onSubmit={event => {
      event.preventDefault()
      void submit({ action: 'notes', ...ref, notes: readNotes(new FormData(event.currentTarget)) })
    }}>
      <NoteFields notes={plan} t={t} />
      <div className={css.row}><Button type="submit" disabled={busy}>{t('missionSaveNotes')}</Button>
        <Button disabled={busy} onClick={() => edit(false)}>{t('readingCancel')}</Button></div>
    </form>}
    <div className={css.columns}>
      {steps.map(item => <section key={item.id} className={css.step} data-mission-step={item.state}>
        <div className={css.row}><strong>{t(roles[item.role])}</strong><span>{status(item)}</span></div>
        <p>{plan[item.role].instruction}</p>
        <small>{t('missionTimeBudget', { tokens: String(plan[item.role].tokens), seconds: String(plan[item.role].seconds) })}</small>
        {phase === 'open' && item.state === 'ready' && <Button disabled={!available}
          onClick={() => setConfirm({ action: 'start', step: item.role })}>{t('missionCheck')}</Button>}
        {item.state === 'running' && <Button disabled={busy} onClick={() => void change('stop', item.role)}>{t('missionStop')}</Button>}
      </section>)}
    </div>
    <div className={css.row}>
      {phase === 'open' && steps.every(s => s.state === 'ready') && <Button disabled={!available}
        onClick={() => setConfirm({ action: 'start', step: 'both' })}>{t('missionBoth')}</Button>}
      <Button aria-expanded={scope || dispatching} disabled={dispatching} onClick={() => show(!scope)}>{t('missionBriefs')}</Button>
      {delivered && <Button aria-expanded={product} onClick={() => open(!product)}>{t(product ? 'missionHide' : 'missionProduct')}</Button>}
      {steps.some(s => s.state !== 'ready') && <Button aria-expanded={receipts} onClick={() => inspect(!receipts)}>{t('missionReceipt')}</Button>}
    </div>
    {(scope || dispatching) && <section className={css.source}><small>{t('missionScope')}</small>
      <ol>{plan.sources.map((s, i) => <li key={i}>{s}</li>)}</ol></section>}
    {confirm && <section className={css.notice}>
      {dispatching && <strong>{confirm.step === 'both' ? t('missionBoth') : t(roles[confirm.step])}</strong>}
      <p>{t(dispatching ? 'missionDispatch' : confirm.action === 'complete' ? 'missionKeep' : 'missionBreak')}</p>
      <div className={css.row}>
        <Button disabled={busy} onClick={() => void change(confirm.action, confirm.step)}>
          {t(dispatching ? 'missionConfirm' : confirm.action === 'cancel' ? 'missionConfirmCancel'
            : confirm.action === 'pause' ? 'missionConfirmPause' : 'missionConfirmComplete')}
        </Button>
        <Button disabled={busy} onClick={() => setConfirm(undefined)}>{t('readingCancel')}</Button>
      </div>
    </section>}
    {error && <p role="alert">{t(error)}</p>}
    {product && <Product task={task} t={t} />}
    {receipts && <Receipts api={api} task={task} t={t} />}
    {!closed && <>
      <small>{t('missionManual')}</small>
      <div className={css.row}>
        <Button disabled={!available} onClick={() => edit(true)}>{t('missionChangeNotes')}</Button>
        {phase === 'paused' ? <Button disabled={!available} onClick={() => void change('resume')}>{t('missionResume')}</Button>
          : <Button disabled={!available} onClick={() => setConfirm({ action: 'pause', step: 'both' })}>{t('missionPause')}</Button>}
        {phase === 'open' && !running && delivered && !steps.some(s => s.state === 'unknown') &&
          <Button disabled={!available} onClick={() => setConfirm({ action: 'complete', step: 'both' })}>{t('missionComplete')}</Button>}
        <Button disabled={!available} onClick={() => setConfirm({ action: 'cancel', step: 'both' })}>{t('missionCancel')}</Button>
      </div>
    </>}
  </article>
}

/** @param ctx - Chat renderer scope. @param api - Local task service. @param t - Aevora labels. */
export function installMissionCard(ctx: Context, api: MissionApi, t: MissionLabel) {
  function Row({ node, session }: { node: ChatNode<'aevora-mission'>; session: SessionId }) {
    return session === node.data.sessionId ? <MissionCard key={node.data.id} api={api} address={node.data} t={t} />
      : <Button onClick={() => api.open(node.data.sessionId)}>{t('missionOriginal')}</Button>
  }
  ctx.slots.inject('conversation.chat.node', function* () {
    yield ctx.uiConversation.events.register(missionNode)
    yield ctx.slots.register({ name: 'conversation.chat.node', key: 'aevora-mission', inject: session => ({ session }) }, Row)
  })
}
