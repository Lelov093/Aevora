/** Connect a QQ bot and control where this companion may speak. */
import { useEffect, useRef, useState } from 'react'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment/types'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import { Button, Input, Choice as SettingsChoice, sessionChoices } from './QqControls.tsx'
import conversation from './QqConversation.module.css'
import type { QqConnectionProblem, QqInboxProblem, QqRule, QqRuleChange, QqSessionChoice, QqSocialState, QqReviewQuery, QqReviewSource, QqReviewTarget, QqReviewPage, QqReviewAnswer } from '../qq-social-types.ts'
import type { AevoraControlKey } from './locales.ts'
import { QqRecordReader } from './QqRecordReader.tsx'
import { QqOwnerImageShare } from './QqOwnerImageShare.tsx'
import type { QqOwnerImageChoice, QqOwnerImageRequest, QqOwnerImageResult } from '../qq-owner-image-record.ts'
import css from './AevoraPluginsTab.module.css'

export interface QqSocialApi {
  read(): Promise<QqSocialState>
  connect(partner: string, revision: number, appId: string, active: boolean, secret?: string): Promise<QqSocialState>
  configure(request: QqRuleChange): Promise<QqSocialState>
  pair(partner: string, revision: number, kind: 'private' | 'group'): Promise<QqSocialState>
  browse(target: QqReviewQuery): Promise<QqReviewPage>
  askRecords(target: QqReviewTarget, sources: QqReviewSource[], question: string): Promise<QqReviewAnswer>
  replyFromDesktop(target: QqReviewTarget, sessionId: string, through: number): Promise<QqReviewAnswer>
  ownerImageChoices(target: QqReviewTarget, sessionId: SessionId): Promise<QqOwnerImageChoice[]>
  sendOwnerImage(target: QqReviewTarget, sessionId: SessionId, source: QqOwnerImageRequest): Promise<QqOwnerImageResult>
  previewOwnerImage(sessionId: SessionId, attachment: ImageAttachmentRef, signal: AbortSignal): Promise<string>
  ownerTargets(): Promise<QqSessionChoice[]>
  bindOwner(partner: string, appId: string, accountRevision: number, contact: string, revision: number, target: string): Promise<QqSocialState>
}
type RuleSettings = Pick<QqRule, 'kind' | 'peer' | 'label' | 'topic' | 'allTopics' | 'controls' | 'sessionTarget' | 'ownerSession' | 'minutes' | 'revision' | 'active'> & { shareText?: string }
type TopicMode = 'addressed' | 'keywords' | 'all'
type Draft = Omit<RuleSettings, 'minutes'> & { minutes: number | ''; scope: TopicMode; customInterval: boolean }
function topicMode(rule: RuleSettings): TopicMode {
  return rule.allTopics ? 'all' : rule.topic.trim() ? 'keywords' : 'addressed'
}
const scopes = ['addressed', 'keywords', 'all'] as const
const scopeLabel = { addressed: 'qqAddressed', keywords: 'qqKeywords', all: 'qqAnyTopic' } as const
const statusKey = { off: 'qqOff', ready: 'qqReady', connecting: 'qqConnecting', failed: 'qqFailed' } as const
const inboxMessages = {
  missing: 'qqInboxMissing', unavailable: 'qqInboxUnavailable', partial: 'qqInboxPartial', mismatch: 'qqInboxMismatch',
  changed: 'qqInboxChanged', revoked: 'qqInboxRevoked', unconfirmed: 'qqInboxUnconfirmed',
} as const satisfies Record<QqInboxProblem, AevoraControlKey>
const connectionMessages = {
  occupied: 'qqOccupiedHelp', changed: 'qqConnectionChanged', 'app-id': 'qqAppInvalid', missing: 'qqSecretMissing',
  credential: 'qqSecretFailed', storage: 'qqAccountFailed', unconfirmed: 'qqConnectionUnknown', cleanup: 'qqCleanupFailed',
} as const satisfies Record<QqConnectionProblem, AevoraControlKey>
const outcomes: Readonly<Record<string, AevoraControlKey>> = { quiet: 'qqQuiet', cooldown: 'qqCooldown', considering: 'qqWorking',
  sent: 'qqSent', wait: 'qqWait', skip: 'qqQuiet', unknown: 'qqUncertain', failed: 'qqOutcomeFailed', cancelled: 'qqCancelled',
  'target-unavailable': 'qqTargetUnavailable' }

