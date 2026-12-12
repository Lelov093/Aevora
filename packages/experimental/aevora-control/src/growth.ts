/** Profile state shared by the original experience command and the owner's growth page. */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import type { GrowthChange, GrowthOutcome, GrowthRecord, GrowthResult, GrowthSnapshot, GrowthVersion } from './growth-types.ts'
import { researchExperience as research } from './research-experience.ts'
import type { WorkMethodDraft } from './work-method.ts'

const rating = z.enum(['better', 'same', 'worse', 'insufficient', 'missed', 'misapplied', 'corrected'])
const record = z.strictObject({
  at: z.int().nonnegative(),
  kind: z.enum(['adopt', 'pause', 'rate', 'included', 'unmatched', 'exception', 'unconfirmed']),
  rating: rating.optional(), note: z.string().optional(),
  sessionId: z.string().transform(SessionId).optional(), turn: z.int().nonnegative().optional(),
})

/** Existing adoption records have no history. A null decision leaves the version a candidate. */
export const growthDecision = z.strictObject({
  version: z.int().positive(), enabled: z.boolean().nullable(), history: z.array(record).optional(),
})
/** Accepts existing decisions with no history. */
export type GrowthDecision = z.infer<typeof growthDecision>
type Method = Pick<GrowthVersion, 'method' | 'version'>
/** One reservation bound to a version and invalidated by a later pause. */
export type GrowthTrial = Method & { token: string; generation: number; workspace: boolean }
type Decisions = KvTable<string, GrowthDecision>
type Drafts = KvTable<string, WorkMethodDraft>

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Available while the experience command and its Profile store are mounted. */
    aevoraGrowth: Pick<ReturnType<typeof createGrowth>, 'read' | 'change'>
  }
}

function key({ method, version }: Method) {
  return method === 'research' ? research.name : 'work:' + version
}

/**
 * @param ctx - The Profile that owns command registration and session access.
 * @param decisions - Durable adoption and evidence stored together for each method.
 * @param drafts - Current draft and previous revisions kept when learning replaces one.
 * @param lifetime - Cancels new work before the domain closes.
 * @returns The shared read and change operations, plus the request producer's trial lifecycle.
 */
