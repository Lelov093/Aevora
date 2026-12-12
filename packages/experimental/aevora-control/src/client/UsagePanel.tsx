/** Compare attempt counts, units and timing without adding incompatible measurements. */
import { useEffect, useState } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { UsageAttempt, UsageGroup, UsageKind, UsageReport } from '../usage-types.ts'
import { Button, Choice } from './AevoraControls.tsx'
import type { UsageApi } from './usage-api.ts'
import type { AevoraControlKey } from './locales.ts'
import css from './UsagePanel.module.css'

type Label = (key: AevoraControlKey, values?: Record<string, string>) => string
const kinds = { model: 'usageModel', vision: 'usageVision', search: 'usageSearch', asr: 'usageAsr', tts: 'usageTts' } as const
const states = { completed: 'usageCompleted', failed: 'usageFailed', cancelled: 'usageCancelled', unknown: 'usagePending' } as const
const units = { tokens: 'usageTokenUnit', credits: 'usageCreditUnit', audioSeconds: 'usageSecondUnit', characters: 'usageCharUnit' } as const
const services = Object.keys(kinds) as UsageKind[]
const format = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 8 })
const amount = (t: Label, key: AevoraControlKey, n: number | null) => n === null ? t('usageUnknown') : t(key, { n: format(n) })

function total(rows: UsageAttempt[], field: 'tokens' | 'credits' | 'audioSeconds' | 'characters' | 'count' | 'input' | 'output') {
  let value: number | null = null, unknown = 0
  for (const row of rows) {
    const n = row[field]
    if (n === null) unknown++
    else value = (value ?? 0) + n
  }
  return { value, unknown }
}
function prices(rows: UsageAttempt[], t: Label) {
  const sums = new Map<string, number>()
  for (const row of rows) {
    if (!row.fee) continue
    const { amount, currency } = row.fee
    sums.set(currency, (sums.get(currency) ?? 0) + amount)
  }
  return [...sums].map(([currency, n]) => format(n) + ' ' + currency).join(' · ') || t('usageUnknown')
}
const measures = { model: 'tokens', vision: 'tokens', search: 'credits', asr: 'audioSeconds', tts: 'characters' } as const
const quantityKeys = { tokens: 'usageTokens', credits: 'usageCredits', audioSeconds: 'usageSeconds', characters: 'usageChars' } as const
function quantity(row: UsageAttempt, t: Label) {
  const unit = measures[row.kind]
  return amount(t, quantityKeys[unit], row[unit])
}
function priceUnit(unit: string, t: Label) {
  return unit === 'credits' || unit === 'characters' || unit === 'audioSeconds' || unit === 'tokens' ? t(units[unit]) : unit
}
function Subtotal({ label, value, unknown, t }: { label: string; value: string; unknown: number; t: Label }) {
  return <div><small>{label}</small><strong>{value}</strong>
    {unknown > 0 && value !== t('usageUnknown') && <small>{t('usagePartial', { count: format(unknown) })}</small>}
  </div>
}
function Overview({ report, t }: { report: UsageReport; t: Label }) {
  const rows = report.groups.flatMap(g => g.attempts)
  const model = rows.filter(isModel)
  const attempts = total(rows, 'count')
  const tokens = total(model, 'tokens')
  const failed = rows.filter(r => r.status === 'failed').length
  return <section className={css.group} data-usage-summary="">
    <div className={css.line}>
      <h4>{t(report.groups.length > 1 ? 'usageScope' : 'usageScopeOne')}</h4>
      {failed > 0 && <span className={css.failure}>{t('usageFailed')} · {t('usageRows', { count: format(failed) })}</span>}
    </div>
    {report.groups.some(g => g.incomplete) && <p className={css.hint}>{t('usageIncomplete')}</p>}
    {rows.length ? <>
      <div className={css.stats}>
        <Subtotal t={t} label={t('usageAttempts')} value={attempts.value === null ? t('usageUnknown') : format(attempts.value)} unknown={attempts.unknown} />
        {model.length > 0 && <Subtotal t={t} label={t('usageTotal')} value={amount(t, 'usageTokens', tokens.value)} unknown={tokens.unknown} />}
        <Subtotal t={t} label={t('usageCost')} value={prices(rows, t)} unknown={rows.filter(r => !r.fee).length} />
      </div>
      <div className={css.breakdown}>
        {services.map(kind => {
          const part = rows.filter(r => r.kind === kind)
          if (!part.length) return null
          const calls = total(part, 'count')
          const unit = measures[kind]
          const units = total(part, unit)
          const metric = amount(t, quantityKeys[unit], units.value)
          return <div key={kind} data-usage-service={kind}>
            <strong>{t(kinds[kind])}</strong>
            <span>{calls.value === null ? t('usageUnknown') : t('usageCount', { count: format(calls.value) })}</span>
            <span>{metric}{units.value !== null && units.unknown > 0 && <small> · {t('usagePartial', { count: format(units.unknown) })}</small>}</span>
          </div>
        })}
      </div>
      <p className={css.hint}>{t('usageNote')}{attempts.unknown > 0 && ' ' + t('usageBatch')}</p>
    </> : <p className={css.hint}>{t('usageMissing')}</p>}
  </section>
}