function OwnerBinding({ rule, api, t, busy, otherOwner, save }: {
  rule: QqRule; api: QqSocialApi; t: (key: AevoraControlKey) => string; busy: boolean; otherOwner: boolean
  save: (target: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [choices, setChoices] = useState<QqSessionChoice[]>()
  const [target, select] = useState(rule.ownerSession ?? '')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!open) return
    let live = true
    setChoices(undefined); setFailed(false)
    api.ownerTargets().then(rows => { if (live) setChoices(rows) }, () => { if (live) setFailed(true) })
    return () => { live = false }
  }, [api, open])
  return <div className={css.readingForm}>
    {!rule.sessionTarget && <span>{rule.ownerSession ? t('qqOwnerSession') + ' · ' + (rule.ownerTitle && rule.ownerTitle !== rule.ownerSession ? rule.ownerTitle : t('qqUntitled')) : t('qqDedicated')}</span>}
    {open ? <>
      <p>{t('qqOwnerHint')} <code>{rule.peer}</code></p>
      {failed && <p role="alert">{t('qqLoadError')}</p>}
      {choices && <SettingsChoice label={t('qqTarget')} value={target} disabled={busy || !rule.active}
        items={[...sessionChoices(choices, t('qqUntitled')),
          { id: 'new', label: t('qqNewChat') }]} onChange={select} />}
      <div className={css.readingActions}>
        <Button disabled={busy || !rule.active || !choices || !target || target === rule.ownerSession}
          onClick={() => save(target)}>{t(rule.ownerSession ? 'qqRebind' : 'qqConfirmOwner')}</Button>
        {rule.ownerSession && <Button disabled={busy} onClick={() => save('')}>{t('qqWithdrawOwner')}</Button>}
        <Button disabled={busy} onClick={() => setOpen(false)}>{t('qqCancel')}</Button>
      </div>
    </> : !otherOwner && (rule.active || rule.ownerSession) && <div><Button disabled={busy}
      onClick={() => setOpen(true)}>{t(rule.ownerSession ? 'qqManageOwner' : 'qqSetOwner')}</Button></div>}
  </div>
}

function ExternalTarget({ api, t, draft, update }: { api: QqSocialApi; t: (key: AevoraControlKey) => string; draft: Draft; update: (value: Draft) => void }) {
  const [rows, setRows] = useState<QqSessionChoice[]>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    api.ownerTargets().then(items => { if (live) setRows(items) }, () => { if (live) setFailed(true) })
    return () => { live = false }
  }, [api])
  return <><SettingsChoice label={t('qqExternalTarget')} value={draft.sessionTarget || 'dedicated'} disabled={!rows}
    items={[{ id: 'dedicated', label: t('qqDedicated') }, ...sessionChoices(rows ?? [], t('qqUntitled')),
      { id: 'new', label: t('qqNewChat') }]} onChange={id => update({ ...draft, sessionTarget: id === 'dedicated' ? '' : id })} />
    {failed && <p role="alert">{t('qqLoadError')}</p>}
    <label>{t('qqShareWith')} · {draft.label}<Input value={draft.shareText ?? ''} onChange={e => update({ ...draft, shareText: e.currentTarget.value })} /></label>
  </>
}

