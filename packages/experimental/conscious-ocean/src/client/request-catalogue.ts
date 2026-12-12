/** Display metadata for the chronological Session request directory. */
import type { SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session/types'
import { listOceanCalls, type OceanCallRow } from '../call-review.ts'
import type { ConsciousOceanKey } from './locales.ts'

export const purposeKeys: Readonly<Record<string, ConsciousOceanKey>> = {
  main: 'callMain', diary: 'callDiary', 'work-method': 'callWorkMethod',
  mission: 'callMission',
  compaction: 'callCompaction', 'qq-decision': 'callQq', 'session-title': 'callTitle', 'voice-interruption': 'callVoice', translation: 'callTranslation'
}

/** @param events - Loaded Session events in recorded order.
 * @returns Directory metadata. Only an explicit user message in the same turn supplies a conversation preview.
 */
export function requestCatalogue(events: readonly SessionEvent[]) {
  const entries = new Map(listOceanCalls(events).map(row => [row.seq, row]))
  const starts = new Map<string, SessionSeq>()
  const firstDispatch = new Map<string, SessionSeq>()
  const closed = new Set<string>()
  for (const event of events) {
    if (event.type === 'cognition/trace-start') starts.set(event.data.traceId, event.seq)
    if (event.type === 'cognition/request-submitted' && !firstDispatch.has(event.data.traceId)) firstDispatch.set(event.data.traceId, event.seq)
    if (event.type === 'cognition/trace-end') closed.add(event.data.traceId)
  }
  const directory = []
  let turn: number | undefined
  let lastToolSeq = -1
  let lastPromptSeq = -1
  let prompt: { seq: SessionSeq; preview: string } | undefined
  for (const e of events) {
    if (e.type === 'turn/start') { turn = e.data.turn; prompt = undefined; lastToolSeq = -1; lastPromptSeq = -1 }
    if (e.type === 'tool/result') lastToolSeq = e.seq
    if (e.type === 'turn/end') { turn = undefined; prompt = undefined }
    if (turn !== undefined && e.type === 'user/message' && e.data.source.kind === 'user') {
      lastPromptSeq = e.seq
      const block = e.data.content.find(b => b.type === 'text')
      prompt = { seq: e.seq, preview: block?.text.trim().slice(0, 120).replace(/\s+/gu, ' ') ?? '' }
    }
    const pending = e.type === 'cognition/trace-start' && !firstDispatch.has(e.data.traceId)
    const traceId = e.type === 'cognition/trace-start' || e.type === 'cognition/request-submitted' ? e.data.traceId : undefined
    const startSeq = traceId && (pending || firstDispatch.get(traceId) === e.seq) ? starts.get(traceId) : undefined
    const row: (Omit<OceanCallRow, 'evidence'> & {evidence: OceanCallRow['evidence'] | 'packing'}) | undefined = pending
      ? {seq: e.seq, purpose: 'main', evidence: 'packing', turn: e.data.turn, step: e.data.step, attempt: e.data.attempt}
      : entries.get(e.seq)
    if (row) directory.push({
      ...row, time: e.time, toolContinuation: row.purpose === 'main' && row.turn === turn && (row.step ?? 0) > 1 && lastToolSeq > lastPromptSeq, group: row.turn ?? turn,
      prompt: row.purpose === 'main' && row.turn === turn ? prompt : undefined,
      traceId, startSeq, closedBeforeDispatch: pending && traceId !== undefined && closed.has(traceId)
    })
  }
  return directory.reverse()
}
