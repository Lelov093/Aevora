/**
 * The model list of one pi-ai provider profile, plus the action that asks the
 * provider what it serves.
 *
 * The list is the profile's `models` array as the card holds it: an empty list
 * means "serve this route's built-in catalog", and any entry replaces that
 * catalog, so a row is only ever added deliberately. Fetching asks the endpoint
 * **the form currently shows** — including a key typed but not yet saved — so
 * adding a provider is one pass instead of save-then-return; the reply is
 * candidates the user picks from, never configuration written behind them. The
 * picker opens with the configured models checked, so confirming it adds the
 * newly checked candidates and removes the unchecked configured ones in the
 * draft; configured rows the reply does not list are kept, and a confirmation
 * that would empty the list is refused.
 *
 * A provider that cannot be interrogated (an unreachable endpoint, a protocol
 * with no readable listing) is not a dead end: the failure is shown next to the
 * rows the user can still fill in by hand.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { LlmDiscoveredModel, LlmModelDiscoveryRequest } from '@deepseek-ai/dsh-api-remotes/client'
import { AnimatedRows, Button, IconCheckOutlineRegular, IconPlusOutlineRegular, Modal, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import { formatCapacity, parseCapacity } from './DeepSeekModelsEditor.tsx'
import type { ModelDiscoveryOutcome, ModelsOperations } from './operations.ts'
import type { DeepSeekModelDraft } from './DeepSeekModelsEditor.tsx'
import type { en } from './locales.ts'
import { ModelRow } from './ModelRow.tsx'
import { ModelModalityFieldset } from './ModelModalityFields.tsx'
import { confirmModelModality, initialModalities, modalityDirections, modalityLabel, modelModalities, setModelModality } from './model-modalities.ts'
import type { ModalityDirection } from './model-modalities.ts'
import { useModelRows } from './useModelRows.ts'
import type { CapacityField } from './useModelRows.ts'
import styles from './ModelsSection.module.css'

/**
 * One configured model row. Fields this card does not edit must survive an
 * edit rather than being dropped by a rebuild.
 */
export type ModelDraft = DeepSeekModelDraft

/** A row's text field, or the empty string when unset or not a string. */
function textOf(model: ModelDraft, key: string): string {
  const value = model[key]
  return typeof value === 'string' ? value : ''
}

/** A row's numeric field, or `undefined` when unset or not a number. */
function numberOf(model: ModelDraft, key: string): number | undefined {
  const value = model[key]
  return typeof value === 'number' ? value : undefined
}

/** What an interrogation needs, taken from the live form. */
export interface ProbeTarget {
  /** Settings namespace whose adapter family answers. */
  settingsNs: string
  /**
   * Route being edited, when the card edits one. An adapter that already
   * describes it answers from its own registry, so such a card can ask without
   * an endpoint at all.
   */
  provider?: string
  /** Endpoint as the form currently shows it. */
  baseURL?: string
  /** Wire protocol the form names, when it names one. */
  api?: string
  /** Key typed into the form and not yet stored, when there is one. */
  apiKey?: string
}

/** Props of {@link ModelListEditor}. */
export interface ModelListEditorProps {
  /** The rows as currently drafted. */
  models: readonly ModelDraft[]
  /** Installed provider whose catalog supplies defaults without endpoint I/O. */
  catalogProvider?: string | undefined
  /**
   * Reasoning levels a hand-declared route's rows may declare in
   * `reasoningEfforts`, in escalation order; absent or empty shows no
   * reasoning control, leaving a catalog model's levels to the catalog.
   */
  reasoningLevels?: readonly string[] | undefined
  /** Route input types for models absent from the installed catalog. */
  defaultInput?: readonly string[] | undefined
  /** Whether the user layer currently owns the whole array; absent on a create. */
  overridden?: boolean
  /** Replace the drafted rows. */
  onChange: (models: ModelDraft[]) => void
  /** Record successful automatic discovery on the owning form's latest draft. */
  onDetected?: (models: readonly LlmDiscoveredModel[]) => void
  /** Remove the user-owned array and return to inheritance; absent on a create. */
  onReset?: () => void
  /** Endpoint facts for the fetch action. */
  probe: ProbeTarget
  /**
   * Copy key naming why the fetch action is unavailable, or `undefined` when
   * it is. The card owns this because the key it would send is judged there:
   * asking with a key the form has already refused spends a round trip to be
   * told what the field already says.
   */
  probeBlocked?: keyof typeof en | undefined
  /** The Host operations whose interrogation answers the fetch action. */
  operations: ModelsOperations
  /** Section copy. */
  t: (key: keyof typeof en) => string
  /** Disable every control (read-only deployment or a pending write). */
  disabled: boolean
  /**
   * Called once per change with whether an endpoint interrogation is in
   * flight. The owning card folds it into its own busy state so the surface
   * around the card — a mode switch, say — can refuse to move while the
   * answer, and the picker it opens, is still bound for this list.
   */
  onBusyChange: (busy: boolean) => void
}

