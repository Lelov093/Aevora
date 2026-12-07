/** Message-level source evidence used when opening a historical request in the selected chat. */
import { z } from 'zod'
import type { Message } from '@deepseek-ai/dsh-llm'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session/types'
import type { OceanInputMessage, OceanRequestEnvelope, OceanRequestInput } from './request-input.ts'
import { hasRecallLayout, recallLayouts, type SavedRecallLocation } from './recall-layout.ts'

const seq = z.int().nonnegative()
const sections = z.object({ eventSeq: seq, sections: z.array(z.object({ name: z.string(), length: seq })) })
const runtimeSnapshot = z.object({
  form: z.literal('snapshot'),
  sections: z.array(z.object({ name: z.string(), text: z.string() })),
})
const page = z.object({ id: z.string(), paragraphs: z.array(z.string()), recall: z.literal('candidate').optional() })
const choice = z.object({ id: z.string(), enabled: z.boolean(), revision: z.int().positive() })

/** Location in the admitted message. A withheld source carries no text. */
export interface InputSource {
  readonly kind: string
  readonly id: string
  readonly status: 'located' | 'detail-missing' | 'withheld'
  readonly revision?: number
  readonly start?: number
  readonly end?: number
  readonly diary?: SavedRecallLocation['diary']
  readonly paragraphText?: string
  readonly invocation?: {readonly eventSeq: number; readonly name: string; readonly arguments: string}
  readonly eventSeqs?: readonly number[]
}

/** A displayed message paired with source references and current access decisions. */
export interface ReviewedMessage extends OceanInputMessage {
  readonly sources: readonly InputSource[]
}

/** Build a read-time index from the current selected Session, including choices made after submission.
 * @param sessionId - owning Session.
 * @param events - latest durable window.
 * @param complete - whether the caller has the full current permission history.
 * @returns message inspector retaining only authorized recall text.
 */
