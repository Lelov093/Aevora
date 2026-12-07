/** Model-visible attachment of a prepared Context Manifest through AgentLoop admission. */

import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { TASK_CONTINUATION_POLICY } from '@deepseek-ai/dsh-experimental-memory'
import type { ContextManifest, RecallLocation } from './types.ts'
import { memorySourceId } from './activation.ts'
import type { DeterministicMemoryActivationResult } from './activation.ts'
import { TASK_CONTINUATION_GUIDANCE } from './associative-recall.ts'

export type { ConsciousOceanContextSource, RecallLocation } from './types.ts'

/** The admission result that makes one prepared Manifest model-visible and durable. */
export interface ContextManifestAttachment {
  /** Manifest copy whose selected fragments were admitted to the Session surface. */
  readonly manifest: ContextManifest
  /** User-role message passed through `agent/pre-step` to AgentLoop. */
  readonly message: UserMessage
  /** Locations in the single rendered text block. */
  readonly locations: readonly RecallLocation[]
}

/** Rendered recall and its source before the enclosing text block is assembled. */
export type RecallFragmentText = Omit<RecallLocation, 'start' | 'end'> & { readonly text: string }

/**
 * @param fragments - Ordered, nonempty recall fragments.
 * @param includesEpisodes - Whether the recall includes a Session recollection.
 * @returns The text and matching source positions.
 */
export function renderRecallText(
  fragments: readonly RecallFragmentText[],
  includesEpisodes: boolean,
): { text: string; locations: RecallLocation[] } {
  const heading = includesEpisodes ? 'Recalled context for this request' : 'Confirmed Memory recalled for this request'
  let start = heading.length + 3
  const locations = fragments.map(({ text, ...source }) => {
    const end = start + text.length
    const location = { ...source, start, end }
    start = end + 2
    return location
  })
  return { text: `${heading}:\n\n${fragments.map(fragment => fragment.text).join('\n\n')}`, locations }
}

type SelectedMemory = DeterministicMemoryActivationResult['selectedItems'][number]

/**
 * Build a durable model-visible message from one deterministic preparation result.
 *
 * The AgentLoop owns admission and the later provider request. This function only
 * marks selected fragments as attached and returns a message for the wrapping
 * `agent/pre-step` listener; the actual `user/message` event is appended by the
 * loop before it derives the provider request.
 *
 * @param prepared - deterministic trace, Manifest, and same-snapshot records.
 * @param topics - validated extractive topic groups for exact selected records.
 * @returns an attachment candidate, or `undefined` when the Manifest selected no records.
 * @throws when the prepared record snapshot cannot satisfy its Manifest fragments.
 */
export function createContextManifestAttachment(
  prepared: DeterministicMemoryActivationResult,
  topics?: ReadonlyMap<SelectedMemory, string>,
): ContextManifestAttachment | undefined {
  if (prepared.manifest.fragments.length === 0) return undefined
  const equivalent = new Map<string, number>()
  const records = prepared.manifest.fragments.map((fragment, index) => {
    const item = prepared.selectedItems[index]
    if (!item) {
      const episode = prepared.selectedEpisodes?.[index - prepared.selectedItems.length]
      if (episode && episode.revision === fragment.sourceRevision && fragment.sourceRefs.length === 1
        && fragment.sourceRefs[0] === episode.sourceId) return { text: episode.text, fragment, diary: episode.diary }
    }
    if (item === undefined || item.revision !== fragment.sourceRevision
      || fragment.sourceRefs.length !== 1 || fragment.sourceRefs[0] !== memorySourceId(item.memoryId)) {
      throw new Error(`Conscious Ocean Context Manifest fragment ${fragment.fragmentId} has no matching Memory snapshot`)
    }
    const topic = topics?.get(item)
    const number = index + 1
    const key = topic === undefined ? undefined : JSON.stringify([topic, item.kind, item.scope, item.applicability, item.content, item.validFrom, item.validUntil])
    const first = key === undefined ? undefined : equivalent.get(key)
    if (key !== undefined && first === undefined) equivalent.set(key, number)
    const label = topic === undefined ? `Memory ${number}` : `主题摘要 · ${topic} · Memory ${number}`
    const body = first === undefined ? item.content : `同 Memory ${first}`
    const applicability = first !== undefined || item.applicability === undefined ? '' : `\nApplicability: ${item.applicability}`
    const guidance = item.policyVersion === TASK_CONTINUATION_POLICY ? `${TASK_CONTINUATION_GUIDANCE}\n` : ''
    return { text: `${label}:\n${guidance}${body}${applicability}\nSource revision: ${String(fragment.sourceRevision)}`, fragment }
  })
  const fragments = records.map(({ fragment }) => ({ ...fragment, attached: 'yes' as const }))
  const manifest: ContextManifest = { ...prepared.manifest, fragments }
  const { text, locations } = renderRecallText(records.map(({ text, fragment, diary }) => ({
    text, fragmentId: fragment.fragmentId, sourceId: String(fragment.sourceRefs[0]), revision: fragment.sourceRevision,
    ...(diary && { diary }),
  })), !!prepared.selectedEpisodes?.length)
  const message = createUserMessage({
    content: [{ type: 'text', text }],
    source: {
      kind: 'conscious-ocean-context',
      form: 'recall',
      manifestId: manifest.manifestId,
      traceId: manifest.traceId,
      fragmentIds: fragments.map(fragment => fragment.fragmentId),
      sourceRefs: fragments.flatMap(fragment => fragment.sourceRefs),
    },
  })
  return { manifest, message, locations }
}
