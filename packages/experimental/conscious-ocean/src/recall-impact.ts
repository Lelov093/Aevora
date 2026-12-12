/** Read-only links between submitted recall fragments, replies and later automatic excerpts. */
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session/types'
import { z } from 'zod'
import { hasRecallLayout, recallEvidence } from './recall-layout.ts'
import type { CognitiveSourceId, RecallFootprint, RecallImpact } from './types.ts'

/** @param sessionId - Chat already in the inspector.
 * @param source - Current memory selected by the owner.
 * @param revision - Expected current revision, independent of the historical request.
 * @param signal - Lifetime of this preview.
 * @returns Verified topic names and counts for other accessible chats, or null after an access change.
 */
export type ReadRecallImpact = (sessionId: SessionId, source: CognitiveSourceId, revision: number,
  signal: AbortSignal) => Promise<RecallImpact | null>

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host reader shared with the Profile's access checks. */
    consciousOceanFootprint: typeof recallFootprint
  }
}

const diary = z.object({ sources: z.array(z.object({ seq: z.int().nonnegative() })) })

/**
 * Follow the same submitted reply dependencies as automatic history exclusion. Earlier versions are already retired.
 * @param sessionId - Owner of the submitted manifests.
 * @param events - Session events visible through the review position.
 * @param source - Origin of the proposed withdrawal.
 * @param revision - Current revision to check.
 * @param allowed - Whether a diary may be counted under the latest permissions.
 * @returns Counts with no source text, IDs or candidate-only records.
 */
export function recallFootprint(sessionId: SessionId, events: readonly SessionEvent[], source: CognitiveSourceId,
  revision: number, allowed: (seq: number) => boolean): RecallFootprint {
  const { enabledPage, layouts } = recallEvidence(sessionId, events, true)
  const canCount = (seq: number) => allowed(seq) && !!enabledPage(`diary:${sessionId}:${seq}`)
  const attachments = new Map<number, { trace: string; fragments: readonly { fragmentId: string; revision: number }[] }>()
  const replies = new Set<number>()
  const current = new Set<string>(), earlier = new Set<string>()
  const pages = new Set<string>(), excerpts = new Set<string>()
  for (const event of events) {
    if (event.type === 'user/message' && event.data.source.kind === 'conscious-ocean-context') {
      const origin = event.data.source, ranges = layouts.get(event.seq)
      const body = event.data.content.length === 1 && event.data.content[0]?.type === 'text' ? event.data.content[0].text : ''
      if (origin.sourceRefs.includes(source) && hasRecallLayout(origin, body, ranges)) {
        attachments.set(event.seq, { trace: origin.traceId, fragments: ranges.filter(range => range.sourceId === source) })
      }
    } else if (event.type === 'cognition/request-submitted' && event.data.sessionId === sessionId) {
      for (const seq of event.data.contextEventSeqs) {
        const attachment = attachments.get(seq)
        if (attachment?.trace !== event.data.traceId) continue
        for (const fragment of attachment.fragments) {
          if (fragment.revision === revision) current.add(fragment.fragmentId)
          else earlier.add(fragment.fragmentId)
        }
      }
    } else if (event.type === 'cognition/trace-end') {
      const { manifest, assistantEventSeq } = event.data
      if (manifest?.sessionId !== sessionId || manifest.traceId !== event.data.traceId) continue
      for (const fragment of manifest.fragments) {
        if (fragment.submitted !== 'yes') continue
        if (fragment.sourceRefs.includes(source)) {
          if (fragment.sourceRevision !== revision) { earlier.add(fragment.fragmentId); continue }
          current.add(fragment.fragmentId)
        } else if (fragment.sourceRefs.some(id => !id.startsWith('memory:')) && fragment.sourceEventSeqs?.some(seq => replies.has(seq))) {
          const page = fragment.sourceRefs.find(id => id.startsWith('diary:'))
          const seq = page && Number(page.slice(page.lastIndexOf(':') + 1))
          if (!page || typeof seq === 'number' && page === `diary:${sessionId}:${seq}` && canCount(seq)) excerpts.add(fragment.fragmentId)
        } else continue
        if (assistantEventSeq !== undefined && assistantEventSeq < event.seq) replies.add(assistantEventSeq)
      }
    } else if (event.ignorable && (String(event.type) === 'plugin:aevora-control/private-diary'
      || String(event.type) === 'plugin:aevora-control/diary-page')) {
      const id = `diary:${sessionId}:${event.seq}`
      if (canCount(event.seq) && diary.safeParse(event.data).data?.sources.some(item => replies.has(item.seq))) pages.add(id)
    }
  }
  return { current: current.size, earlier: earlier.size, diaryPages: pages.size, excerpts: excerpts.size }
}

/** @param sessionId - Original chat. @param events - Latest complete local records.
 * @param complete - Whether current diary access can be determined.
 * @returns A permission check for dependency counts, without exposing page contents.
 */
export function countableDiary(sessionId: SessionId, events: readonly SessionEvent[], complete: boolean) {
  const { enabledPage } = recallEvidence(sessionId, events, complete)
  return (seq: number) => !!enabledPage(`diary:${sessionId}:${seq}`)
}