function Receipt({ row, t }: { row: UsageAttempt; t: Label }) {
  const [open, toggle] = useState(false)
  const fee = row.fee
  const reason = row.reason === 'RATE_LIMIT' ? t('usageRateLimit') + ' · ' + row.reason : row.reason ?? t('usageUnknown')
  const route = (row.kind === 'model' || row.kind === 'vision')
    ? [row.provider ?? t('usageUnknown'), row.model ?? t('usageUnknown')].join(' / ') : row.provider ?? t('usageUnknown')
  const purpose = row.purpose === 'main' ? t('usageMain') : row.purpose === 'voice' ? t('usageSpeech')
    : row.purpose === 'playback' ? t('usagePlay') : row.purpose === 'reading' ? t('usageReading')
    : row.purpose === 'mission' ? t('missionTitle') : row.kind === 'model' ? t('usageAux') + ' · ' + row.purpose : row.purpose
  const position = [
    row.turn === null ? null : t('usageTurn', { turn: String(row.turn) }),
    row.step === null ? null : t('usageStep', { step: String(row.step) }),
    row.kind === 'tts' && row.count !== null ? t('usageCount', { count: String(row.count) })
      : t('usageTry', { attempt: String(row.attempt) }),
  ].filter(Boolean).join(' · ')
  return <article className={css.entry} data-usage-kind={row.kind} data-usage-outcome={row.status}>
    <div className={css.line}><strong>{t(kinds[row.kind])} · {route}</strong>
      <span className={row.status === 'failed' ? css.failure : css.hint}>{t(states[row.status])}</span>
    </div>
    <div className={css.line}><small>{position}</small><span>{quantity(row, t)}</span></div>
    <div className={css.line}><small>{t('usageFirst')} {amount(t, 'usageMs', row.firstMs)} · {t('usageDuration')} {amount(t, 'usageMs', row.durationMs)}</small>
      <Button aria-expanded={open} onClick={() => toggle(!open)}>{t(open ? 'usageClose' : 'usageDetails')}</Button>
    </div>
    {open && <dl>
      <dt>{t('usageSeq')}</dt><dd>#{row.seq}{row.resultSeq !== null && row.resultSeq !== row.seq && ' → #' + row.resultSeq} · {new Date(row.at).toLocaleString()}</dd>
      <dt>{t('usageOperation')}</dt><dd>{purpose} · {row.operation}</dd>
      {row.kind !== 'search' && <>
        <dt>{t('usageInput')}</dt><dd>{amount(t, 'usageTokens', row.input)}{row.images !== null && ' · ' + amount(t, 'usageImages', row.images)}</dd>
        <dt>{t('usageOutput')}</dt><dd>{amount(t, 'usageTokens', row.output)}</dd>
      </>}
      {(row.status === 'failed' || row.status === 'cancelled') && <><dt>{t('usageReason')}</dt><dd>{reason}</dd></>}
      <dt>{t('usageAttemptCost')}</dt><dd>{fee ? <>
        {format(fee.amount)} {fee.currency}
        <small>{t('usageFeeSource', { source: fee.source, date: new Date(fee.since).toLocaleDateString(),
          unit: priceUnit(fee.unit, t), rate: format(fee.rate), currency: fee.currency })}</small>
      </> : t('usageUnknown') + ' · ' + t('usageNoPrice')}</dd>
    </dl>}
  </article>
}

const isModel = (r: UsageAttempt) => r.kind === 'model' || r.kind === 'vision'
const turnId = (r: UsageAttempt) => r.turn === null ? 'unlinked' : String(r.turn)
const category = (r: UsageAttempt) => r.kind === 'model' && r.purpose !== 'main' ? 'aux' : r.kind

function tokenSubtotal(rows: UsageAttempt[], t: Label, field: 'tokens' | 'input' | 'output' = 'tokens') {
  const { value, unknown } = total(rows, field)
  const partial = value !== null && unknown ? ' · ' + t('usagePartial', { count: format(unknown) }) : ''
  return amount(t, 'usageTokens', value) + partial
}

function ModelTotals({ rows, t, filtered }: { rows: UsageAttempt[]; t: Label; filtered: boolean }) {
  const models = rows.filter(isModel)
  const main = models.filter(r => r.purpose === 'main')
  const aux = models.filter(r => r.purpose !== 'main')
  if (!models.length || !filtered && !aux.length) return null
  return <div className={css.totals} data-usage-models="">
    {filtered && <strong>{t('usageSelected')} · {tokenSubtotal(models, t)}</strong>}
    {filtered && <small>{t('usageInput')} {tokenSubtotal(models, t, 'input')} · {t('usageOutput')} {tokenSubtotal(models, t, 'output')}</small>}
    {aux.length > 0 && !filtered && <>
      {main.length > 0 && <small>{t('usageMain')} · {t('usageCount', { count: format(main.length) })} · {tokenSubtotal(main, t)}</small>}
      <small>{t('usageAux')} · {t('usageCount', { count: format(aux.length) })} · {tokenSubtotal(aux, t)}</small>
    </>}
  </div>
}

