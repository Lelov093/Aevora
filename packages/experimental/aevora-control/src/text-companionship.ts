/** Private Desktop IPC for selected-window observations and independently approved questions. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId, type SessionSeq } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import type {} from './observation.ts'
import type { EdgePlaybackItem, EdgePlaybackPosition, EdgePlaybackWatch, PairedEdgePlayback,
  WindowObservationActivity, WindowObservationEvidence, WindowObservationTarget } from './window-observation.ts'
import { playbackComparisonRecords, readWindowObservationEvent, type WindowObservationContextGrant } from './window-observation-context.ts'

const maxTextLength = 4096
const maxRecordBytes = 4 * maxTextLength + 512
const activityIdSchema = z.uuid()
const windowIdentity = { hwnd: z.string().regex(/^-?\d{1,20}$/u), pid: z.number().int().positive() }
const tabIdentity = { windowId: z.number().int().nonnegative(), tabId: z.number().int().nonnegative() }
const edgeRevision = { ...tabIdentity, revision: z.number().int().positive() }
const videoId = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/u)
const requestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('prepare'), sessionId: z.string().regex(/^[^\s/\\]{1,256}$/u) }),
  z.object({ action: z.literal('start'), ...windowIdentity, expiresAt: z.number().int(), edge: z.literal(true).optional() }),
  z.object({ action: z.literal('sample'), ...windowIdentity, capturedAt: z.number().int().nonnegative(), text: z.string().trim()
    .min(1).max(maxTextLength).refine(value => !/[\p{C}\p{Zl}\p{Zp}]/u.test(value.replace(/[\r\n\t]/gu, ''))) }),
  z.object({ action: z.literal('edge-pair'), ...tabIdentity }),
  z.object({ action: z.literal('edge-playback'), ...edgeRevision, videoId: videoId.optional() }),
  z.object({ action: z.literal('edge-fragment'), ...edgeRevision, videoId, capturedAt: z.number().int().nonnegative(),
    startMs: z.number().int().nonnegative(), endMs: z.number().int().positive() }),
  z.object({ action: z.literal('prepare-question'), question: z.string().trim().min(1).max(512)
    .refine(value => !/[\p{C}\p{Zl}\p{Zp}]/u.test(value.replaceAll('\n', ''))) }),
  z.object({ action: z.literal('send-question') }),
])
type Request = z.infer<typeof requestSchema>
type Result = { readonly status: 'ready'; readonly title: string; readonly model?: string; readonly evidence?: string }
  | { readonly status: 'accepted' | 'unavailable' | 'unknown'; readonly comparisonReady?: boolean }

interface ReservedSession {
  readonly id: string
  readonly agent: Agent
  readonly expiresAt: number
}

interface Sample {
  readonly evidence: WindowObservationEvidence
  readonly receipt: PromiseWithResolvers<boolean>
  read: boolean
}

interface Companionship {
  readonly id: string
  readonly agent: Agent
  readonly target: WindowObservationTarget
  readonly lifetime: AbortController
  readonly signal: AbortSignal
  readonly expiresAt: number
  readonly mode: 'text' | 'edge'
  activity?: WindowObservationActivity
  edge?: EdgeCompanionship
  sample?: Sample
  paused: boolean
}

interface EdgeCompanionship {
  readonly tab: PairedEdgePlayback['tab']
  readonly watch: EdgePlaybackWatch
  replace(revision: number, id: string | undefined): boolean
  item(): EdgePlaybackItem | undefined
  position: EdgePlaybackPosition | undefined
  readonly retainedVideos: Set<string>
}

interface Question {
  readonly companionship: Companionship
  readonly selection: Readonly<ModelSelection>
  readonly message: UserMessage
  readonly recordSeqs: readonly SessionSeq[]
  readonly kind: WindowObservationContextGrant['kind']
  readonly cancellation: AbortController
  readonly expiresAt: number
  sent: boolean
  turn?: number
  timer?: ReturnType<typeof setTimeout>
  releaseTools?: () => void
}

function sameModel(actual: Readonly<ModelSelection> | undefined, approved: Readonly<ModelSelection>): boolean {
  return actual?.provider === approved.provider && actual.model === approved.model && actual.reasoningEffort === approved.reasoningEffort
}

function canAsk(agent: Agent): boolean {
  return agent.status === 'idle' && agent.inbox.nextTurn.length === 0 && agent.inbox.nextStep.length === 0
}

/**
 * Attach one Desktop observation receiver to the original Session services.
 * @param ctx - Control plugin scope with live Agents and the observation projection.
 * @returns A disposer that revokes this receiver and drains its IPC requests.
 */
