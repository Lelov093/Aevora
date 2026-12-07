/** Latest human admission used by conditional prompt interruption, independent of Client playback. */
import { z } from 'zod'
import { brandNumber } from '@deepseek-ai/dsh-brand'
import type { SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { UserMessage } from '@deepseek-ai/dsh-llm'

/** Identifies a prompt that requires a live Host image grant during its first claim. */
export const approvedImagePrefix = 'approved-image/'

/**
 * Read the guarded request id from a native user message.
 * @param message - admitted or queued user message.
 * @returns the id for approved images, or undefined for ordinary input.
 */
export function approvedImageRequest(message: { readonly source?: UserMessage['source'] }): string | undefined {
  const { source } = message
  return source?.kind === 'user' && 'rpcId' in source && typeof source.rpcId === 'string' && source.rpcId.startsWith(approvedImagePrefix)
    ? source.rpcId : undefined
}

const imagePromptSchema = z.object({
  seq: z.number().int().nonnegative().transform(brandNumber<SessionSeq>),
  requestId: z.string(),
  text: z.array(z.string()),
})

/** Locate the protected prompt until a text-only replacement shadows its active surface node. */
export const approvedImageRetirement = {
  key: 'approvedImageRetirement', stateVersion: 1,
  stateSchema: imagePromptSchema.nullable(),
  init: () => null,
  apply(state, event) {
    if (event.type !== 'user/message') return state
    const requestId = approvedImageRequest(event.data)
    if (requestId === undefined) return state
    if (!event.data.content.some(part => part.type === 'image')) return requestId === state?.requestId ? null : state
    return {
      seq: event.seq, requestId,
      text: event.data.content.flatMap(part => part.type === 'text' ? [part.text] : []),
    }
  },
} satisfies ProjectionDefinition<'approvedImageRetirement', z.infer<typeof imagePromptSchema> | null>

/** Host-only conditional admission state, rebuilt from the original native user events. */
export const promptGuard = {
  key: 'promptGuard', stateVersion: 1,
  stateSchema: z.object({ userSeq: z.number().int().nonnegative().transform(brandNumber<SessionSeq>).nullable() }),
  init: () => ({ userSeq: null }),
  apply: (state, event) => event.type === 'user/message' && event.data.source.kind === 'user'
    ? { userSeq: event.seq } : state,
} satisfies ProjectionDefinition<'promptGuard', { readonly userSeq: SessionSeq | null }>