export function QqSocialPanel({ api, t, openSession, onReview }: {
  onReview?: (open: boolean) => void
  api: QqSocialApi; t: (key: AevoraControlKey) => string; openSession?: ((id: string) => void) | undefined
}) {
  const [open, setOpen] = useState(true), [state, setState] = useState<QqSocialState>()
  const [app, setApp] = useState(''), [secret, setSecret] = useState(''), [draft, setDraft] = useState<Draft>()
  const [busy, setBusy] = useState(false), [error, setError] = useState<AevoraControlKey>()
  const refreshRequired = error === 'qqConnectionUnknown' || error === 'qqConnectionChanged' || error === 'qqOccupiedHelp' || error === 'qqLoadError'
  const version = useRef(0)
  const [reader, setReader] = useState<QqReviewTarget>()
  const [receipt, setReceipt] = useState<string>()
  const lastRead = useRef('')
  const returnTo = useRef<HTMLButtonElement | null>(null)
  const apply = (next: QqSocialState) => {
    if (!state) setApp(next.appId)
    if (state && (state.partner !== next.partner || state.revision !== next.revision || state.appId !== next.appId)) {
      setDraft(undefined); setSecret(''); setApp(next.appId)
    }
    setState(next)
    if (next.pairing?.peer) {
      const pair = next.pairing
      setDraft(current => current && !current.revision && current.kind === pair.kind && !current.peer ? { ...current, peer: pair.peer } : current)
    }
  }
  useEffect(() => {
    if (!open) return
    let live = true
    const seq = ++version.current
    api.read().then(value => { if (live && seq === version.current) apply(value) },
      () => { if (live && seq === version.current) setError('qqLoadError') })
    return () => { live = false; version.current++ }
  }, [api, open])
  const run = async (action: () => Promise<QqSocialState>, done?: () => void, failure: 'qqError' | 'qqLoadError' | 'qqConnectionUnknown' = 'qqError') => {
    const seq = ++version.current
    setBusy(true); setError(undefined)
    try {
      const next = await action()
      if (seq === version.current) { apply(next); done?.() }
    } catch (cause) {
      const problem = remoteErrorOf(cause)
      if (seq === version.current) setError(problem?.code === 'aevora/qq-connection' ? connectionMessages[problem.details.reason] : failure)
    } finally { if (seq === version.current) setBusy(false) }
  }
  useEffect(() => {
    if (!open || busy || (state?.status !== 'connecting' && !(state?.pairing && !state.pairing.peer))) return
    const seq = version.current
    let live = true
    const timer = window.setTimeout(() => {
      api.read().then(next => { if (live && seq === version.current) { apply(next); setError(undefined) } },
        () => { if (live && seq === version.current) setError('qqLoadError') })
    }, 2000)
    return () => { live = false; window.clearTimeout(timer) }
  }, [api, open, busy, state])
  const save = (rule: RuleSettings, active: boolean) => {
    if (!state) return
    void run(() => api.configure({ kind: rule.kind, peer: rule.peer, label: rule.label, topic: rule.topic, minutes: rule.minutes, revision: rule.revision,
      ...(rule.controls && { controls: rule.controls }), ...(active && rule.sessionTarget !== undefined && { sessionTarget: rule.sessionTarget }),
      ...(rule.shareText?.trim() && { shareText: rule.shareText.trim() }), ...(rule.kind === 'group' && rule.allTopics && { allTopics: true }), active, partner: state.partner, appId: state.appId, accountRevision: state.revision,
      expectedModel: state.selectedModel, expectedProvider: state.selectedProvider }), () => setDraft(undefined))
  }
  const selected = state && reader && state.partner === reader.partner && state.appId === reader.appId && state.revision === reader.accountRevision
    ? state.rules.find(r => !r.ownerSession && r.kind === reader.kind && r.peer === reader.peer && r.revision === reader.revision) : undefined
  const reading = !!selected
  useEffect(() => { onReview?.(reading); return () => onReview?.(false) }, [onReview, reading])
  useEffect(() => {
    if (reader && !selected) setReader(undefined)
    if (!reader && returnTo.current) { returnTo.current.focus(); returnTo.current = null; lastRead.current = '' }
  }, [reader, selected])
  if (reader && selected && state) return <QqRecordReader api={api} target={reader} label={selected.label} companion={state.name}
    active={state.active && selected.active} t={t} onBack={() => setReader(undefined)} />
  const editor = draft && state ? <form className={css.readingForm} onSubmit={event => { event.preventDefault()
    if (draft.minutes === '' || (draft.customInterval && (!Number.isInteger(draft.minutes) || draft.minutes < 1 || draft.minutes > 1440)) || (draft.kind === 'group' && draft.scope === 'keywords' && !draft.topic.trim())) return
    save({ ...draft, minutes: draft.minutes, allTopics: draft.kind === 'group' && draft.scope === 'all',
      topic: draft.kind === 'group' && draft.scope === 'keywords' ? draft.topic.trim() : '' }, draft.active) }}>
    <SettingsChoice label={t('qqKind')} value={draft.kind} disabled={busy || !!draft.revision} items={[
      { id: 'private', label: t('qqPrivate') }, { id: 'group', label: t('qqGroup') }]}
      onChange={value => setDraft({ ...draft, kind: value === 'group' ? 'group' : 'private', peer: '' })} />
    {!draft.revision && <><span>{t('qqKeyHint')}</span><div><Button type="button" disabled={busy || state.status !== 'ready'}
      onClick={() => void run(() => api.pair(state.partner, state.revision, draft.kind))}>{t('qqPair')}</Button></div>
      {state.pairing?.kind === draft.kind && !state.pairing.peer && <p role="status"><code>{state.pairing.code}</code> · {t('qqPairHint')}</p>}</>}
    <div className={css.readingFields}><label>{t('qqPeer')}<Input required disabled={!!draft.revision} maxLength={128} value={draft.peer}
      onChange={e => setDraft({ ...draft, peer: e.currentTarget.value.trim() })} /></label>
    <label>{t('qqName')}<Input required maxLength={64} value={draft.label} onChange={e => setDraft({ ...draft, label: e.currentTarget.value })} /></label></div>
    {draft.kind === 'group' && <SettingsChoice label={t('qqTopicScope')} value={draft.scope} disabled={busy}
      items={scopes.map(id => ({ id, label: t(scopeLabel[id]) }))}
      onChange={id => setDraft({ ...draft, scope: id === 'all' ? 'all' : id === 'keywords' ? 'keywords' : 'addressed' })} />}
    {draft.kind === 'group' && draft.scope === 'keywords' && <label>{t('qqTopic')}<Input required maxLength={180} value={draft.topic} onChange={e => setDraft({ ...draft, topic: e.currentTarget.value })} /></label>}
    <SettingsChoice label={t('qqDecisionInterval')} value={draft.customInterval ? 'custom' : 'off'} disabled={busy}
      items={[{ id: 'off', label: t('qqNoInterval') }, { id: 'custom', label: t('qqCustomInterval') }]}
      onChange={id => setDraft({ ...draft, customInterval: id === 'custom', minutes: id === 'off' ? 0 : draft.minutes || 1 })} />
    {draft.customInterval && <label>{t('qqInterval')}<Input type="number" min={1} max={1440} step={1} required value={draft.minutes}
      onChange={e => setDraft({ ...draft, minutes: e.currentTarget.value === '' ? '' : e.currentTarget.valueAsNumber })} /></label>}
    {draft.revision > 0 && draft.active && !draft.ownerSession && <ExternalTarget api={api} draft={draft} update={setDraft} t={t} />}
    <fieldset disabled={busy} className={css.readingForm + ' ' + conversation.settingsGroup}><legend>{t('qqControls')}</legend>
      <div className={css.readingFields}>{(['maxTokens', 'maxCalls'] as const).map(field =>
        <label key={field}>{t(field === 'maxTokens' ? 'qqMaxTokens' : 'qqMaxCalls')}
          <Input type="number" min={1} step={1} value={draft.controls?.[field] ?? ''} placeholder={t('qqInherit')}
            onChange={e => {
              const controls = { ...draft.controls }
              if (e.currentTarget.value === '') delete controls[field]
              else controls[field] = e.currentTarget.valueAsNumber
              setDraft({ ...draft, controls })
            }} /></label>)}</div>
      <label>{t('qqEffort')}<Input value={draft.controls?.reasoningEffort ?? ''} placeholder={t('qqInherit')}
        onChange={e => {
          const controls = { ...draft.controls }
          const effort = e.currentTarget.value.trim()
          if (effort) controls.reasoningEffort = effort
          else delete controls.reasoningEffort
          setDraft({ ...draft, controls })
        }} /></label>
      <p>{t('qqControlsHint')}</p>
    </fieldset><div className={css.readingActions}><Button type="submit" disabled={busy || (draft.active && !draft.ownerSession && !draft.sessionTarget && !state.selectedModel)}>{t(draft.revision ? 'qqSave' : 'qqGrant')}</Button>
    <Button type="button" onClick={() => setDraft(undefined)}>{t('qqCancel')}</Button></div>
  </form> : null
  return <article className={css.card + ' ' + css.readingCard}>
    <div className={css.cardTitle}><h3>{t('qqTitle')}</h3>{state && <span>{t(state.occupied ? 'qqOccupied' : statusKey[state.status])}</span>}</div>
    <div className={css.readingActions}><Button disabled={busy} onClick={() => {
      if (open) { setSecret(''); setDraft(undefined); setState(undefined) }
      setError(undefined); setOpen(!open)
    }}>{t(open ? 'qqClose' : 'qqOpen')}</Button>
    {open && <Button disabled={busy} onClick={() => void run(() => api.read(), undefined, 'qqLoadError')}>{t('qqRefresh')}</Button>}</div>
    {open && state && <>
      {state.unverifiedLegacy !== undefined && <p role="status">{t('qqInboxLegacy')} · {state.unverifiedLegacy}</p>}
      {state.occupied ? <p role="status">{t('qqOccupiedHelp')}</p> : !state.active || state.status === 'failed' ? <form className={css.readingForm} noValidate onSubmit={event => {
        event.preventDefault()
        if (busy || refreshRequired) return
        if (!/^\d{1,32}$/u.test(app.trim())) { setError('qqAppInvalid'); return }
        setSecret('')
        void run(() => api.connect(state.partner, state.revision, app.trim(), true, secret), () => setDraft(undefined), 'qqConnectionUnknown')
      }}>
        <p>{t('qqSetup')}</p><div className={css.readingFields}>
        <label>{t('qqApp')}<Input required value={app} disabled={busy || refreshRequired} onChange={e => setApp(e.currentTarget.value)} /></label>
        <label>{t('qqSecret')}<Input type="password" autoComplete="new-password" disabled={busy || refreshRequired} value={secret} onChange={e => setSecret(e.currentTarget.value)} /></label></div>
        <div><Button type="submit" disabled={busy || refreshRequired}>{t('qqConnect')}</Button></div>
      </form> : null}
      {state.active && <>
        <p>{state.name} · {t('qqModel')} {state.selectedModel || t('qqNoModel')}</p>
      </>}
        {(['owner', 'private', 'group'] as const).map(category => {
          const rules = state.rules.filter(rule => (rule.ownerSession ? 'owner' : rule.kind) === category)
          return rules.length > 0 && <div key={category}>
          <h4>{t(category === 'owner' ? 'qqMyPrivate' : category === 'group' ? 'qqGroups' : 'qqOtherPrivates')}</h4>
          {rules.map(rule => <section key={rule.kind + ':' + rule.peer} aria-label={rule.label} className={css.qqConversation}>
          <div className={css.cardTitle}><h3>{rule.label}</h3><span className={css.status}>{t(rule.kind === 'private' ? 'qqPrivate' : 'qqGroup')}</span></div>
          <p>{t(rule.active ? 'qqActive' : 'qqPaused')} · {rule.minutes === 0 ? t('qqNoInterval') : rule.minutes + ' ' + t('qqMinutes')}
            {rule.kind === 'group' && ' · ' + t(scopeLabel[topicMode(rule)])}
            {rule.kind === 'group' && topicMode(rule) === 'keywords' && ' · ' + rule.topic}</p>
          {rule.receivedCount !== undefined && <p>{t('qqReceivedCount')} · {rule.receivedCount}</p>}
          {rule.inboxIssues?.map(issue => <div className={css.qqReceipt} key={issue.messageId} role="status">
            <strong>{t('qqReceiveIssue')}</strong><code>{issue.messageId}</code>
            <p>{t(inboxMessages[issue.reason])}</p>
          </div>)}
          {rule.last && outcomes[rule.last] && <p>{t('qqReplyState')} · {t(outcomes[rule.last]!)}</p>}
          {rule.receipt && <div className={css.qqReceipt}><Button aria-expanded={receipt === rule.kind + rule.peer}
            onClick={() => setReceipt(receipt === rule.kind + rule.peer ? undefined : rule.kind + rule.peer)}>{t('qqReceipt')}</Button>
            {receipt === rule.kind + rule.peer && <code>{rule.receipt}</code>}</div>}
          {rule.sessionTarget && <p className={conversation.binding} title={rule.sessionTitle || t('qqUntitled')}>{t('qqExternalTarget')} · {rule.sessionTitle || t('qqUntitled')}</p>}
          {rule.kind === 'group' && !rule.sessionTarget && <p>{t('qqGroupDedicated')}</p>}
          {rule.ownerSession && openSession && <Button onClick={() => openSession(rule.ownerSession!)}>{t('qqOpenTarget')}</Button>}
          {rule.kind === 'private' && rule.ownerSession && rule.active && state.status === 'ready' &&
            <QqOwnerImageShare key={[state.partner, state.appId, state.revision, rule.peer, rule.revision, rule.ownerSession].join(':')}
              api={api} t={t} disabled={busy} sessionId={SessionId(rule.ownerSession)}
              target={{ partner: state.partner, appId: state.appId, accountRevision: state.revision, kind: 'private', peer: rule.peer, revision: rule.revision }} />}
          {rule.kind === 'private' && <OwnerBinding key={[state.partner, state.appId, state.revision, rule.peer, rule.revision].join(':')}
            api={api} t={t} busy={busy} rule={rule} otherOwner={state.rules.some(row => row !== rule && !!row.ownerSession)}
            save={target => void run(() => api.bindOwner(state.partner, state.appId, state.revision, rule.peer, rule.revision, target))} />}
          {!rule.ownerSession && <Button ref={node => { if (node && node.dataset.restore === 'yes') returnTo.current = node }}
            data-restore={lastRead.current === rule.kind + ':' + rule.peer ? 'yes' : 'no'}
            onClick={() => { lastRead.current = rule.kind + ':' + rule.peer
              setReader({ partner: state.partner, appId: state.appId, accountRevision: state.revision, kind: rule.kind, peer: rule.peer, revision: rule.revision })
            }}>{t('qqBrowse')}</Button>}
          {state.active && (draft?.revision && draft.kind === rule.kind && draft.peer === rule.peer ? editor :
            <div className={css.readingActions}><Button disabled={busy} onClick={() => setDraft({ ...rule, scope: topicMode(rule), customInterval: rule.minutes > 0 })}>{t('qqEdit')}</Button>
            <Button disabled={busy || (!rule.active && !rule.ownerSession && !rule.sessionTarget && !state.selectedModel)} onClick={() => save(rule, !rule.active)}>{t(rule.active ? 'qqPause' : 'qqResume')}</Button></div>)}
        </section>)}</div>
        })}
      {state.active && <>
        {draft ? (!draft.revision && editor) : <div><Button disabled={busy} onClick={() => setDraft({
          kind: 'private', peer: '', topic: '', scope: 'addressed', label: '', minutes: 0, customInterval: false, revision: 0, active: true,
        })}>{t('qqAdd')}</Button></div>}
        <div><Button disabled={busy || refreshRequired} onClick={() => void run(() => api.connect(state.partner, state.revision, state.appId, false),
          () => setDraft(undefined), 'qqConnectionUnknown')}>{t('qqDisconnect')}</Button></div>
      </>}
    </>}
    {open && error && <p role="alert">{t(error)}</p>}
  </article>
}