/**
 * What an empty capacity field is worth, shown as its placeholder so a row left
 * blank does not read as a model with no capacity at all.
 *
 * These hints match llm-pi-ai's built-in `defaultContextWindow` and
 * `defaultMaxTokens` in decimal K/M notation. Provider overrides are not
 * available to this component and are not reflected in the hints.
 */
const CAPACITY_HINT: Readonly<Record<CapacityField, string>> = {
  contextWindow: '1M',
  maxTokens: '128K',
}

/**
 * Spell a stored count for a field that may be unset. The spelling itself is
 * {@link formatCapacity}, shared with the DeepSeek catalog editor so both
 * surfaces read and write one K/M vocabulary.
 * @param value - stored capacity, or `undefined` for an unset field.
 * @returns the field text, empty when unset.
 */
function capacitySpelling(value: number | undefined): string {
  return value === undefined ? '' : formatCapacity(value)
}

/** Adopt a candidate with its disclosed capabilities and text-only initial preferences. */
function adopt(candidate: LlmDiscoveredModel): ModelDraft {
  return {
    id: candidate.id,
    ...candidate.name === undefined ? {} : { name: candidate.name },
    ...candidate.contextWindow === undefined ? {} : { contextWindow: candidate.contextWindow },
    ...candidate.maxTokens === undefined ? {} : { maxTokens: candidate.maxTokens },
    ...initialModalities(candidate),
  }
}

function listableAddress(address: string | undefined): boolean {
  if (!address) return false
  try {
    const url = new URL(address)
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.username === '' && url.password === ''
  } catch (error) {
    if (error instanceof TypeError) return false
    throw error
  }
}

/**
 * Render the model list with its fetch action.
 * @param props - the drafted rows, probe target, wire face, and copy.
 * @returns the model-list editor.
 */
