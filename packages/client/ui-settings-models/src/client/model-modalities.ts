/** Modality choices for the pi-ai model editor and its batch actions. */

import type { LlmDiscoveredModel } from '@deepseek-ai/dsh-api-remotes/client'
import type { DeepSeekModelDraft } from './DeepSeekModelsEditor.tsx'
import type { ModelsKey } from './locales.ts'

/** Directions presented independently in the model editor. */
export const modalityDirections = ['input', 'output'] as const
/** One direction of the model exchange. */
export type ModalityDirection = typeof modalityDirections[number]
type ModalityLists = Readonly<Record<ModalityDirection, readonly string[]>>

/** Advertised types and the user's choices for one model row. */
export interface ModelModalities {
  supported: ModalityLists
  enabled: ModalityLists
  disclosed: Readonly<Record<ModalityDirection, boolean>>
  unknown: Readonly<Record<ModalityDirection, boolean>>
}

const textOnly: ModalityLists = { input: ['text'], output: ['text'] }

function list(data: unknown): readonly string[] | undefined {
  if (!Array.isArray(data)) return undefined
  const values = data.filter((item): item is string => typeof item === 'string')
  return values.length > 0 ? values : undefined
}

function direction(data: unknown, kind: ModalityDirection): readonly string[] | undefined {
  if (data === null || typeof data !== 'object') return undefined
  return list(Object.getOwnPropertyDescriptor(data, kind)?.value)
}

/** Current choices, with the legacy adapter defaults for previously configured rows.
 * @param model - editable provider model row.
 * @param candidate - metadata for this exact model from the current provider.
 * @param fallback - effective legacy input types for this route and model.
 * @returns supported modalities and the independent selection for each direction.
 */
export function modelModalities(
  model: DeepSeekModelDraft,
  candidate: LlmDiscoveredModel | undefined,
  fallback: readonly string[] | undefined,
): ModelModalities {
  const legacyInput = list(model.input) ?? fallback ?? textOnly.input
  const savedInput = direction(model.supportedModalities, 'input')
  const savedOutput = direction(model.supportedModalities, 'output')
  const detectedInput = candidate?.modalities?.input ?? candidate?.inputModalities
  const detectedOutput = candidate?.modalities?.output
  return {
    supported: {
      input: detectedInput ?? savedInput ?? [...new Set(['text', ...legacyInput])],
      output: detectedOutput ?? savedOutput ?? textOnly.output,
    },
    enabled: {
      input: direction(model.enabledModalities, 'input') ?? legacyInput,
      output: direction(model.enabledModalities, 'output') ?? textOnly.output,
    },
    disclosed: { input: detectedInput !== undefined, output: detectedOutput !== undefined },
    unknown: {
      input: detectedInput === undefined && savedInput === undefined && list(model.input) === undefined,
      output: detectedOutput === undefined && savedOutput === undefined,
    },
  }
}

/** Set text-only preferences for a newly configured model.
 * @param candidate - the provider row, if one has been identified.
 * @returns detached profile fields for a new model.
 */
export function initialModalities(candidate?: LlmDiscoveredModel): DeepSeekModelDraft {
  const input = candidate?.modalities?.input ?? candidate?.inputModalities
  const output = candidate?.modalities?.output
  return {
    enabledModalities: { input: ['text'], output: ['text'] },
    ...input === undefined && output === undefined ? {} : {
      supportedModalities: {
        ...input === undefined ? {} : { input: [...input] },
        ...output === undefined ? {} : { output: [...output] },
      },
    },
  }
}

/** Attach an endpoint read to matching drafts that already own modality preferences.
 * @param models - latest editor rows, including changes made while the read ran.
 * @param discovered - candidates for this provider address.
 * @returns updated rows, or the original list when no declaration changed.
 */