export function createGrowth(ctx: Context, decisions: Decisions, drafts: Drafts, lifetime: AbortSignal) {
  const trials = new Map<SessionId, GrowthTrial>()
  const technical = { method: 'research', version: research.version } as const
  const work = () => drafts.get('draft')
  let generation = 0
  let unsavedTrial = false
  let pending = Promise.resolve()
  function serialized<T>(run: () => Promise<T>): Promise<T> {
    const result = pending.then(run)
    pending = result.then(() => {}, () => {})
    return result
  }
  const current = (target: Method) => target.method === 'research'
    ? target.version === research.version : target.version === work()?.version
  function saved(target: Method) {
    const row = decisions.get(key(target))
    return row?.version === target.version ? row : undefined
  }
  const adopted = () => saved(technical)?.enabled
  const valid = (trial: GrowthTrial) => current(trial) && (trial.method !== 'research' || trial.generation === generation)
  function workspaceChats() {
    const registry = ctx.get('workspaceRegistry')
    const archived = new Set(registry?.archivedSessionIds)
    return new Set(registry?.list().flatMap(w => w.sessionIds.filter(id => !archived.has(id)
      && !id.startsWith('session-aevora-companion-') && ctx.get('sessions')?.get(id)?.header.origin !== 'subagent')))
  }
  function version(target: Method) {
    const decision = saved(target)
    const history = decision?.history ?? []
    return { ...target, history, revision: history.length }
  }
  function read(): GrowthSnapshot {
    const sessions = workspaceChats()
    const methods: GrowthVersion[] = [{
      ...version(technical), title: research.title, scope: research.scope, exceptions: research.exceptions,
      steps: research.body.split('\n'),
      origin: null, status: adopted() === true ? 'adopted' : adopted() === false ? 'paused' : 'candidate',
    }]
    const latest = work()
    if (latest) {
      const older = [...drafts.entries()].map(([, draft]) => draft).filter(d => d.version < latest.version)
      for (const draft of [latest, ...older.sort((a, b) => b.version - a.version)]) {
        methods.push({ ...version({ method: 'work', version: draft.version }),
          status: draft === latest ? 'candidate' : 'previous', title: draft.title, scope: draft.appliesWhen,
          exceptions: draft.skipsWhen, steps: draft.steps,
          origin: { sessionId: draft.sessionId, request: draft.requestSeq, evidence: draft.evidence } })
      }
    }
    return { methods, unsavedTrial, sessions: [...sessions], trials: [...trials].flatMap(([sessionId, trial]) =>
      sessions.has(sessionId) && valid(trial)
        ? [{ sessionId, method: trial.method, version: trial.version, token: trial.token }] : []) }
  }

  async function append(target: Method, entry: GrowthRecord) {
    const old = saved(target)
    const enabled = entry.kind === 'adopt' ? true : entry.kind === 'pause' ? false : old?.enabled ?? null
    await decisions.put(key(target), { version: target.version, enabled, history: [...old?.history ?? [], entry] })
  }
  function reserve(id: SessionId, target: Method, agent: Agent | undefined, workspace: boolean): GrowthResult {
    if (!current(target)) return 'stale'
    if (agent && (agent.status !== 'idle' || agent.inbox.nextTurn.length || agent.inbox.nextStep.length)) return 'busy'
    const reserved = trials.get(id)
    if (reserved && valid(reserved)) return 'busy'
    trials.set(id, { method: target.method, version: target.version, generation, workspace, token: randomUUID() })
    return 'saved'
  }
  async function apply(change: GrowthChange): Promise<GrowthResult> {
    const { action } = change
    if (lifetime.aborted) return 'unavailable'
    if (!current(change) || version(change).revision !== change.revision) return 'stale'
    if (action.kind === 'trial' && change.method === 'research' && adopted() === true) return 'unavailable'
    if (action.kind === 'trial' || action.kind === 'cancel') {
      if (!workspaceChats().has(action.sessionId)) return 'unavailable'
      if (action.kind === 'trial') return reserve(action.sessionId, change, ctx.get('agents')?.get(action.sessionId), true)
      const booked = trials.get(action.sessionId)
      if (!booked || booked.token !== action.token || booked.method !== change.method || !valid(booked)) return 'stale'
      trials.delete(action.sessionId)
      return 'saved'
    }
    const note = action.note.trim()
    if (action.kind !== 'rate' && change.method !== 'research') return 'unavailable'
    await append(change, { kind: action.kind, at: Date.now(), ...(note && { note }),
      ...(action.kind === 'rate' && { rating: action.rating }) })
    if (action.kind === 'pause') {
      generation++
      for (const [id, trial] of trials) if (trial.method === 'research') trials.delete(id)
    }
    return 'saved'
  }
  function save(input: () => GrowthChange, signal: AbortSignal) {
    return serialized(async (): Promise<GrowthResult> => {
      if (signal.aborted) return 'unavailable'
      try { return await apply(input()) } catch (error) {
        ctx.logger.warn('Could not confirm the growth decision (%s)', error instanceof Error ? error.name : 'unknown')
        return 'failed'
      }
    })
  }
  function observe(trial: GrowthTrial, sessionId: SessionId, turn: number, outcome: GrowthOutcome) {
    void serialized(() => append(trial, { kind: outcome, at: Date.now(), sessionId, turn })).catch(error => {
      unsavedTrial = true
      ctx.logger.warn('Could not save the trial outcome (%s)', error instanceof Error ? error.name : 'unknown')
    })
  }
  function replace(draft: WorkMethodDraft) {
    return serialized(async () => {
      lifetime.throwIfAborted()
      const previous = work()
      if (previous) await drafts.put('v' + previous.version, previous)
      await drafts.put('draft', draft)
      for (const [id, trial] of trials) if (trial.method === 'work') trials.delete(id)
    })
  }
  return {
    read, work, adopted, reserve, valid, observe, replace, drain: () => pending,
    change: (input: GrowthChange, signal: AbortSignal) => save(() => input, signal),
    decide: (enabled: boolean, signal: AbortSignal) => save(() => ({ ...technical, revision: version(technical).revision,
      action: { kind: enabled ? 'adopt' : 'pause', note: '' } }), signal),
    take(id: SessionId) {
      const trial = trials.get(id)
      trials.delete(id)
      return trial && valid(trial) && (!trial.workspace || workspaceChats().has(id)) ? trial : undefined
    },
  }
}
