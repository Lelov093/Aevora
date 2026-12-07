/** Admit media tools only for live owner inputs and settle them after the native turn commits. */
import { basename } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-tool-present/types'
import { defineTool, type ToolExecution } from '@deepseek-ai/dsh-tools'
import type { Session, SessionSeq, UserMessage } from '@deepseek-ai/dsh-session'
import { z } from 'zod'
import {
  captureQqResult, prepareQqAttachment, prepareQqSticker, QqMediaRefusal, qqMediaName, synthesizeQqVoice,
} from './qq-media-content.ts'
import type { QqMediaBinding, QqMediaChoice, QqMediaOutcome, QqMediaRejection, QqPreparedMedia } from './qq-owner-media-record.ts'

/** One owner request and the route available when it was received. */
export interface QqMediaRoute {
  binding: QqMediaBinding
  replyTo?: string
  signal?: AbortSignal
}

/** One media or local refusal submitted back to QQ for a durable outcome. */
export interface QqMediaWork {
  session: Session
  route: QqMediaRoute
  turn: number
  request: UserMessage['id']
  position: number
  signal: AbortSignal
  deliverable: Prepared
}

type Prepared = { media: QqPreparedMedia; choice?: QqMediaChoice } | { reason: QqMediaRejection; fileName?: string }

interface OwnerMediaHost {
  desktop(session: Session): QqMediaRoute | undefined
  current(session: Session, route: QqMediaRoute): boolean
  choices(session: Session): readonly QqMediaChoice[]
  dispatch(work: QqMediaWork): Promise<QqMediaOutcome>
  track<T>(work: Promise<T>): Promise<T>
}

const voiceTextLimit = 600
// A passive QQ C2C message allows five replies, including the normal text answer.
const mediaLimit = 4
const requestSchema = z.discriminatedUnion('from', [
  z.object({ from: z.literal('results') }).strict(),
  z.object({ from: z.literal('attachment'), name: z.string().trim().min(1).max(255).optional() }).strict(),
  z.object({ from: z.literal('voice'), text: z.string().trim().min(1).max(voiceTextLimit) }).strict(),
  z.object({ from: z.literal('sticker') }).strict(),
])
type Request = z.infer<typeof requestSchema>
type Selection = { from: 'attachment'; choice: QqMediaChoice } | Exclude<Request, { from: 'attachment' }>
type Nomination = { selection: Selection; signature: string; confirmed: boolean }
type Input = { route: QqMediaRoute; expectsResults: boolean; completion?: Promise<QqMediaOutcome[]> }
type DesktopInput = { route: QqMediaRoute; expectsResults: boolean }
type Turn = {
  turn: number
  start: SessionSeq
  input: UserMessage['id']
  agent: Agent
  route?: QqMediaRoute
  inbound?: Input
  signal: AbortSignal
  expectsResults: boolean
  mixed: boolean
  admitted: boolean
  requests: Map<ToolExecution, Nomination>
  files: Map<string, Promise<Prepared>>
  captureTail: Promise<unknown>
}