export function requestSourceReader(sessionId: SessionId, events: readonly SessionEvent[], complete: boolean) {
  const layouts = recallLayouts(events)
  const prompts = new Map<number, z.infer<typeof sections>['sections']>()
  const pages = new Map<number, z.infer<typeof page>>()
  const choices = new Map<string, z.infer<typeof choice>>()
  const original = new Map(events.map(event => [Number(event.seq), event]))
  const manifest = new Map<string, NonNullable<Extract<SessionEvent, { type: 'cognition/trace-end' }>['data']['manifest']>>()
  let choicesReadable = complete
  for (const event of events) {
    if (event.type === 'cognition/trace-end' && event.data.manifest) manifest.set(event.data.manifest.manifestId, event.data.manifest)
    if (event.ignorable !== true) continue
    switch (String(event.type)) {
      case 'plugin:conscious-ocean/system-sections': {
        const data = sections.safeParse(event.data).data
        if (data && data.eventSeq < event.seq) prompts.set(data.eventSeq, data.sections)
        break
      }
      case 'plugin:aevora-control/diary-page':
      case 'plugin:aevora-control/private-diary': {
        const data = page.safeParse(event.data).data
        if (data) pages.set(event.seq, data)
        break
      }
      case 'plugin:aevora-control/diary-context-choice': {
        const data = choice.safeParse(event.data).data
        if (!data) choicesReadable = false
        else if (data.revision > (choices.get(data.id)?.revision ?? 0)) choices.set(data.id, data)
        break
      }
    }
  }

  function inspect({ eventSeq, message }: OceanInputMessage): ReviewedMessage {
    const source = message.source
    const recordedSource: object = source
    const snapshot = 'form' in recordedSource && recordedSource.form === 'snapshot'
      ? runtimeSnapshot.safeParse(recordedSource).data
      : undefined
    const body = message.content.length === 1 && message.content[0]?.type === 'text' ? message.content[0].text : ''
    let sources: InputSource[]
    if (source.kind === 'conscious-ocean-context') {
      const ranges = layouts.get(eventSeq)
      if (!hasRecallLayout(source, body, ranges)) {
        const old = manifest.get(source.manifestId)
        const protectedBody = !source.sourceRefs.length || source.sourceRefs.some(id => !id.startsWith('memory:'))
        sources = source.sourceRefs.map(id => {
          const fragment = old?.fragments.find(f => f.sourceRefs.includes(id))
          return { kind: 'recall', id, status: protectedBody ? 'withheld' : 'detail-missing', ...(fragment && { revision: fragment.sourceRevision }) }
        })
        return { eventSeq, message: protectedBody ? { ...message, content: [] } as Message : message, sources }
      }
      const visible: string[] = []
      sources = ranges.map(r => {
        const ref = r.diary
        const p = ref && pages.get(ref.pageSeq)
        const allowed = r.sourceId.startsWith('memory:') && !ref || !!(ref && p && choicesReadable
          && ref.sessionId === sessionId && ref.pageSeq < eventSeq && r.sourceId === 'diary:' + sessionId + ':' + ref.pageSeq
          && p.id === ref.pageId && p.paragraphs[ref.paragraph - 1] !== undefined && (choices.get(p.id)?.enabled ?? p.recall === 'candidate'))
        if (allowed) visible.push(body.slice(r.start, r.end))
        return { kind: ref ? 'diary' : r.sourceId.startsWith('memory:') ? 'memory' : 'episode', id: r.sourceId,
          revision: r.revision, status: allowed ? 'located' : 'withheld',
          ...(allowed ? { start: r.start, end: r.end, ...(ref && p && { diary: ref, paragraphText:p.paragraphs[ref.paragraph-1]! }) } : {}) }
      })
      if (sources.some(s => s.status === 'withheld')) {
        return { eventSeq, message: { ...message, content: visible.length ? [{ type: 'text', text: visible.join('\n\n') }] : [] } as Message, sources }
      }
    } else if (String(source.kind) === 'compact-checkpoint') {
      const refs = original.get(eventSeq)?.sourceEventSeqs ?? []
      const withheld = !choicesReadable || !refs.length || refs.some(seq => {
        const ancestor = original.get(seq)
        if (!ancestor || seq >= eventSeq) return true
        if (ancestor.type !== 'user/message' || !['compact-checkpoint', 'conscious-ocean-context'].includes(ancestor.data.source.kind)) return false
        return inspect({ eventSeq: seq, message: ancestor.data }).sources.some(s => s.status === 'withheld')
      })
      sources = [{ kind: source.kind, id: message.id, status: withheld ? 'withheld' : 'located', eventSeqs: refs }]
      if (withheld) return { eventSeq, message: { ...message, content: [] } as Message, sources }
    } else if (source.kind === 'system-prompt') {
      let offset = 0
      const parts = prompts.get(eventSeq)?.map(({ name, length }): InputSource => {
        const start = offset
        offset += length + 2
        return { kind: 'system-section', id: name, status: 'located', start, end: start + length }
      })
      sources = parts && (parts.at(-1)?.end ?? 0) === body.length ? parts : [{ kind: source.kind, id: message.id, status: 'detail-missing' }]
    } else if (snapshot) {
      const joined = snapshot.sections.map(s => s.text).join('\n\n')
      let offset = body.endsWith(joined) ? body.length - joined.length : -1
      sources = snapshot.sections.map(part => {
        const start = offset
        if (offset >= 0) offset += part.text.length + 2
        return { kind: 'runtime-section', id: part.name, status: 'located', ...(start >= 0 && { start, end: start + part.text.length }) }
      })
    } else {
      const event = original.get(eventSeq)
      const calls = event?.type === 'tool/result' && source.kind === 'tool' ? event.sourceEventSeqs?.flatMap(seq => {
        const parent = original.get(seq)
        return parent?.type === 'tool/call' && seq < eventSeq && parent.data.callId === source.callId &&
          parent.data.turn === event.data.turn && parent.data.step === event.data.step ? [parent] : []
      }) : undefined
      const call = calls?.length === 1 ? calls[0] : undefined
      sources = [{ ...(call && {invocation:{eventSeq:call.seq,name:call.data.name,arguments:call.data.arguments}}), kind: event?.type ?? source.kind, id: source.kind === 'tool' ? source.callId : message.id,
        status: 'located', eventSeqs: event?.sourceEventSeqs ?? [eventSeq] }]
      for (const block of message.content) if (block.type === 'tool-call') sources.push({ kind: 'tool-call', id: block.id, status: 'located' })
    }
    return { eventSeq, message, sources }
  }
  return inspect
}

/** Apply current source permissions to both views of a reconstructed input.
 * @param input - historical reconstruction.
 * @param inspect - current selected Session's source reader.
 * @returns displayable envelopes or the original missing-input reason.
 */
export function reviewOceanInput(input: OceanRequestInput, inspect: ReturnType<typeof requestSourceReader>) {
  if (input.status === 'unavailable') return input
  const review = (envelope: OceanRequestEnvelope) => ({ ...envelope, messages: envelope.messages.map(inspect) })
  return { ...input, input: review(input.input), adapter: input.adapter.status === 'observed'
    ? { ...input.adapter, input: review(input.adapter.input) } : input.adapter }
}
