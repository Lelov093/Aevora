/** Carries a separately approved Desktop frame into the selected Session. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller'
import { AttachmentId, type ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { appendPluginRecord, pluginRecordOf, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-title'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { z } from 'zod'
import type { KeyFrameReceipt } from './key-frame-receipt.ts'
import type { ObservationSelection } from './observation-access.ts'
import type {} from './observation.ts'

const retainedRecord = 'plugin:aevora-control/key-frame-retained'
const submissionRecord = 'plugin:aevora-control/key-frame-send-started'
const frameIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    /** One approved observation frame retained without starting an Agent turn. */
    'plugin:aevora-control/key-frame-retained': {
      readonly sessionId: SessionId
      readonly operationId: string
      readonly capturedAt: number
      readonly attachment: ImageAttachmentRef
    }
    /** An independently approved submission may have started. Reopening only reads this checkpoint. */
    'plugin:aevora-control/key-frame-send-started': {
      readonly sessionId: SessionId
      readonly operationId: string
      readonly provider: string
      readonly model: string
    }
  }
}

const capturedSchema = z.object({ operationId: z.uuid(), capturedAt: z.number().int().nonnegative() })
const receiptSchema = capturedSchema.extend({ submission: z.enum(['available', 'started']) })
const imageSchema = z.object({
  attachmentId: z.string().regex(/^sha256:[0-9a-f]{64}$/u).transform(AttachmentId),
  mediaType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  bytes: z.number().int().positive(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
})
const recordSchema = capturedSchema.extend({ sessionId: z.string(), attachment: imageSchema })
const submissionSchema = z.object({ sessionId: z.string(), operationId: z.uuid() })
const stateSchema = z.object({ sessionId: z.string(), receipt: receiptSchema.nullable(), attachment: imageSchema.nullable() })
type ReceiptState = {
  readonly sessionId: string
  readonly receipt: KeyFrameReceipt | null
  readonly attachment: z.infer<typeof imageSchema> | null
}
const projection = {
  key: 'aevora-control/key-frame',
  stateVersion: 2,
  stateSchema,
  init: header => ({ sessionId: header.id, receipt: null, attachment: null }),
  apply(state, event) {
    const record = pluginRecordOf(event)
    if (record?.type === submissionRecord) {
      const intent = submissionSchema.safeParse(record.data).data
      if (intent === undefined || intent.sessionId !== state.sessionId || intent.operationId !== state.receipt?.operationId
        || state.receipt.submission === 'started') return state
      return { ...state, receipt: { ...state.receipt, submission: 'started' } }
    }
    if (record?.type !== retainedRecord) return state
    const frame = recordSchema.safeParse(record.data).data
    if (frame === undefined || frame.sessionId !== state.sessionId) return state
    return {
      ...state, attachment: frame.attachment,
      receipt: { operationId: frame.operationId, capturedAt: frame.capturedAt, submission: 'available' },
    }
  },
  wire: { summary: false, viewSchema: receiptSchema.nullable(), view: state => state.receipt },
} satisfies ProjectionDefinition<'aevora-control/key-frame', ReceiptState>

type Outcome = { readonly status: 'ready'; readonly title: string; readonly modelLabel?: string } |
  { readonly status: 'unavailable' | 'retained' | 'unknown' | 'accepted' }

interface PreparedFrame {
  readonly id: string
  readonly agent: Agent
  readonly capturedAt: number
  readonly scope: ObservationSelection
  readonly window: object
  readonly signal: AbortSignal
  committing: boolean
}

interface PreparedModel {
  readonly id: string
  readonly agent: Agent
  readonly selection: Readonly<ModelSelection>
  readonly attachment: ImageAttachmentRef
  readonly question: string
  readonly cancellation: AbortController
  readonly signal: AbortSignal
  committing: boolean
}

/**
 * Own the Desktop receiver and read-side projection for one Loader lifetime.
 * @param ctx - Profile with live Agents, Sessions and attachment storage.
 * @returns Disposer that drains the receiver before releasing the projection.
 */
export async function installKeyFrameRetention(ctx: Context): Promise<() => Promise<void>> {
  const registered = await ctx.sessionProjections.register(projection)
  const send = process.send?.bind(process)
  const active = new AbortController()
  const tasks = new Set<Promise<void>>()
  const consumed = new Map<string, number>()
  let prepared: PreparedFrame | undefined
  let modelIntent: PreparedModel | undefined

  const findAgent = (value: unknown): Agent | undefined => {
    if (typeof value !== 'string' || !/^[^\s/\\]{1,256}$/u.test(value)) return
    const agent = ctx.agents.get(SessionId(value))
    return agent?.session.header.origin === 'subagent' ? undefined : agent
  }
  const titleOf = (agent: Agent): string => ctx.get('sessionTitle')?.get(agent.session)?.title.trim() || agent.id

  const clear = (): void => {
    prepared?.scope.stop()
    prepared = undefined
  }
  function prepare(frameId: string, request: Record<string, unknown>): Outcome {
    const { capturedAt, sessionId } = request
    const now = Date.now()
    const observation = ctx.get('aevoraObservation')
    if (observation === undefined || observation.signal.aborted || typeof capturedAt !== 'number' || !Number.isSafeInteger(capturedAt)
      || capturedAt > now || capturedAt + 60_000 <= now) return { status: 'unavailable' }
    for (const [id, expires] of consumed) if (expires <= now) consumed.delete(id)
    if (consumed.has(frameId) || prepared?.id === frameId) return { status: 'unavailable' }
    const agent = findAgent(sessionId)
    if (agent === undefined) return { status: 'unavailable' }
    clear()
    const window = {}
    const expires = capturedAt + 60_000
    const signal = AbortSignal.any([active.signal, observation.signal, AbortSignal.timeout(expires - now)])
    const scope = observation.access.open({ session: agent.session, window, signal }, expires)
    prepared = { id: frameId, agent, capturedAt, scope, window, signal, committing: false }
    return { status: 'ready', title: titleOf(agent) }
  }

  function prepareModel(id: string, request: Record<string, unknown>): Outcome {
    const { question } = request
    const observation = ctx.get('aevoraObservation')
    const agent = findAgent(request.sessionId)
    if (observation === undefined || observation.signal.aborted
      || ctx.get('sessionController') === undefined || agent === undefined || agent.status !== 'idle'
      || typeof question !== 'string' || question.trim().length === 0 || question.length > 512
      || /[\p{C}\p{Zl}\p{Zp}]/u.test(question.replaceAll('\n', ''))) return { status: 'unavailable' }
    const { receipt, attachment } = registered.stateOf(agent.session)
    const selection = agent.model.current()
    if (receipt?.operationId !== id || receipt.submission !== 'available' || attachment === null || selection === undefined
      || ctx.get('llm')?.supportsInlineImagesOnly(selection.provider) !== true
      || modelIntent?.committing === true) return { status: 'unavailable' }
    modelIntent?.cancellation.abort()
    const cancellation = new AbortController()
    const signal = AbortSignal.any([active.signal, observation.signal, cancellation.signal, AbortSignal.timeout(60_000)])
    modelIntent = { id, agent, selection: { ...selection }, attachment, question, cancellation, signal, committing: false }
    return {
      status: 'ready', title: titleOf(agent),
      modelLabel: [selection.provider, selection.model, selection.reasoningEffort].filter(Boolean).join(' / '),
    }
  }

  async function submit(intent: PreparedModel): Promise<Outcome> {
    const sessionController = ctx.get('sessionController')
    const { agent, id, selection, signal } = intent
    const receipt = () => registered.stateOf(agent.session).receipt
    const current = (): boolean => {
      const model = agent.model.current()
      return !signal.aborted && ctx.agents.get(agent.id) === agent && agent.status === 'idle'
        && model?.provider === selection.provider && model.model === selection.model
        && model.reasoningEffort === selection.reasoningEffort
    }
    if (sessionController === undefined || intent.committing || !current() || receipt()?.operationId !== id
      || receipt()?.submission !== 'available') return { status: 'unavailable' }
    intent.committing = true
    let dispatched = false
    try {
      const stored = await ctx.attachments.readImage(intent.attachment, signal)
      if (!current() || receipt()?.operationId !== id) return { status: 'unavailable' }
      appendPluginRecord(agent.session, submissionRecord, {
        sessionId: agent.id, operationId: id, provider: selection.provider, model: selection.model,
      })
      if (!await ctx.sessions.flush(agent.session)) return { status: 'unknown' }
      if (!current() || receipt()?.operationId !== id) return { status: 'unavailable' }
      dispatched = true
      await sessionController.promptApprovedImage(id as SessionRequestId, intent.question, {
        agent, attachment: stored.ref, selection, signal,
      })
      return { status: 'accepted' }
    } catch (_error: unknown) {
      return { status: dispatched ? 'unknown' : 'unavailable' }
    } finally {
      if (modelIntent === intent) modelIntent = undefined
    }
  }

  async function retain(frame: PreparedFrame, request: Record<string, unknown>): Promise<Outcome> {
    const { data, mediaType } = request
    if (frame.committing || frame.signal.aborted || ctx.agents.get(frame.agent.id) !== frame.agent
      || typeof data !== 'string' || data.length === 0 || data.length > 2 * 1024 * 1024
      || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(data)
      || (mediaType !== 'image/png' && mediaType !== 'image/jpeg' && mediaType !== 'image/webp')) return { status: 'unavailable' }
    frame.committing = true
    consumed.set(frame.id, frame.capturedAt + 60_000)
    const { agent, scope, window } = frame
    const use = { kind: 'key-frame', source: frame } as const
    const storage = { started: false }
    try {
      if (!scope.allow(use)) return { status: 'unavailable' }
      const committed = await scope.acquire({ session: agent.session, window }, use, async (signal) => {
        if (ctx.agents.get(agent.id) !== agent) return undefined
        signal.throwIfAborted()
        storage.started = true
        const [attachment] = await ctx.attachments.saveImages([{ data: Buffer.from(data, 'base64'), mediaType }], signal)
        return attachment
      }, (attachment) => {
        if (attachment !== undefined && ctx.agents.get(agent.id) === agent) {
          appendPluginRecord(agent.session, retainedRecord, {
            sessionId: agent.id, operationId: frame.id, capturedAt: frame.capturedAt, attachment,
          })
        } else if (storage.started) {
          throw new Error('The destination Session changed during image storage')
        }
        return undefined
      })
      if (!storage.started) return { status: 'unavailable' }
      if (!committed || !await ctx.sessions.flush(agent.session)) return { status: 'unknown' }
      return { status: 'retained' }
    } catch (_error: unknown) {
      return { status: storage.started ? 'unknown' : 'unavailable' }
    } finally {
      if (prepared === frame) clear()
    }
  }

  const receive = (message: unknown): void => {
    if (active.signal.aborted || send === undefined || typeof message !== 'object' || message === null) return
    const request = message as Record<string, unknown>
    const { type, frameId, requestId } = request
    if (typeof frameId !== 'string' || !frameIdPattern.test(frameId)) return
    if (type === 'aevora-key-frame-cancel') {
      if (prepared?.id === frameId) clear()
      return
    }
    if (type === 'aevora-key-frame-cancel-model') {
      if (modelIntent?.id === frameId) {
        modelIntent.cancellation.abort()
        if (!modelIntent.committing) modelIntent = undefined
      }
      return
    }
    if ((type !== 'aevora-key-frame-prepare' && type !== 'aevora-key-frame-retain'
      && type !== 'aevora-key-frame-prepare-model' && type !== 'aevora-key-frame-send')
      || !Number.isSafeInteger(requestId)) return
    const frame = prepared?.id === frameId ? prepared : undefined
    const model = modelIntent?.id === frameId ? modelIntent : undefined
    const task = (async () => {
      let result: Outcome = { status: 'unavailable' }
      try {
        if (type === 'aevora-key-frame-prepare') result = prepare(frameId, request)
        else if (type === 'aevora-key-frame-retain' && frame !== undefined) result = await retain(frame, request)
        else if (type === 'aevora-key-frame-prepare-model') result = prepareModel(frameId, request)
        else if (type === 'aevora-key-frame-send' && model !== undefined) result = await submit(model)
      } finally {
        if (process.connected) send({ type: 'aevora-key-frame-result', requestId, ...result }, () => {
          // The parent reports unknown when its retain request cannot be acknowledged.
        })
      }
    })().catch((_error: unknown) => {
      // A failed prepare returns unavailable via the reply above.
    })
    tasks.add(task)
    void task.finally(() => { tasks.delete(task) })
  }

  const disconnect = (): void => { active.abort(); clear(); modelIntent = undefined }
  if (process.connected && send !== undefined) {
    process.on('message', receive)
    process.once('disconnect', disconnect)
  }
  return async () => {
    process.off('message', receive)
    process.off('disconnect', disconnect)
    disconnect()
    await Promise.allSettled(tasks)
    await registered.dispose()
  }
}
