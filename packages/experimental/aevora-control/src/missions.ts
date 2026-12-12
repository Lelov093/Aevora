/** Private workspace task cards with a native, manually advanced goal in the original Session. */
import { createHash, randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-goal'
import { appendPluginRecord, pluginRecordOf, SessionId } from '@deepseek-ai/dsh-session'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { missionRunner } from './mission-run.ts'
import type { Mission, MissionChange, MissionDirectory, MissionReply, MissionStep } from './mission-types.ts'

const line = z.string().trim().min(1).max(1500)
const notes = z.object({ progress: z.string().trim().max(2000), dependencies: z.string().trim().max(2000), next: line })
const brief = z.object({ instruction: line, tokens: z.int().min(256).max(8192), seconds: z.int().min(5).max(600) })
const plan = notes.extend({ title: z.string().trim().min(1).max(40).regex(/^[^\r\n]+$/u), criteria: line,
  sources: z.array(line).min(1).max(32), organize: brief, review: brief })
const step = z.object({
  role: z.enum(['organize', 'review']), id: z.string().min(1),
  state: z.enum(['ready', 'running', 'done', 'cancelled', 'failed', 'timeout', 'limit', 'invalid', 'unknown']),
  requestSeq: z.int().nonnegative().nullable(), findings: z.array(z.object({ source: z.int().positive(), text: line })),
})
const stored: z.ZodType<Mission> = z.object({
  sessionId: z.string().min(1).transform(SessionId), id: z.string().min(1), revision: z.int().positive(),
  phase: z.enum(['open', 'paused', 'cancelled', 'completed']), plan, steps: z.array(step).length(2),
}).refine(row => row.steps[0]?.role === 'organize' && row.steps[1]?.role === 'review' && row.steps[0].id !== row.steps[1].id
  && row.steps.every(item => item.state === 'done'
    ? item.findings.length === row.plan.sources.length && item.findings.every((v, i) => v.source === i + 1)
    : !item.findings.length))

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Owner-only controls for the current Profile. */
    aevoraMissions: {
      list(): MissionDirectory
      read(id: SessionId): Mission | null
      change(change: MissionChange): Promise<MissionReply>
    }
  }
}

type Work = { owner: SessionId; id: string; stop: AbortController; done: Promise<void> }
function reply(kind: MissionReply['kind'], task: Mission | null = null): MissionReply { return { kind, task } }

/**
 * @param ctx - Injected Profile services and native goal and delegation runtimes.
 */