export function ModelListEditor(props: ModelListEditorProps): ReactNode {
  const { models, onChange, probe, operations, t, disabled, onBusyChange } = props
  const { catalogProvider } = props
  const { provider, baseURL, api, apiKey, settingsNs } = probe
  const request = useMemo<LlmModelDiscoveryRequest>(() => ({
    ...provider === undefined ? {} : { provider },
    ...baseURL ? { baseURL, preferEndpoint: true } : {},
    ...api === undefined ? {} : { api },
    ...apiKey === undefined ? {} : { apiKey },
  }), [provider, baseURL, api, apiKey, settingsNs])
  const [discovery, setDiscovery] = useState<{ request: LlmModelDiscoveryRequest; answer?: ModelDiscoveryOutcome } | undefined>(undefined)
  const pendingRead = useRef<{ request: LlmModelDiscoveryRequest; result: Promise<ModelDiscoveryOutcome>; persist: boolean } | undefined>(undefined)
  useEffect(() => () => { if (pendingRead.current?.request === request) pendingRead.current = undefined }, [request])
  const currentDiscovery = discovery?.request === request ? discovery : undefined
  const [picker, setPicker] = useState<{ request: LlmModelDiscoveryRequest; models: readonly LlmDiscoveredModel[] } | undefined>(undefined)
  const candidates = picker?.request === request ? picker.models : undefined
  const [busy, setBusy] = useState(false)
  useEffect(() => { onBusyChange(busy) }, [busy, onBusyChange])
  const [failure, setFailure] = useState<string | undefined>(undefined)
  const [inheritedCatalog, setInheritedCatalog] = useState<{
    provider: string
    models: readonly LlmDiscoveredModel[]
  } | undefined>(undefined)
  useEffect(() => {
    if (catalogProvider === undefined) return
    let current = true
    void operations.discoverModels(probe.settingsNs, { provider: catalogProvider }).then((answer) => {
      if (!current) return
      setInheritedCatalog({ provider: catalogProvider, models: answer.kind === 'found' ? answer.models : [] })
      setFailure(answer.kind === 'refused' ? answer.message : undefined)
    })
    return () => { current = false }
  }, [catalogProvider, operations, probe.settingsNs])
  const catalog = inheritedCatalog?.provider === catalogProvider ? inheritedCatalog?.models : undefined
  const inherited = useMemo(() => new Map(catalog?.map(model => [model.id, model])), [catalog])
  const discovered = useMemo(() => new Map(currentDiscovery?.answer?.kind === 'found'
    ? currentDiscovery.answer.models.map(model => [model.id, model]) : []), [currentDiscovery])
  // Candidates whose checkbox the user flipped from its default. The default
  // is read from the list at render, so a row drafted while the fetch was in
  // flight opens checked rather than being removed by a stale selection.
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set())
  const [candidateQuery, setCandidateQuery] = useState('')
  const rowState = useModelRows(models, onChange, disabled)
  const [batchSelection, setBatchSelection] = useState<ReadonlySet<number> | undefined>(undefined)
  const activeBatchRows = rowState.rows.filter(row => batchSelection?.has(row.key) && textOf(row.model, 'id').length > 0)
  const mediaFor = (row: ModelDraft) => {
    const id = textOf(row, 'id')
    const original = inherited.get(id) ?? (catalogProvider !== undefined && !request.preferEndpoint ? discovered.get(id) : undefined)
    return modelModalities(row, discovered.get(id) ?? original, original?.inputModalities ?? props.defaultInput)
  }

  const updateRow = (index: number, next: ModelDraft): void => {
    onChange(models.map((row, at) => at === index ? next : row))
  }

  const toggleBatch = (kind: ModalityDirection, name: string, enabled: boolean): void => {
    onChange(rowState.rows.map(({ key, model }) => batchSelection?.has(key)
      ? setModelModality(model, mediaFor(model), kind, name, enabled) : model))
  }

  const editCapacity = (index: number, field: CapacityField, text: string): void => {
    rowState.edit(index, field, text)
    patch(index, { [field]: parseCapacity(text) })
  }

  const capacityText = (model: ModelDraft, index: number, field: CapacityField): string =>
    rowState.rows[index]?.editing.get(field) ?? capacitySpelling(numberOf(model, field))

  const patch = (index: number, next: Record<string, string | number | undefined>): void => {
    onChange(models.map((model, at) => {
      if (at !== index) return model
      // Rebuilt rather than spread over: an emptied optional field has to leave
      // the profile, not be stored as a value its schema would reject.
      // Spread first so a field this card does not edit survives; an emptied
      // optional field is then dropped rather than stored as a value its
      // schema would reject.
      const cleared = new Set(
        Object.entries(next).filter(([, value]) => value === undefined || value === '').map(([key]) => key),
      )
      const edited = { ...model, ...next }
      if (typeof next.id === 'string' && next.id !== model.id) {
        Reflect.deleteProperty(edited, 'input')
        Reflect.deleteProperty(edited, 'supportedModalities')
        Object.assign(edited, initialModalities(discovered.get(next.id) ?? inherited.get(next.id)))
      }
      return Object.fromEntries(
        Object.entries(edited).filter(([key]) => !cleared.has(key)),
      )
    }))
  }

  const discover = (persist = false): Promise<ModelDiscoveryOutcome> => {
    if (pendingRead.current?.request === request) {
      if (persist) pendingRead.current.persist = true
      return pendingRead.current.result
    }
    setDiscovery({ request })
    const result = operations.discoverModels(settingsNs, request).catch((): ModelDiscoveryOutcome => ({
      kind: 'refused', message: t('modelMediaDetectionFailed'),
    }))
    const pending = { request, result, persist }
    pendingRead.current = pending
    return result.then((answer) => {
      if (pendingRead.current === pending) {
        pendingRead.current = undefined
        setDiscovery({ request, answer })
        if (pending.persist && answer.kind === 'found') props.onDetected?.(answer.models)
      }
      return answer
    })
  }

  const detect = (id: string): void => {
    if (disabled || props.probeBlocked !== undefined || id.trim().length === 0 || currentDiscovery !== undefined || !listableAddress(baseURL)) return
    void discover(true)
  }

  const fetchModels = async (): Promise<void> => {
    setBusy(true)
    setFailure(undefined)
    try {
      const answer = await discover()
      if (answer.kind === 'refused') {
        setFailure(answer.message)
        return
      }
      const found = answer.models
      if (found.length === 0) {
        setFailure(t('fetchEmpty'))
        return
      }
      setCandidateQuery('')
      setFlipped(new Set())
      // A listing may repeat an id; the picker and the list hold each model once.
      setPicker({ request, models: [...new Map(found.map(model => [model.id, model])).values()] })
    } finally {
      setBusy(false)
    }
  }

  const closePicker = (): void => {
    setPicker(undefined)
    setFlipped(new Set())
    setCandidateQuery('')
  }

  // The picker opens on the current list so a few models can be added or
  // removed in one place. A list with no identified model serves the whole
  // catalog or nothing yet, so every candidate starts checked.
  const configuredIds = new Set(models.map(model => textOf(model, 'id')).filter(id => id.length > 0))
  const pickedByDefault = (id: string): boolean => configuredIds.size === 0 || configuredIds.has(id)
  const isPicked = (id: string): boolean => pickedByDefault(id) !== flipped.has(id)

  const activeCandidates = candidates ?? []
  const listed = new Set(activeCandidates.map(candidate => candidate.id))
  // An unchecked candidate leaves the list. A row the listing does not name,
  // including a half-typed row without an id, is outside the picker and stays.
  const removedRows = new Set<number>()
  models.forEach((model, at) => {
    const id = textOf(model, 'id')
    if (listed.has(id) && !isPicked(id)) removedRows.add(at)
  })
  // A kept row the user already tuned wins over the provider's own numbers.
  const keptRows = models.filter((_model, at) => !removedRows.has(at))
  const keptIds = new Set(keptRows.map(model => textOf(model, 'id')))
  const addedRows = activeCandidates
    .filter(candidate => isPicked(candidate.id) && !keptIds.has(candidate.id))
    .map(adopt)
  // An empty list serves the whole catalog, so emptying a non-empty list
  // would restore every model instead of removing the unchecked ones.
  const emptiesList = models.length > 0 && keptRows.length === 0 && addedRows.length === 0

  const adoptPicked = (): void => {
    onChange([...keptRows, ...addedRows])
    rowState.forget(removedRows)
    closePicker()
  }

  const toggle = (id: string): void => {
    setFlipped((current) => {
      const next = new Set(current)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }

  const normalizedCandidateQuery = candidateQuery.trim().toLowerCase()
  const visibleCandidates = normalizedCandidateQuery.length === 0
    ? activeCandidates
    : activeCandidates.filter(candidate => candidate.id.toLowerCase().includes(normalizedCandidateQuery)
      || candidate.name?.toLowerCase().includes(normalizedCandidateQuery) === true)
  const allVisibleCandidatesPicked = visibleCandidates.length > 0
    && visibleCandidates.every(candidate => isPicked(candidate.id))

  const toggleVisibleCandidates = (): void => {
    // Only visible candidates change: a hidden checked one may be a configured
    // model, and clearing it would remove that model unseen.
    const target = !allVisibleCandidatesPicked
    setFlipped((current) => {
      const next = new Set(current)
      for (const candidate of visibleCandidates) {
        if (pickedByDefault(candidate.id) === target) next.delete(candidate.id)
        else next.add(candidate.id)
      }
      return next
    })
  }

  // A route the adapter already describes answers without an endpoint; only a
  // draft with neither has nothing to ask about.
  const askable = probe.provider !== undefined || (probe.baseURL !== undefined && probe.baseURL.length > 0)
  const identifiedRows = rowState.rows.filter(row => textOf(row.model, 'id').length > 0)
  const allBatchSelected = identifiedRows.length > 0 && activeBatchRows.length === identifiedRows.length
  return (
    <section className={styles['modelCatalog']} aria-label={t('models')}>
      <div className={styles['modelListHead']}>
        <div className={styles['modelCatalogHeading']}>
          <span className={styles['modelCatalogTitle']}>{t('models')}</span>
          {props.overridden === undefined
            ? null
            : (
              <span className={styles['modelCatalogMeta']}>
                {props.overridden ? t('modelsCustomized') : t('modelsInherited')}
              </span>
            )}
        </div>
        {props.overridden === true && props.onReset !== undefined
          ? (
            <button
              type="button"
              className={styles['linkButton']}
              disabled={disabled}
              onClick={() => { setBatchSelection(undefined); rowState.reset(); props.onReset?.() }}
            >
              {t('resetModels')}
            </button>
          )
          : null}
        <button
          type="button"
          className={styles['linkButton']}
          disabled={disabled || busy || !askable || props.probeBlocked !== undefined}
          title={props.probeBlocked !== undefined
            ? t(props.probeBlocked)
            : askable ? undefined : t('fetchNeedsBaseUrl')}
          onClick={() => { void fetchModels() }}
        >
          {busy ? t('fetching') : t('fetchModels')}
        </button>
        {identifiedRows.length > 1 && (
          <button type="button" className={styles['linkButton']} aria-expanded={batchSelection !== undefined}
            disabled={disabled} onClick={() => { setBatchSelection(batchSelection === undefined ? new Set() : undefined) }}>
            {t('modelBatchCapabilities')}
          </button>
        )}
      </div>
      {models.length === 0 ? <p className={styles['modelEmpty']}>{t('modelsEmpty')}</p> : null}
      {batchSelection !== undefined && identifiedRows.length > 0 && (
        <div className={styles['modelBatch']}>
          <span className={styles['modelBatchRow']}>
            <span>{t('modelBatchSelectAll')}</span>
            <Switch label={t('modelBatchSelectAll')} checked={allBatchSelected} disabled={disabled}
              onChange={next => { setBatchSelection(new Set(next ? identifiedRows.map(row => row.key) : [])) }} />
          </span>
          {modalityDirections.map(kind => {
            const media = activeBatchRows.map(({ model }) => mediaFor(model))
            const names = [...new Set(media.flatMap(row => row.supported[kind]))].filter(name => name !== 'text')
            if (names.length === 0) return null
            return (
              <ModelModalityFieldset key={kind} direction={kind} t={t} disabled={disabled} choices={names.map(name => {
                const targets = media.filter(row => row.supported[kind].includes(name))
                const enabled = targets.filter(row => row.enabled[kind].includes(name)).length
                return { name, checked: enabled === targets.length, mixed: enabled > 0 && enabled < targets.length }
              })} onToggle={(name, next) => { toggleBatch(kind, name, next) }} />
            )
          })}
        </div>
      )}
      <AnimatedRows className={styles['modelList'] as string} rowKeys={rowState.rows.map(row => String(row.key))} ready resetKey="">
        {rowState.rows.map(({ model, key, expanded, order }, index) => {
          const id = textOf(model, 'id')
          const media = mediaFor(model)
          return (
          <ModelRow
            key={key}
            rowKey={key}
            order={order}
            model={model}
            position={index + 1}
            inputField="input"
            modalities={{ media,
              pending: (currentDiscovery !== undefined && currentDiscovery.answer === undefined)
                || (catalogProvider !== undefined && catalog === undefined),
              onToggle: (kind, name, next) => { updateRow(index, setModelModality(model, media, kind, name, next)) },
              onConfirm: (kind, name, next) => { updateRow(index, confirmModelModality(model, media, kind, name, next)) },
            }}
            {...batchSelection === undefined || id.length === 0 ? {} : {
              selectedForBatch: batchSelection.has(key),
              onSelectForBatch: (selected: boolean) => {
                const next = new Set(batchSelection)
                if (selected) next.add(key)
                else next.delete(key)
                setBatchSelection(next)
              },
            }}
            reasoningLevels={props.reasoningLevels}
            expanded={expanded}
            disabled={disabled}
            t={t}
            contextWindow={{
              value: capacityText(model, index, 'contextWindow'),
              placeholder: CAPACITY_HINT.contextWindow,
              onChange: (text) => { editCapacity(index, 'contextWindow', text) },
            }}
            maxTokens={{
              value: capacityText(model, index, 'maxTokens'),
              placeholder: CAPACITY_HINT.maxTokens,
              onChange: (text) => { editCapacity(index, 'maxTokens', text) },
            }}
            onFieldChange={(field, value) => { patch(index, { [field]: value }) }}
            onIdBlur={detect}
            onChange={next => { updateRow(index, next) }}
            onToggle={() => { rowState.toggle(index); if (!expanded) detect(id) }}
            onRemove={() => {
              onChange(models.filter((_model, at) => at !== index))
              rowState.forget(new Set([index]))
            }}
          />
          )
        })}
      </AnimatedRows>
      <button
        type="button"
        className={styles['addModelButton']}
        disabled={disabled}
        onClick={() => { onChange([...models, { id: '', ...initialModalities() }]) }}
      >
        <IconPlusOutlineRegular size={14} />
        {t('addModel')}
      </button>
      {failure !== undefined ? <p className={styles['error']}>{failure}</p> : null}
      <Modal
        open={candidates !== undefined}
        onClose={closePicker}
        title={t('fetchTitle')}
        closeLabel={t('close')}
        description={t('fetchDescription')}
        className={styles['fetchDialog'] as string}
        footer={(
          <>
            <Button variant="outline" onClick={closePicker}>{t('cancel')}</Button>
            <Button
              variant="outline"
              disabled={emptiesList}
              title={emptiesList ? t('fetchKeepOne') : undefined}
              onClick={adoptPicked}
            >
              {t('fetchAdopt')}
            </Button>
          </>
        )}
      >
        <div className={styles['candidateToolbar']}>
          <input
            className={`${styles['input']} ${styles['candidateSearch']}`}
            type="search"
            value={candidateQuery}
            placeholder={t('fetchSearch')}
            aria-label={t('fetchSearch')}
            onChange={(event) => { setCandidateQuery(event.target.value) }}
          />
          <Button
            variant="ghost"
            size="sm"
            disabled={visibleCandidates.length === 0}
            onClick={toggleVisibleCandidates}
          >
            {t(allVisibleCandidatesPicked ? 'fetchDeselectAll' : 'fetchSelectAll')}
          </Button>
        </div>
        {visibleCandidates.length === 0
          ? <p className={styles['candidateEmpty']} role="status">{t('fetchNoMatches')}</p>
          : (
            <ul className={styles['candidateList']}>
              {visibleCandidates.map(candidate => (
                <li key={candidate.id} className={styles['candidate']}>
                  <label className={styles['candidateLabel']}>
                    <span className={styles['candidateControl']}>
                      <input type="checkbox" aria-label={candidate.id} checked={isPicked(candidate.id)} onChange={() => { toggle(candidate.id) }} />
                      <span className={styles['candidateMark']} aria-hidden="true"><IconCheckOutlineRegular size={12} /></span>
                    </span>
                    <span className={styles['candidateDetails']}>
                      <span className={styles['candidateId']} title={candidate.name ?? candidate.id}>{candidate.id}</span>
                      {(candidate.modalities?.input ?? candidate.inputModalities) !== undefined && (
                        <span className={styles['candidateModalities']}>
                          {t('modelInputTypes')} · {(candidate.modalities?.input ?? candidate.inputModalities)?.map(name => modalityLabel(name, t)).join(' · ')}
                        </span>
                      )}
                      {candidate.modalities?.output !== undefined && (
                        <span className={styles['candidateModalities']}>
                          {t('modelOutputTypes')} · {candidate.modalities.output.map(name => modalityLabel(name, t)).join(' · ')}
                        </span>
                      )}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
      </Modal>
    </section>
  )
}