const sendToOwner = /(?:发(?:送)?(?:到|至|给)?\s*(?:我(?:的)?(?:本人)?|本人)\s*QQ|(?:用|在|通过)\s*QQ(?:私聊)?[^。！？\n]{0,40}发(?:送)?给我|(?:send|deliver)\b[^.!?]{0,100}\bto (?:me (?:on|via) QQ|my QQ))/iu
const anySend = /(?:发(?:送)?(?:给)?(?:我|过来)|给我发|(?:send|deliver)\b[^.!?]{0,100}\b(?:to me|on QQ))/iu
const taskCompletion = /(?:做完|完成后|弄好|做好|生成后|处理完|结束后|when (?:it(?:'s| is) )?(?:done|complete|finished)|after (?:you )?(?:finish|complete))/iu
const nonDirective = /(?:别发|不要|不用发|无需|禁止|暂不|等我确认|先别|如果|是否|怎么|什么情况下|理论上|举例|don't|do not|how (?:to|would)|if you|can it)/iu

function directive(message: UserMessage, outbound: RegExp) {
  const text = message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
    .replace(/\x60{3}[\s\S]*?\x60{3}|\x60[^\x60]*\x60|[“「『][^”」』]*[”」』]|"[^"]*"/gu, '')
  const pieces = text.split(/[。！!？?；;\n]/u).filter(piece => !nonDirective.test(piece))
  return { allowed: pieces.some(piece => outbound.test(piece)), task: pieces.some(piece => outbound.test(piece) && taskCompletion.test(piece)) }
}

function selectAttachment(choices: readonly QqMediaChoice[], name: string | undefined) {
  if (name !== undefined) {
    const exact = choices.filter(choice => qqMediaName(choice.bytes) === name)
    return new Set(exact.map(choice => choice.bytes.ref.attachmentId)).size === 1 ? exact.at(-1) : undefined
  }
  const latest = choices.at(-1)
  return latest && choices.filter(choice => choice.seq === latest.seq).length === 1 ? latest : undefined
}

/** Owns the media part of a native turn. Disposing the owner revokes unsent work. */
export class QqOwnerMediaTurns {
  private readonly lifetime = new AbortController()
  private readonly inputs = new Map<UserMessage['id'], Input>()
  private readonly desktopInputs = new WeakMap<Agent, Map<UserMessage['id'], DesktopInput>>()
  private readonly turns = new WeakMap<Session, Turn>()

  constructor(private readonly ctx: Context, private readonly host: OwnerMediaHost) {
    ctx.on('agent/inbox/inserted', ({ agent, message }) => this.authorizeDesktop(agent, message), { global: true })
    ctx.on('agent/inbox/discarded', ({ agent, message }) => this.desktopInputs.get(agent)?.delete(message.id), { global: true })
    ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => this.claim(agent, message, turn), { global: true })
    ctx.on('session/event', (session, event) => {
      const live = this.turns.get(session)
      if (!live) return
      if (event.type === 'user/message' && event.data.source.kind === 'user' && event.surfaceOp === 'append') {
        if (event.data.id === live.input) live.admitted = true
        else live.mixed = true
      }
      if (event.type === 'deliverables/presented' && event.data.turn === live.turn && live.route && live.admitted
        && !live.mixed && this.host.current(session, live.route)) {
        for (const [index, file] of event.data.files.entries()) this.capture(live, event.seq, index, file.path)
      }
      if (event.type === 'turn/end' && event.data.turn === live.turn) {
        this.turns.delete(session)
        if (live.route && live.admitted) {
          const route = live.route
          const completed = event.data.reason.kind === 'completed'
          const done = this.host.track(Promise.resolve().then(() => this.finish(live, route, completed)).catch(() => {
            this.ctx.logger.warn('QQ media turn could not record its final state')
            return [{ status: 'unknown' } satisfies QqMediaOutcome]
          }))
          if (live.inbound) live.inbound.completion = done
        }
      }
    }, { global: true })
    ctx.on('tools/result', (execution, result) => {
      const nomination = execution.agent && this.turns.get(execution.agent.session)?.requests.get(execution)
      if (nomination) nomination.confirmed = !result.isError
    }, { global: true })
    ctx.effect(() => ctx.tools.register(this.tool(), {
      when: ({ agent }) => {
        const live = this.turns.get(agent.session)
        return !!live?.route && !live.mixed && !live.signal.aborted && this.host.current(agent.session, live.route)
      },
    }), 'Send companion media to the confirmed owner QQ')
  }

  /** Revoke queued media when the owning QQ service closes. */
  stop(): void { this.lifetime.abort() }

  /** @param message - Original caption or text from the authenticated owner route. @param route - Exact receipt and grant.
   * @param carriesAttachments - When true, a send request must be in the owner's caption.
   * @returns The handle for the text reply to read media outcomes and release the input.
   */
  receive(message: UserMessage, route: QqMediaRoute, carriesAttachments: boolean): { settled(): Promise<QqMediaOutcome[]>; dispose(): void } | undefined {
    const intent = directive(message, anySend)
    if (carriesAttachments && !intent.allowed) return
    const input: Input = { route, expectsResults: intent.task }
    this.inputs.set(message.id, input)
    return {
      settled: () => input.completion ?? Promise.resolve([]),
      dispose: () => { this.inputs.delete(message.id) },
    }
  }

  private authorizeDesktop(agent: Agent, message: UserMessage) {
    const { source } = message
    if (source.kind !== 'user' || !('rpcId' in source) || 'principal' in source || 'aevoraOwnerQq' in source) return
    const intent = directive(message, sendToOwner)
    if (!intent.allowed) return
    const route = this.host.desktop(agent.session)
    if (!route) return
    const pending = this.desktopInputs.get(agent) ?? new Map<UserMessage['id'], DesktopInput>()
    pending.set(message.id, { route, expectsResults: intent.task })
    this.desktopInputs.set(agent, pending)
  }

  private claim(agent: Agent, message: UserMessage, turn: number) {
    if (message.source.kind !== 'user') return
    const { session } = agent
    const pending = this.desktopInputs.get(agent), desktop = pending?.get(message.id)
    pending?.delete(message.id)
    const prior = this.turns.get(session)
    if (prior?.turn === turn) {
      if (prior.input !== message.id) prior.mixed = true
      return
    }
    const start = this.ctx.agents.turnBoundaryOf(session).openTurnStartSeq
    if (start === null) return
    const inbound = this.inputs.get(message.id)
    const route = inbound?.route ?? desktop?.route
    const expectsResults = inbound?.expectsResults ?? desktop?.expectsResults ?? false
    // A turn with several independently claimed user messages cannot authorize delivery.
    this.turns.set(session, { turn, start, input: message.id, agent, ...(route && { route }), ...(inbound && { inbound }),
      signal: route?.signal ? AbortSignal.any([this.lifetime.signal, route.signal]) : this.lifetime.signal,
      expectsResults, admitted: false, mixed: false, requests: new Map(), files: new Map(), captureTail: Promise.resolve() })
  }

  private capture(live: Turn, seq: SessionSeq, index: number, path: string) {
    if (live.files.size >= mediaLimit && !live.files.has(path)) {
      if (live.files.size === mediaLimit) live.files.set(path, Promise.resolve({ reason: 'limit', fileName: basename(path) }))
      return
    }
    const task = live.captureTail.then(async (): Promise<Prepared> => {
      try {
        live.signal.throwIfAborted()
        const media = await captureQqResult(this.ctx, live.agent, path, live.signal)
        return { media: { ...media, source: { seq, index } } }
      } catch (error) {
        return { reason: error instanceof QqMediaRefusal ? error.reason : 'source-unavailable', fileName: basename(path) }
      }
    })
    live.captureTail = task
    live.files.set(path, task)
    this.host.track(task)
  }

  private tool() {
    return defineTool({
      name: 'send_qq_media',
      description: 'Send media to the owner on their private QQ after this turn succeeds. '
        + 'Use it for their requested media or a fitting sticker reply. For a task, use present on its final files and choose results. '
        + 'For a requested existing chat attachment, use its exact name. For a voice reply, choose voice and give the text to speak. '
        + 'Leave a short final response. The tool queues the send. Describe delivery as pending until it has a receipt.',
      parameters: {
        from: { type: 'string', enum: ['results', 'attachment', 'voice', 'sticker'], required: true,
          description: 'Final present files, one recent chat attachment, a spoken reply, or the animated celebration sticker.' },
        name: { type: 'string', description: 'Exact chat attachment name for attachment. Omit only for a single latest attachment.' },
        text: { type: 'string', description: 'The words to speak for voice. Keep within 600 characters.' },
      },
      output: {
        schema: { type: 'boolean' },
        render: () => [{ type: 'text', text: 'QQ media queued for delivery after successful completion of this turn.' }],
      },
      execute: async (raw, execution) => {
        const session = execution.agent?.session
        const live = session && this.turns.get(session)
        if (!session || !live?.route || !live.admitted || live.mixed || live.signal.aborted
          || !this.host.current(session, live.route) || this.ctx.agents.turnBoundaryOf(session).openTurnStartSeq !== live.start) {
          throw Error('This message cannot send media to the confirmed owner QQ.')
        }
        if (live.expectsResults && raw.from !== 'results') throw Error('This request is for the task result. Present the final files and choose results.')
        const request = requestSchema.parse(raw)
        let selection: Selection
        let signature: string = request.from
        if (request.from === 'attachment') {
          const choice = selectAttachment(this.host.choices(session), request.name)
          if (!choice) throw Error('Choose an unambiguous attachment from this chat. Ask the owner for the file or its exact name.')
          selection = { from: 'attachment', choice }
          signature += ':' + choice.bytes.ref.attachmentId
        } else selection = request
        if (request.from === 'voice') signature += ':' + request.text
        if ([...live.requests.values()].some(entry => entry.signature === signature && entry.confirmed)) return true
        if (live.requests.size >= mediaLimit) throw Error('This QQ turn has reached its media reply limit.')
        live.requests.set(execution, { selection, signature, confirmed: false })
        return true
      },
    })
  }

  private async finish(live: Turn, route: QqMediaRoute, completed: boolean): Promise<QqMediaOutcome[]> {
    const selections = [...new Map([...live.requests.values()].filter(entry => entry.confirmed)
      .map(entry => [entry.signature, entry.selection])).values()]
    if (live.expectsResults && selections.length === 0) selections.push({ from: 'results' })
    if (selections.length === 0) return []
    const { session } = live.agent
    const work = (deliverable: Prepared, position: number) => this.host.dispatch({
      session, route, turn: live.turn, request: live.input, deliverable, position, signal: live.signal,
    })
    if (!completed || live.mixed) return [await work({ reason: 'turn-incomplete' }, 0)]
    if (!this.host.current(session, route)) return [await work({ reason: 'binding-changed' }, 0)]
    const count = selections.reduce((sum, item) => sum + (item.from === 'results' ? Math.max(1, live.files.size) : 1), 0)
    if (count > mediaLimit) return [await work({ reason: 'limit' }, 0)]
    const outcomes: QqMediaOutcome[] = []
    for (const selection of selections) {
      if (selection.from === 'results') {
        if (live.files.size === 0) outcomes.push(await work({ reason: 'no-result' }, outcomes.length))
        for (const file of live.files.values()) outcomes.push(await work(await file, outcomes.length))
      } else {
        outcomes.push(await work(await this.prepare(live, route, selection), outcomes.length))
      }
    }
    return outcomes
  }

  private async prepare(live: Turn, route: QqMediaRoute, selection: Exclude<Selection, { from: 'results' }>): Promise<Prepared> {
    if (live.signal.aborted || !this.host.current(live.agent.session, route)) return { reason: 'binding-changed' }
    try {
      const store = this.ctx.get('attachments')
      if (!store) return { reason: 'source-unavailable' }
      switch (selection.from) {
        case 'attachment': return { media: await prepareQqAttachment(store, selection.choice, live.signal), choice: selection.choice }
        case 'voice': return { media: await synthesizeQqVoice(this.ctx, selection.text, live.signal) }
        case 'sticker': return { media: await prepareQqSticker(store, live.signal) }
      }
    } catch (error) { return { reason: error instanceof QqMediaRefusal ? error.reason : 'source-unavailable' } }
  }
}
