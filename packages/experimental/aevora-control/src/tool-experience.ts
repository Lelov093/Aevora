/** Profile-owned review, trial and adoption of a tool experience. */
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CommandResult } from '@deepseek-ai/dsh-commands'
import { LlmError } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { escapeText, renderSkillContent, type SkillRegistration } from '@deepseek-ai/dsh-skill'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { principalOf } from '@deepseek-ai/dsh-typert-protocol'
import { createGrowth, growthDecision, type GrowthDecision, type GrowthTrial } from './growth.ts'
import type { GrowthOutcome } from './growth-types.ts'
import { researchTrialDecision, researchExperience as candidate } from './research-experience.ts'
import { distillWorkMethod, isDesktopWorkPrompt, workMethodDraft, workMethodInstructions, workMethodTrialDecision, type WorkMethodDraft } from './work-method.ts'

const provider = 'aevora-experience'
const command = 'aevora-experience'
const commandLine = /^\/aevora-experience(?:\s|$)/u
const heading = `Aevora 工具经验 · ${candidate.title}`
const workProvider = 'aevora-shared-work'
const workSkillName = 'aevora-learned-work-method'
const workHeading = 'Aevora 工作方法候选 · '
const invocation = { modelInvocable: false, userInvocable: false }
const skill: SkillRegistration = {
  name: candidate.name, description: candidate.scope, content: candidate.body, source: 'runtime', provider,
  invocation,
}

function workSummary(draft: WorkMethodDraft) {
  return { name: workSkillName, description: draft.appliesWhen, source: 'runtime' as const, provider: workProvider, invocation }
}

/**
 * Mount the experience command, candidate Skills and one-turn request selection.
 * @param ctx - Profile scope with native commands, skills, prompt and storage available.
 */