export async function installMissions(ctx: Context) {
  const key = createHash('sha256').update(ctx.profileContext.dir).digest('hex')
  const domain = await ctx.storageDomain.open(defineDomain({
    name: 'aevora_missions_' + key, version: 1, tables: { tasks: domainTable<SessionId, Mission>(stored) },
  }))
  const tasks = domain.table('tasks')
  const active = new Map<string, Work>()
  const run = missionRunner(ctx)
  const registry = ctx.workspaceRegistry
  let closing = false
  let writes = Promise.resolve()
  function serialize<T>(write: () => Promise<T>) {
    const next = writes.then(write)
    writes = next.then(() => {}, () => {})
    return next
  }
  function accessible(id: SessionId) {
    return !closing && !registry.archivedSessionIds.includes(id) && registry.list().some(w => w.sessionIds.includes(id))
  }
  function read(id: SessionId) {
    const task = tasks.get(id)
    if (!task || task.sessionId !== id || !accessible(id)) return null
    if (!task.steps.some(s => s.state === 'running' && !active.has(s.id))) return task
    return { ...task, steps: task.steps.map((s): MissionStep => s.state === 'running' && !active.has(s.id)
      ? { ...s, state: 'unknown' } : s) }
  }
  function owns(agent: Agent, task: Mission) {
    const session = agent.session
    if (ctx.agents.get(task.sessionId) !== agent || session.id !== task.sessionId || session.header.origin === 'subagent'
      || !accessible(session.id)) return false
    const goal = ctx.goals.get(agent)
    if (!goal || goal.id !== task.id || goal.phase !== 'paused' || goal.revision !== 2) return false
    return session.snapshotEvents().some(event => {
      const record = pluginRecordOf(event)
      if (!session.isOwnSeq(event.seq) || record?.type !== 'plugin:aevora-control/mission') return false
      const marker = z.object({ id: z.string(), sessionId: z.string() }).safeParse(record.data).data
      return marker?.id === task.id && marker.sessionId === session.id
    })
  }
  const busy = (agent: Agent) => agent.status !== 'idle' || !!agent.inbox.nextTurn.length || !!agent.inbox.nextStep.length
  async function save(task: Mission) {
    const next = { ...task, revision: task.revision + 1 }
    await tasks.put(task.sessionId, next)
    return next
  }
  function stop(id: SessionId) {
    for (const work of active.values()) if (work.owner === id) work.stop.abort()
  }
  ctx.on('goal/changed', ({ agent }) => stop(agent.session.id))
  ctx.on('agent/disposed', ({ agent }) => stop(agent.session.id))
  ctx.on('agent/status', ({ agent, status }) => { if (status === 'running') stop(agent.session.id) })
  ctx.effect(() => async () => {
    closing = true
    await writes
    for (const work of active.values()) work.stop.abort()
    await Promise.allSettled([...active.values()].map(work => work.done))
    await writes
    await domain.close()
  }, 'aevora-control: settle selected-material tasks')

  // A persisted reservation without its original process cannot be retried safely.
  for (const [id, task] of tasks.entries()) {
    if (task.sessionId !== id) throw Error('Task stored under another Session')
    if (task.steps.some(s => s.state === 'running')) await save({ ...task, phase: 'paused',
      steps: task.steps.map(s => s.state === 'running' ? { ...s, state: 'unknown' } : s) })
  }

  async function settle(agent: Agent, task: Mission, item: MissionStep, controller: AbortController) {
    const current = () => !controller.signal.aborted && owns(agent, task) && !busy(agent)
    const result = await run(agent, task, item, controller.signal, current)
    await serialize(async () => {
      const row = tasks.get(task.sessionId)
      if (!row || row.id !== task.id || !row.steps.some(s => s.id === item.id && s.state === 'running')) return
      let settled: MissionStep = !current() || row.phase !== 'open'
        ? { ...result, state: 'cancelled', findings: [] } : result
      try {
        appendPluginRecord(agent.session, 'plugin:aevora-control/mission-result', { id: row.id, step: settled })
        if (!await ctx.sessions.flush(agent.session)) settled = { ...settled, state: 'unknown', findings: [] }
      } catch (error) {
        ctx.logger.warn('Task result storage failed (%s)', error instanceof Error ? error.name : 'unknown')
        settled = { ...settled, state: 'unknown', findings: [] }
      }
      await save({ ...row, steps: row.steps.map(s => s.id === settled.id ? settled : s) })
    })
  }
  function launch(agent: Agent, task: Mission, item: MissionStep) {
    const controller = new AbortController()
    const done = settle(agent, task, item, controller).catch(error => {
      ctx.logger.warn('Task requires reconciliation (%s)', error instanceof Error ? error.name : 'unknown')
    }).finally(() => active.delete(item.id))
    active.set(item.id, { owner: task.sessionId, id: item.id, stop: controller, done })
  }

  async function create(change: Extract<MissionChange, { action: 'create' }>) {
    const input = plan.safeParse(change.plan).data
    const workspace = registry.list().find(w => w.id === change.workspace)
    if (!input || !workspace || await workspace.status() !== 'ok') return reply('invalid')
    const { sessionId } = await ctx.sessionController.create({ workspaceId: workspace.id })
    const agent = ctx.agents.get(sessionId)
    if (!agent || !accessible(sessionId) || busy(agent) || ctx.goals.get(agent) || tasks.get(sessionId)) return reply('unavailable')
    await ctx.sessionController.rename({ sessionId, title: input.title })
    if (busy(agent) || !accessible(sessionId)) return reply('unavailable')
    // Leave no interval for the goal-round driver to enqueue an autonomous turn.
    const goal = ctx.goals.create(agent, { objective: input.title, maxGoalRounds: 1 })
    ctx.goals.pause(agent, goal)
    const fresh = (role: MissionStep['role']): MissionStep => ({
      role, id: 'mission-' + randomUUID(), state: 'ready', findings: [], requestSeq: null,
    })
    const task: Mission = { sessionId, id: goal.id, plan: input, phase: 'open', revision: 0,
      steps: [fresh('organize'), fresh('review')] }
    appendPluginRecord(agent.session, 'plugin:aevora-control/mission', { sessionId, id: goal.id, title: input.title })
    if (!await ctx.sessions.flush(agent.session) || !owns(agent, task)) return reply('uncertain')
    return reply('ok', await save(task))
  }

  async function update(change: MissionChange, pending: Work[]): Promise<MissionReply> {
    if (closing) return reply('unavailable')
    if (change.action === 'create') return create(change)
    const task = read(change.sessionId)
    if (!task || task.id !== change.id || task.revision !== change.revision || task.phase === 'cancelled' || task.phase === 'completed')
      return reply('conflict', task)
    const action = change.action
    if (action === 'notes') {
      const next = notes.safeParse(change.notes).data
      if (!next) return reply('invalid', task)
      return reply('ok', await save({ ...task, plan: { ...task.plan, ...next } }))
    }
    const selected = task.steps.filter(s => change.step === 'both' || s.role === change.step)
    if (action === 'stop' || action === 'pause' || action === 'cancel') {
      const targets = action === 'stop' ? selected : task.steps
      for (const item of targets) {
        const work = active.get(item.id)
        if (work) { pending.push(work); work.stop.abort() }
      }
      if (action === 'stop') return reply(pending.length ? 'ok' : 'conflict', task)
    }
    const resolved = await ctx.sessionController.resolveAgent(task.sessionId)
    if (!('agent' in resolved)) return reply('unavailable', task)
    const { agent } = resolved
    if (!owns(agent, task)) return reply('conflict', task)
    if (action === 'start') {
      if (task.phase !== 'open' || busy(agent) || !agent.model.current() || !selected.length || selected.some(s => s.state !== 'ready'))
        return reply('conflict', task)
      const next = await save({ ...task, steps: task.steps.map(s => selected.includes(s) ? { ...s, state: 'running' } : s) })
      for (const item of selected) launch(agent, next, item)
      return reply('ok', next)
    }
    if (action === 'complete' || action === 'cancel') {
      if (action === 'complete' && (task.phase !== 'open' || task.steps.some(s => s.state === 'running' || s.state === 'unknown')
        || !task.steps.some(s => s.state === 'done'))) return reply('invalid', task)
      const goal = ctx.goals.get(agent)!
      if (action === 'complete') ctx.goals.complete(agent, goal)
      else ctx.goals.clear(agent, goal)
      if (!await ctx.sessions.flush(agent.session)) return reply('uncertain')
    }
    if (action === 'resume' && task.phase !== 'paused' || action === 'pause' && task.phase !== 'open') return reply('invalid', task)
    return reply('ok', await save({ ...task, phase: action === 'resume' ? 'open' : action === 'pause' ? 'paused'
      : action === 'cancel' ? 'cancelled' : 'completed' }))
  }

  ctx.provide('aevoraMissions', {
    list() {
      return {
        workspaces: registry.list().map(w => ({ id: w.id, title: w.title })),
        tasks: [...tasks.entries()].flatMap(([id, row]) => read(id)
          ? [{ sessionId: id, id: row.id, title: row.plan.title, phase: row.phase }] : []),
      }
    },
    read,
    async change(change) {
      const pending: Work[] = []
      try {
        const result = await serialize(() => update(change, pending))
        if (!pending.length) return result
        await Promise.all(pending.map(w => w.done))
        const task = read(pending[0]!.owner)
        return reply(!task || task.steps.some(s => pending.some(w => s.id === w.id)
          && (s.state === 'running' || s.state === 'unknown')) ? 'uncertain' : result.kind, task)
      } catch (error) {
        ctx.logger.warn('Check saved task before proceeding (%s)', error instanceof Error ? error.name : 'unknown')
        return reply('uncertain')
      }
    },
  })
}