export function installTextCompanionship(ctx: Context): () => Promise<void> {
  const send = process.send?.bind(process)
  const tasks = new Set<Promise<void>>()
  const submitted = new Map<UserMessage['id'], Question>()
  let reservation: ReservedSession | undefined
  let current: Companionship | undefined
  let question: Question | undefined
  let closed = false

  function live(companionship: Companionship): boolean {
    return current === companionship && !companionship.signal.aborted && Date.now() < companionship.expiresAt
      && ctx.agents.get(companionship.agent.id) === companionship.agent
  }
  function currentQuestion(intent: Question): boolean {
    return question === intent && !intent.cancellation.signal.aborted && Date.now() < intent.expiresAt
      && live(intent.companionship) && sameModel(intent.companionship.agent.model.current(), intent.selection)
  }
  function cancelQuestion(): void {
    const intent = question
    question = undefined
    if (intent === undefined) return
    clearTimeout(intent.timer)
    intent.cancellation.abort()
    if (!intent.sent) return
    const { agent } = intent.companionship
    if (!agent.inbox.remove(intent.message.id) && intent.turn !== undefined
      && ctx.agents.get(agent.id) === agent && agent.status === 'running') agent.cancel({ kind: 'user' }, { keepInbox: true })
  }
  function finishQuestion(intent: Question): void {
    if (question === intent) question = undefined
    submitted.delete(intent.message.id)
    clearTimeout(intent.timer)
    intent.releaseTools?.()
    delete intent.releaseTools
    intent.cancellation.abort()
  }
  function pause(companionship: Companionship): void {
    if (companionship.paused) return
    companionship.paused = true
    cancelQuestion()
    companionship.activity?.stop()
    companionship.edge?.watch.stop()
    companionship.sample?.receipt.resolve(false)
  }
  function stop(): void {
    reservation = undefined
    cancelQuestion()
    const previous = current
    current = undefined
    if (previous === undefined) return
    previous.lifetime.abort()
    previous.activity?.stop()
    previous.edge?.watch.stop()
    previous.sample?.receipt.resolve(false)
  }
  const title = (agent: Agent): string => ctx.get('sessionTitle')?.get(agent.session)?.title.trim() || agent.id

  const offEvents = ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/end') {
      for (const intent of submitted.values()) {
        if (intent.companionship.agent.session === session && intent.turn === event.data.turn) finishQuestion(intent)
      }
    }
    const run = current
    const staged = run?.sample
    if (run?.agent.session !== session || staged === undefined) return
    const record = readWindowObservationEvent(event)
    if (record === undefined || record.sessionId !== session.id || record.capturedAt !== staged.evidence.capturedAt) return
    const edge = staged.evidence.edge
    if (record.source === 'window-text' && record.activityId === run.activity?.activityId) staged.receipt.resolve(true)
    if (record.source === 'edge-playback' && edge !== undefined && record.playback.watchId === run.edge?.position?.watchId
      && record.playback.revision === edge.item.revision && record.playback.videoId === edge.item.videoId
      && record.playback.startMs === edge.startMs && record.playback.endMs === edge.endMs) {
      run.edge.retainedVideos.add(record.playback.videoId)
      staged.receipt.resolve(true)
    }
  })
  const offClaim = ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
    const intent = submitted.get(message.id)
    if (intent?.companionship.agent === agent) intent.turn = turn
  })
  const offPreStep = ctx.on('agent/pre-step', async ({ agent, messages, modelSelection, turn, signal }, next) => {
    const intent = messages.map(message => submitted.get(message.id)).find(item => item?.companionship.agent === agent)
    if (intent === undefined) return next()
    const decision = await next()
    if (decision.kind === 'reject') return decision
    if (currentQuestion(intent) && intent.turn === turn && sameModel(modelSelection, intent.selection) && messages.length === 1
      && decision.messages.some(message => message.id === intent.message.id) && ctx.aevoraWindowObservation.authorize(agent.session, {
      ...intent.selection, kind: intent.kind, recordSeqs: intent.recordSeqs, signal: intent.cancellation.signal, turnSignal: signal,
      expiresAt: intent.expiresAt, maxContextBytes: 2 * maxRecordBytes,
    })) return decision
    const remaining = decision.messages.filter(message => message.id !== intent.message.id)
    return remaining.length === 0 ? { kind: 'reject' } : { ...decision, messages: remaining }
  })
  const offRetry = ctx.on('agent/request-error', ({ agent, turn }, next) => {
    if (question?.companionship.agent === agent && question.turn === turn) return Promise.resolve(undefined)
    return next()
  })

  function prepare(activityId: string, sessionId: string): Result {
    const agent = ctx.agents.get(SessionId(sessionId))
    if (agent === undefined || agent.session.header.origin === 'subagent') return { status: 'unavailable' }
    stop()
    reservation = { id: activityId, agent, expiresAt: Date.now() + 60_000 }
    return { status: 'ready', title: title(agent) }
  }

  function start(activityId: string, request: Extract<Request, { action: 'start' }>): Result {
    const pending = reservation
    const owner = ctx.get('aevoraObservation')
    const remaining = request.expiresAt - Date.now()
    if (pending?.id !== activityId || owner === undefined || ctx.agents.get(pending.agent.id) !== pending.agent
      || Date.now() >= pending.expiresAt || remaining <= 0 || remaining > 2_147_483_647) return { status: 'unavailable' }
    reservation = undefined
    const window = { hwnd: BigInt(request.hwnd), pid: request.pid }
    const target = { session: pending.agent.session, window }
    const lifetime = new AbortController()
    const signal = AbortSignal.any([lifetime.signal, owner.signal, AbortSignal.timeout(remaining)])
    const run: Companionship = { id: activityId, agent: pending.agent, target, lifetime, signal, expiresAt: request.expiresAt,
      mode: request.edge === true ? 'edge' : 'text', paused: false }
    current = run
    signal.addEventListener('abort', () => { if (current === run) stop() }, { once: true })
    if (run.mode === 'edge') return { status: 'accepted' }
    const activity = owner.windowObservations.start({ ...target, signal, expiresAt: request.expiresAt, maxRecordBytes,
      currentTarget: () => live(run) && !run.paused ? target : undefined,
      read: () => Promise.resolve(readStaged(run)),
    })
    if (activity === undefined) { stop(); return { status: 'unavailable' } }
    run.activity = activity
    activity.signal.addEventListener('abort', () => { if (current === run && !run.paused) pause(run) }, { once: true })
    return { status: 'accepted' }
  }

  function readStaged(run: Companionship, item?: EdgePlaybackItem) {
    const staged = run.sample
    if (staged === undefined || staged.read || staged.evidence.edge?.item !== item) return undefined
    staged.read = true
    return staged.evidence
  }

  function pairEdge(run: Companionship, { windowId, tabId }: Extract<Request, { action: 'edge-pair' }>): Result {
    const owner = ctx.get('aevoraObservation')
    if (owner === undefined || run.mode !== 'edge' || run.paused || run.edge !== undefined) return { status: 'unavailable' }
    const tab = { windowId, tabId }
    const listeners = new Set<() => void>()
    let playback: { readonly item: EdgePlaybackItem; readonly cancellation: AbortController } | undefined
    let revision = 0
    const source: PairedEdgePlayback = { tab, window: run.target.window, signal: run.signal,
      current: () => playback?.item,
      subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    }
    const watch = owner.windowObservations.startEdgeWatch({ ...run.target, source, signal: run.signal,
      expiresAt: run.expiresAt, maxRecordBytes, currentTarget: () => live(run) && !run.paused ? run.target : undefined,
      read: (_window, item) => {
        const evidence = readStaged(run, item)
        return Promise.resolve(evidence?.edge === undefined ? undefined : { ...evidence, edge: evidence.edge })
      },
    })
    if (watch === undefined) return { status: 'unavailable' }
    run.edge = { tab, watch, position: undefined, retainedVideos: new Set(), item: () => source.current(),
      replace(next, id) {
        if (next <= revision || watch.signal.aborted) return false
        const old = playback
        revision = next
        const cancellation = new AbortController()
        playback = id === undefined ? undefined : { cancellation,
          item: { videoId: id, revision, signal: cancellation.signal, audioChunks: 0 },
        }
        old?.cancellation.abort()
        run.sample?.receipt.resolve(false)
        delete run.sample
        for (const listener of listeners) listener()
        return !watch.signal.aborted
      },
    }
    watch.signal.addEventListener('abort', () => { if (current === run) pause(run) }, { once: true })
    return { status: 'accepted' }
  }

  function replaceEdge(run: Companionship, request: Extract<Request, { action: 'edge-playback' }>): Result {
    const { edge } = run
    if (run.paused || edge === undefined || edge.tab.windowId !== request.windowId || edge.tab.tabId !== request.tabId
      || !edge.replace(request.revision, request.videoId)) return { status: 'unavailable' }
    edge.position = ctx.aevoraWindowObservation.read(run.agent.session)?.active?.playback
    return { status: 'accepted' }
  }

  async function fragment(run: Companionship, request: Extract<Request, { action: 'edge-fragment' }>): Promise<Result> {
    const { edge } = run
    const item = edge?.item()
    if (run.paused || edge === undefined || item === undefined || item.signal.aborted || edge.tab.windowId !== request.windowId
      || edge.tab.tabId !== request.tabId || item.revision !== request.revision || item.videoId !== request.videoId
      || edge.retainedVideos.size >= 2 || edge.retainedVideos.has(item.videoId) || request.capturedAt > Date.now()
      || request.endMs <= request.startMs) {
      return { status: 'unavailable' }
    }
    const { startMs, endMs, capturedAt } = request
    const retained = await submitSample(run, { window: run.target.window, capturedAt,
      summary: `抖音播放标识 ${item.videoId}，片段 ${startMs}–${endMs} 毫秒。`,
      edge: { item, tab: edge.tab, modality: 'playback-metadata', startMs, endMs },
    }, () => edge.watch.requestSample())
    if (!retained) return { status: 'unavailable' }
    const view = ctx.aevoraWindowObservation.read(run.agent.session)
    const comparisonReady = view !== undefined && edge.position !== undefined
      && playbackComparisonRecords(view.recent, edge.position) !== undefined
    return { status: 'accepted', comparisonReady }
  }

  async function sample(run: Companionship, request: Extract<Request, { action: 'sample' }>): Promise<Result> {
    const { activity } = run
    if (run.paused || activity === undefined || request.capturedAt > Date.now()
      || request.hwnd !== run.target.window.hwnd.toString() || request.pid !== run.target.window.pid) return { status: 'unavailable' }
    const retained = await submitSample(run, { window: run.target.window, capturedAt: request.capturedAt, summary: request.text },
      () => activity.requestSample())
    return { status: retained ? 'accepted' : 'unavailable' }
  }

  async function submitSample(run: Companionship, evidence: WindowObservationEvidence, requestSample: () => boolean): Promise<boolean> {
    if (run.sample !== undefined) return false
    const staged: Sample = { evidence, receipt: Promise.withResolvers<boolean>(), read: false }
    run.sample = staged
    try {
      return requestSample() && await staged.receipt.promise
    } finally { if (run.sample === staged) delete run.sample }
  }

  function prepareQuestion(run: Companionship, text: string): Result {
    const { agent, activity } = run
    const selected = agent.model.current()
    if (question?.sent === true || selected === undefined || !canAsk(agent)) return { status: 'unavailable' }
    const view = ctx.aevoraWindowObservation.read(agent.session)
    const position = run.edge?.position
    const records = run.mode === 'edge'
      ? (run.paused && position !== undefined && view !== undefined ? playbackComparisonRecords(view.recent, position) : undefined)
      : view?.recent.filter(record => record.activityId === activity?.activityId).slice(0, run.paused ? 1 : 2).reverse()
    if (records === undefined || records.length === 0) return { status: 'unavailable' }
    cancelQuestion()
    const cancellation = new AbortController()
    question = {
      companionship: run, selection: { ...selected }, recordSeqs: records.map(record => record.seq), cancellation,
      kind: run.paused ? 'history' : 'current', expiresAt: Math.min(run.expiresAt, Date.now() + 60_000), sent: false,
      message: createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }),
    }
    return { status: 'ready', title: title(agent), model: [selected.provider, selected.model, selected.reasoningEffort].filter(Boolean).join(' / '),
      evidence: records.map(record => `${new Date(record.capturedAt).toISOString()}\n${record.summary}`).join('\n\n'),
    }
  }

  function sendQuestion(run: Companionship): Result {
    const intent = question
    const { agent } = run
    if (intent?.companionship !== run || intent.sent || !currentQuestion(intent) || !canAsk(agent)) {
      return { status: 'unavailable' }
    }
    intent.sent = true
    intent.releaseTools = agent.ctx.tools.restrict({ allow: [] })
    submitted.set(intent.message.id, intent)
    intent.timer = setTimeout(() => { if (question === intent) cancelQuestion() }, Math.max(0, intent.expiresAt - Date.now()))
    intent.timer.unref()
    try {
      agent.followup(intent.message)
      const finish = (): void => {
        finishQuestion(intent)
        tasks.delete(settling)
      }
      const settling = agent.whenIdle().then(finish, finish)
      tasks.add(settling)
      return { status: 'accepted' }
    } catch (_error: unknown) {
      cancelQuestion()
      finishQuestion(intent)
      return { status: 'unknown' }
    }
  }

  async function receive(activityId: string, request: Request): Promise<Result> {
    if (ctx.get('aevoraObservation') === undefined) return { status: 'unavailable' }
    if (request.action === 'prepare') return prepare(activityId, request.sessionId)
    if (request.action === 'start') return start(activityId, request)
    const run = current
    if (run?.id !== activityId || !live(run)) return { status: 'unavailable' }
    if (request.action === 'sample') return sample(run, request)
    if (request.action === 'edge-pair') return pairEdge(run, request)
    if (request.action === 'edge-playback') return replaceEdge(run, request)
    if (request.action === 'edge-fragment') return fragment(run, request)
    if (request.action === 'prepare-question') return prepareQuestion(run, request.question)
    return sendQuestion(run)
  }

  const onMessage = (raw: unknown): void => {
    if (closed || send === undefined || typeof raw !== 'object' || raw === null || !('type' in raw)) return
    if (raw.type !== 'aevora-text-companion' && raw.type !== 'aevora-text-companion-release') return
    const { activityId, action, requestId } = raw as Record<string, unknown>
    const id = activityIdSchema.safeParse(activityId).data
    if (id === undefined) return
    if (raw.type === 'aevora-text-companion-release') {
      if (action === 'stop' && (reservation?.id === id || current?.id === id)) stop()
      else if (current?.id === id) {
        if (action === 'pause') pause(current)
        if (action === 'cancel-question') cancelQuestion()
      }
      return
    }
    if (!Number.isSafeInteger(requestId)) return
    const request = requestSchema.safeParse(raw).data
    const task = (request === undefined ? Promise.resolve({ status: 'unavailable' } as const) : receive(id, request))
      .catch((_error: unknown) => ({ status: 'unavailable' } as const)).then((result) => {
        if (process.connected) send({ type: 'aevora-text-companion-result', requestId, ...result }, () => {
          // The Desktop owns the deadline and releases this selection if acknowledgement is lost.
        })
      }).finally(() => { tasks.delete(task) })
    tasks.add(task)
  }
  if (process.connected && send !== undefined) {
    process.on('message', onMessage)
    process.once('disconnect', stop)
  }
  return async () => {
    closed = true
    process.off('message', onMessage)
    process.off('disconnect', stop)
    stop()
    await Promise.allSettled(tasks)
    offPreStep()
    offClaim()
    offRetry()
    offEvents()
  }
}