export async function installToolExperience(ctx: Context): Promise<void> {
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort(), 'Aevora tool experience lifetime')
  const profile = createHash('sha256').update(ctx.profileContext.dir).digest('hex')
  const layout = defineDomain({ name: `aevora_tool_experience_${profile}`, version: 1,
    tables: { decisions: domainTable<string, GrowthDecision>(growthDecision), work_methods: domainTable<string, WorkMethodDraft>(workMethodDraft) } })
  const domain = await ctx.storageDomain.open(layout)
  if (lifetime.signal.aborted) { await domain.close(); return }
  const growth = createGrowth(ctx, domain.table('decisions'), domain.table('work_methods'), lifetime.signal)
  const { work } = growth
  let pending: Promise<CommandResult> | undefined
  ctx.effect(() => async () => {
    lifetime.abort()
    try { await pending; await growth.drain() } finally { await domain.close() }
  }, 'Aevora tool experience storage')
  ctx.provide('aevoraGrowth', { read: growth.read, change: growth.change })
  const active = new WeakMap<Agent, { turn: number; trial: GrowthTrial | undefined; research: boolean;
    work: WorkMethodDraft | undefined; outcome: GrowthOutcome; recorded: boolean }>()
  const assembled = new WeakMap<Agent, ReadonlySet<string>>()
  const retained = new WeakMap<Agent, readonly string[]>()
  const ownedNames = new Set<string>([candidate.name, workSkillName])
  let invalidateWork: (() => void) | undefined
  ctx.effect(() => ctx.skills.register(skill))
  ctx.effect(() => ctx.skills.registerProvider(control => {
    invalidateWork = control.invalidate
    return {
      name: workProvider,
      async list() {
        const draft = work()
        return draft ? [{ ...workSummary(draft), rank: 250, locator: String(draft.version) }] : []
      },
      async get(entry) {
        const draft = work()
        if (!draft || entry.locator !== String(draft.version)) return
        return { ...workSummary(draft), content: workMethodInstructions(draft) }
      },
    }
  }))

  async function learn(agent: Agent, input: string, commandSignal: AbortSignal): Promise<CommandResult> {
    const signal = AbortSignal.any([commandSignal, lifetime.signal])
    try {
      const result = await distillWorkMethod(ctx, agent, input, signal)
      if (result.kind !== 'draft') return result
      signal.throwIfAborted()
      const draft = { ...result.draft, version: (work()?.version ?? 0) + 1 }
      await growth.replace(draft)
      invalidateWork?.()
      return { kind: 'success', text: `已保存工作方法候选「${draft.title}」v${draft.version}，待试用。用 /${command} 查看方法和来源。` }
    } catch (error) {
      if (signal.aborted) return { kind: 'error', text: '本次工作方法提炼已停止。' }
      ctx.logger.warn('Aevora could not confirm the work method draft (%s)', error instanceof Error ? error.name : 'unknown error')
      return { kind: 'error', text: `工作方法候选未获保存确认。请用 /${command} 查看当前候选后再试。` }
    }
  }

  ctx.effect(() => ctx.commands.register({
    name: command, description: '提炼、查看、试用或采用 Aevora 的工具经验',
    input: { hint: 'learn #事件号 #事件号 [--output 上限] | trial work <版本> | trial 1 | adopt 1 | pause 1' },
    handler: async ({ agent, rawInput, signal }) => {
      if (principalOf(ctx.invocation)) return { kind: 'error', text: '请在本人桌面会话中管理工具经验。' }
      const input = rawInput.trim()
      const version = String(candidate.version)
      if (!input) {
        const adoption = growth.adopted()
        const draft = work()
        return { kind: 'success', text: [
          `${candidate.title} v${version} · ${adoption === true ? '已采用' : adoption === false ? '已暂停' : '待确认'}`,
          candidate.scope, '方法', candidate.body, '例外', candidate.exceptions, '来源', 'Aevora 内置的技术资料核验方法。',
          `试用一轮 /${command} trial ${version}　采用 /${command} adopt ${version}　停用 /${command} pause ${version}`,
          ...(draft ? [
            '', `${draft.title} v${draft.version} · 工作方法候选 · 待试用`,
            `适用场景：${draft.appliesWhen}`, `例外：${draft.skipsWhen}`,
            ...draft.steps.map((step, index) => `${index + 1}. ${step}`),
            `来源：会话 ${draft.sessionId} 的 ${draft.evidence.map(seq => '#' + seq).join('、')}`,
            `试用一轮 /${command} trial work ${draft.version}`,
          ] : []),
          `从本会话选定记录提炼一条方法 /${command} learn #事件号 #事件号`,
        ].join('\n') }
      }
      signal.throwIfAborted()
      lifetime.signal.throwIfAborted()
      const workTrial = /^trial work ([1-9]\d*)$/u.exec(input)
      if (input === `trial ${version}` || workTrial) {
        const draft = workTrial && work()
        if (workTrial && (!draft || String(draft.version) !== workTrial[1])) {
          return { kind: 'error', text: `此候选版本不可试用。请用 /${command} 查看当前版本。` }
        }
        const ready = growth.reserve(agent.session.id, draft ? { method: 'work', version: draft.version }
          : { method: 'research', version: candidate.version }, agent, false)
        if (ready !== 'saved') return { kind: 'error', text: '请等本会话空闲并确认没有待执行的试用。' }
        if (draft) return { kind: 'success', text: `已准备试用「${draft.title}」v${draft.version}。本会话下一轮按实际问题判断。` }
        return { kind: 'success', text: `已准备试用「${candidate.title}」v${version}。本会话下一轮按实际问题判断。` }
      }
      if (/^learn(?:\s|$)/u.test(input)) {
        if (pending) return { kind: 'error', text: '已有工作方法正在提炼，请等当前请求完成。' }
        if (agent.status !== 'idle' || agent.inbox.nextTurn.length || agent.inbox.nextStep.length) {
          return { kind: 'error', text: '请等本会话工作完成后再选择记录提炼。' }
        }
        pending = learn(agent, input.slice('learn'.length).trim(), signal)
        try { return await pending } finally { pending = undefined }
      }
      if (input === `adopt ${version}` || input === `pause ${version}`) {
        const enable = input.startsWith('adopt')
        if (await growth.decide(enable, signal) !== 'saved') {
          return { kind: 'error', text: '工具经验设置未获保存确认。请用 /aevora-experience 查看当前状态。' }
        }
        return { kind: 'success', text: `「${candidate.title}」v${version}${enable ? '已采用' : '已停用'}。` }
      }
      return { kind: 'error', text: `请输入 /${command} 查看可用版本和命令。` }
    },
  }))

  ctx.on('agent/pre-step', async ({ messages }, next) => {
    if (messages.some(message => isDesktopWorkPrompt(message) && message.content.length === 1
      && message.content[0]?.type === 'text' && commandLine.test(message.content[0].text.trim()))) {
      throw new LlmError('请在桌面输入框的命令列表选择 /aevora-experience，再填写参数。', 'AEVORA_EXPERIENCE_COMMAND_REQUIRED')
    }
    return next()
  }, { global: true, prepend: true })

  ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
    const owner = isDesktopWorkPrompt(message)
    const prior = active.get(agent)
    const sameTurn = prior?.turn === turn
    const trial = (sameTurn ? prior.trial : undefined) ?? (owner ? growth.take(agent.session.id) : undefined)
    const text = message.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')
    const researchMatch = owner && (trial?.method === 'research' || growth.adopted() === true) && researchTrialDecision(text)
    const draft = owner && trial?.method === 'work' && growth.valid(trial) ? work() : undefined
    const match = draft && workMethodTrialDecision(draft, text)
    const decision = trial?.method === 'work' ? match : researchMatch
    const outcome = decision === 'exception' ? 'exception' : decision === 'match' ? 'unconfirmed' : 'unmatched'
    active.set(agent, { turn, trial, research: researchMatch === 'match', work: match === 'match' ? draft : undefined,
      outcome, recorded: sameTurn && prior.recorded })
  }, { global: true })
  ctx.on('agent/request-dispatch', ({ agent, request, turn }) => {
    const state = active.get(agent)
    if (!state?.trial || state.turn !== turn || state.recorded) return
    state.recorded = true
    const marker = state.trial.method === 'research' ? heading : workHeading
    const included = request.messages.some(m => m.role === 'system'
      && m.content.some(block => block.type === 'text' && block.text.includes(marker)))
    growth.observe(state.trial, agent.session.id, turn, included ? 'included' : state.outcome)
  }, { global: true })
  ctx.on('agent/status', ({ agent, status }) => {
    if (status !== 'idle') return
    const state = active.get(agent)
    if (state?.trial && !state.recorded) growth.observe(state.trial, agent.session.id, state.turn, 'unconfirmed')
    active.delete(agent)
  }, { global: true })

  ctx.on('system-prompt/assemble', async (_assembly, { agent, signal }, next) => {
    const assembly = await next()
    if (agent) assembled.delete(agent)
    const selected = agent && active.get(agent)
    if (!agent || !signal || lifetime.signal.aborted || !selected) return assembly
    const researchEnabled = () => (selected.trial?.method === 'research' && growth.valid(selected.trial)) || growth.adopted() === true
    const includeResearch = selected.research && researchEnabled()
    const draft = selected.work
    const includeWork = draft !== undefined && work()?.version === draft.version
    if (!includeResearch && !includeWork) return assembly
    const lookup = { scope: agent, signal }
    const [researchSkill, workSkill] = await Promise.all([
      includeResearch ? ctx.skills.get(candidate.name, lookup) : undefined,
      includeWork ? ctx.skills.get(workSkillName, lookup) : undefined,
    ])
    if (lifetime.signal.aborted) return assembly
    const sections = []
    if (includeResearch && researchEnabled()) {
      if (researchSkill?.provider !== provider) throw Error('Aevora 工具经验无法从 Skill 目录读取。可用 /aevora-experience 查看候选。')
      sections.push({ name: candidate.name, interpolate: false, text: `${heading} v${candidate.version}\n${renderSkillContent(researchSkill)}` })
    }
    if (includeWork && work()?.version === draft.version) {
      if (workSkill?.provider !== workProvider) throw Error('Aevora 工作方法候选无法从 Skill 目录读取。可用 /aevora-experience 查看当前版本。')
      sections.push({ name: workSkillName, interpolate: false, text: `${workHeading}${escapeText(draft.title)} v${draft.version}\n${renderSkillContent(workSkill)}` })
    }
    if (!sections.length) return assembly
    assembled.set(agent, new Set(sections.map(section => section.name)))
    return { ...assembly, sections: [...assembly.sections, ...sections] }
  }, { global: true })
  ctx.on('agent/system-sections', ({ agent, sections }) => {
    retained.set(agent, sections.flatMap(section => ownedNames.has(section.name) ? [section.name] : []))
  }, { global: true })
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    const step = await next()
    if (step.kind !== 'enter') return step
    const current = assembled.get(agent)
    const previous = retained.get(agent) ?? agent.session.deriveMessages().flatMap(message => message.role === 'system'
      ? message.content.flatMap(block => block.type === 'text' ? [
        ...(block.text.includes(heading) ? [candidate.name] : []),
        ...(block.text.includes(workHeading) ? [workSkillName] : []),
      ] : []) : [])
    retained.set(agent, previous)
    // Retired instructions also leave adapters that accept in-history system updates.
    return previous.some(name => !current?.has(name)) ? { ...step, startsRequestSeries: true } : step
  }, { global: true })
}