export function rememberModelModalities(
  models: readonly DeepSeekModelDraft[], discovered: readonly LlmDiscoveredModel[],
): readonly DeepSeekModelDraft[] {
  const candidates = new Map(discovered.map(model => [model.id, model]))
  const next = models.map(model => {
    if (typeof model.id !== 'string' || direction(model.enabledModalities, 'input') === undefined) return model
    const candidate = candidates.get(model.id)
    const savedInput = direction(model.supportedModalities, 'input')
    const savedOutput = direction(model.supportedModalities, 'output')
    const input = candidate?.modalities?.input ?? candidate?.inputModalities ?? savedInput
    const output = candidate?.modalities?.output ?? savedOutput
    if (input?.join() === savedInput?.join() && output?.join() === savedOutput?.join()) return model
    return { ...model, supportedModalities: {
      ...input === undefined ? {} : { input: [...input] },
      ...output === undefined ? {} : { output: [...output] },
    } }
  })
  return next.some((row, index) => row !== models[index]) ? next : models
}

/** Save supported types and the selected subset without dropping other row fields.
 * @param model - model being edited.
 * @param supported - advertised or confirmed modalities for each direction.
 * @param enabled - selected modalities for each direction.
 * @returns the updated settings row.
 */
function withModelModalities(
  model: DeepSeekModelDraft, supported: Partial<ModalityLists>, enabled: ModalityLists,
): DeepSeekModelDraft {
  return {
    ...model,
    supportedModalities: {
      ...supported.input === undefined ? {} : { input: [...supported.input] },
      ...supported.output === undefined ? {} : { output: [...supported.output] },
    },
    enabledModalities: { input: [...enabled.input], output: [...enabled.output] },
  }
}

function knownModalities(media: ModelModalities): Partial<ModalityLists> {
  return {
    ...media.unknown.input ? {} : { input: media.supported.input },
    ...media.unknown.output ? {} : { output: media.supported.output },
  }
}

/** Change one supported capability on one model and retain text when the selection would be empty.
 * @param model - edited model.
 * @param media - current supported and enabled choices.
 * @param kind - input or output.
 * @param name - modality to change.
 * @param enabled - whether the modality is selected.
 * @returns the same row when the capability is unavailable or already has the requested state.
 */
export function setModelModality(
  model: DeepSeekModelDraft, media: ModelModalities, kind: ModalityDirection, name: string, enabled: boolean,
): DeepSeekModelDraft {
  if (!media.supported[kind].includes(name) || media.enabled[kind].includes(name) === enabled) return model
  const changed = new Set(media.enabled[kind])
  if (enabled) changed.add(name)
  else changed.delete(name)
  return withModelModalities(model, knownModalities(media), { ...media.enabled, [kind]: changed.size > 0 ? [...changed] : textOnly[kind] })
}

/** Record the user's confirmation for a direction the provider did not disclose.
 * @param model - edited model.
 * @param media - current supported and enabled choices.
 * @param kind - input or output.
 * @param name - modality being confirmed.
 * @param supported - whether the user reports that the model supports the modality.
 * @returns the edited model; withdrawing a capability also removes its selection.
 */
export function confirmModelModality(
  model: DeepSeekModelDraft, media: ModelModalities, kind: ModalityDirection, name: string, supported: boolean,
): DeepSeekModelDraft {
  if (media.disclosed[kind]) return model
  const changed = new Set(media.supported[kind])
  if (supported) changed.add(name)
  else changed.delete(name)
  const enabled = media.enabled[kind].filter(value => changed.has(value))
  return withModelModalities(model, { ...knownModalities(media), [kind]: [...changed] }, {
    ...media.enabled,
    [kind]: enabled.length > 0 ? enabled : textOnly[kind],
  })
}

const modalityLabels: Readonly<Record<string, ModelsKey>> = {
  text: 'modelInputText', image: 'modelInputImage', audio: 'modelMediaAudio', video: 'modelMediaVideo',
  file: 'modelMediaFile', document: 'modelMediaFile', '3d': 'modelMedia3d', embedding: 'modelMediaEmbedding',
}

/** Localize familiar names and preserve additional advertised modality identifiers.
 * @param name - provider modality identifier.
 * @param t - Models page copy.
 * @returns the visible modality label.
 */
export function modalityLabel(name: string, t: (key: ModelsKey) => string): string {
  const key = Object.hasOwn(modalityLabels, name) ? modalityLabels[name] : undefined
  return key === undefined ? name : t(key)
}