function Group({ group, t }: { group: UsageGroup; t: Label }) {
  const [expanded, expand] = useState(group.parent === null)
  const [turn, setTurn] = useState('')
  const [service, setService] = useState('')
  const [size, setSize] = useState(6)
  const turns = [...new Set(group.attempts.map(turnId))].reverse()
  const byTurn = group.attempts.filter(r => !turn || turnId(r) === turn)
  const records = byTurn.filter(r => !service || service === category(r)).toReversed()
  const next = Math.min(6, records.length - size)
  const choices = [...new Set(byTurn.map(category))]
  return <section className={css.group} data-usage-group={group.parent ? 'child' : 'root'}>
    <div className={css.line}>
      <h4>{group.parent ? t('usageChild') + (group.label ? ' · ' + group.label : '') : t('usageDetail')}</h4>
      <Button aria-expanded={expanded} onClick={() => expand(!expanded)}>
        {t(expanded ? 'usageClose' : 'usageDetails')} · {t('usageRows', { count: format(group.attempts.length) })}
      </Button>
    </div>
    {expanded && <>
      <small>{t('usageTrace', { id: group.id })}</small>
      {group.status !== 'available' ? <p>{t(group.status === 'external' ? 'usageExternal' : 'usageUnavailable')}</p> : <>
        {group.nativeTokens !== null && group.nativeTokens > 0 && <small>{t('usageNative', { n: format(group.nativeTokens) })}</small>}
        {group.unverifiedSearches > 0 && <small>{t('usageLegacy', { n: format(group.unverifiedSearches) })}</small>}
        {group.localSteps > 0 && <small>{t('usageLocal', { n: format(group.localSteps) })}</small>}
        {(turns.length > 1 || choices.length > 1) && <div className={css.filters}>
          {turns.length > 1 && <Choice label={t('usageRound')} value={turn}
            onChange={id => { setTurn(id); setService(''); setSize(6) }}
            items={[{ id: '', label: t('usageAllTurns') }, ...turns.map(id => ({ id,
              label: id === 'unlinked' ? t('usageUnlinked') : t('usageTurn', { turn: id }) }))]} />}
          {choices.length > 1 && <Choice label={t('usageService')} value={service}
            onChange={id => { setService(id); setSize(6) }}
            items={[{ id: '', label: t('usageAll') }, ...choices.map(kind => ({ id: kind,
              label: t(kind === 'aux' ? 'usageAux' : kind === 'model' ? 'usageMain' : kinds[kind]) }))]} />}
        </div>}
        <ModelTotals rows={records} t={t} filtered={!!turn || !!service} />
        {records.slice(0, size).map(row => <Receipt key={row.seq} row={row} t={t} />)}
        {next > 0 && <Button onClick={() => setSize(size + next)}>{t('usageShowMore', { count: String(next) })}</Button>}
      </>}
    </>}
  </section>
}

/**
 * @param props - Owner-scoped receipt reader and translated labels.
 * @returns Session totals with independently expandable child attempts.
 */
export function UsagePanel({ api, t }: { api: UsageApi; t: Label }) {
  const [selection, setSelection] = useState<{ id: SessionId | null }>({ id: null })
  const [state, setState] = useState<{ selection: typeof selection; api: UsageApi; data: UsageReport | null }>()
  const current = state?.selection === selection && state.api === api ? state.data : undefined
  useEffect(() => {
    const controller = new AbortController()
    const finish = (data: UsageReport | null) => {
      if (!controller.signal.aborted) setState({ selection, api, data })
    }
    void api.read(selection.id, controller.signal).then(finish, () => finish(null))
    return () => controller.abort()
  }, [selection, api])
  const id = current?.groups[0]?.id
  return <article className={css.panel} data-usage="" aria-busy={current === undefined}>
    <div className={css.line}>
      <h3>{t('usageTitle')}</h3>
      <Button disabled={current === undefined} onClick={() => setSelection({ id: id ?? null })}>
        {t(current === null ? 'usageRetry' : 'usageRefresh')}
      </Button>
    </div>
    {current === undefined ? <p role="status">{t('usageLoading')}</p> : !current ? <p role="alert">{t('usageError')}</p>
      : !id ? <p>{t('usageNoChat')}</p> : <>
        <Choice label={t('usageChat')} value={id}
          items={current.chats.map(chat => ({ id: chat, label: chat === current.companion ? t('usageCompanion')
            : (api.title(chat)?.trim() || t('usageUntitled')) + ' · ' + chat.slice(-6) }))}
          onChange={key => { const next = current.chats.find(chat => chat === key); if (next) setSelection({ id: next }) }} />
        <Overview report={current} t={t} />
        <p className={css.hint}>{t('usageNoTiming')}</p>
        {current.groups.map(group => <Group key={group.id} group={group} t={t} />)}
      </>}
  </article>
}
