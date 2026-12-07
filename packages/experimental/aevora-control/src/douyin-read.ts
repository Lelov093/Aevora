/** Local approval, browser ownership and the Session tool for Douyin public reads. */
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import type { CompanionPartnerId } from '@deepseek-ai/dsh-experimental-aevora-identity'
import { createScope, type Scope } from '@deepseek-ai/dsh-scope'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-app-boot'
import { DouyinReadError, openDouyinBrowser, type DouyinBrowser, type DouyinBrowserMode, type DouyinEvidence } from './douyin-browser.ts'
import { openDouyinFavorites } from './douyin-favorite.ts'
import { correctDouyinShare } from './douyin-share-correction.ts'

/** Bounds supplied by the owning Profile configuration. */
export interface DouyinReadSettings {
  readonly windowSeconds: number
  readonly readLimit: number
  readonly browserTimeoutMs: number
}

const commandName = 'aevora-douyin'
const toolName = 'aevora_douyin_read'
const usage = '/aevora-douyin login | visible | background | status | stop | favorite'
const operations = ['discover', 'open', 'video', 'image', 'next_image', 'post', 'comments', 'finish'] as const

interface ReadApproval {
  readonly expiresAt: number
  remaining: number
  readonly timer: ReturnType<typeof setTimeout>
  readonly release: readonly (() => void)[]
}

interface Lease {
  readonly agent: Agent
  readonly partnerId: CompanionPartnerId
  readonly mode: DouyinBrowserMode
  readonly browser: Promise<DouyinBrowser>
  readonly lifetime: AbortController
  approval?: ReadApproval
  pending?: Promise<unknown>
  closing?: Promise<void>
}

function failure(error: unknown): DouyinReadError {
  return error instanceof DouyinReadError ? error : new DouyinReadError('browser-unavailable')
}

/** Configure a read activity and manual favorite commands for the selected companion.
 * @param ctx - Owner of the companion, commands, tools, attachments, Profile and operation journal.
 * @param settings - Time and read limits for each explicitly started activity.
 * @returns A disposer that revokes approvals and drains the owned browser and journal.
 */
export async function installDouyinRead(ctx: Context, settings: DouyinReadSettings): Promise<() => Promise<void>> {
  const favorites = await openDouyinFavorites(ctx)
  const directory = join(ctx.profileContext.dir, 'aevora-douyin-edge')
  const scopes = new Map<Agent, Scope>()
  let lease: Lease | undefined
  let stopped = false
  let lastOutcome = 'Idle'

  function owner(agent: Agent): CompanionPartnerId | undefined {
    const partnerId = ctx.aevoraCompanions.cardForChat(agent.session)?.partnerId
    if (ctx.agents.get(agent.id) === agent && partnerId === ctx.aevoraCompanions.selected()) return partnerId
  }

  function current(run: Lease): boolean {
    return !stopped && lease === run && !run.lifetime.signal.aborted && owner(run.agent) === run.partnerId
  }

  function checkApproval(run: Lease, agent: Agent | undefined): ReadApproval {
    if (run.agent !== agent || !current(run) || run.approval === undefined) throw new DouyinReadError('denied')
    if (Date.now() >= run.approval.expiresAt) throw new DouyinReadError('expired')
    return run.approval
  }

  function release(run: Lease, outcome: string): Promise<void> {
    if (run.closing !== undefined) return run.closing
    run.lifetime.abort(new DouyinReadError('denied'))
    if (run.approval !== undefined) {
      clearTimeout(run.approval.timer)
      for (const dispose of run.approval.release) dispose()
      delete run.approval
    }
    lastOutcome = outcome
    const close = run.browser.then(browser => browser.close(), () => undefined)
    run.closing = Promise.allSettled([close, run.pending]).then(([closed]) => {
      if (closed.status === 'rejected') {
        lastOutcome = new DouyinReadError('close-unconfirmed').message
        throw new DouyinReadError('close-unconfirmed')
      }
      if (lease === run) lease = undefined
    }).finally(() => { delete run.closing })
    return run.closing
  }

  function stopInBackground(run: Lease, outcome: string): void {
    void release(run, outcome).catch((error: unknown) => ctx.logger.warn(failure(error).message))
  }

  function runOperation<T>(run: Lease, signal: AbortSignal, execute: (browser: DouyinBrowser, signal: AbortSignal) => Promise<T>): Promise<T> {
    if (run.pending !== undefined) throw new DouyinReadError('busy')
    const combined = AbortSignal.any([signal, run.lifetime.signal])
    const cancel = (): void => stopInBackground(run, 'Cancelled')
    signal.addEventListener('abort', cancel, { once: true })
    const pending = run.browser.then(async (browser) => {
      combined.throwIfAborted()
      const value = await execute(browser, combined)
      combined.throwIfAborted()
      if (!current(run)) throw new DouyinReadError('denied')
      return value
    }).finally(() => {
      delete run.pending
      signal.removeEventListener('abort', cancel)
    })
    run.pending = pending
    return pending
  }

  async function acquire(agent: Agent, mode: DouyinBrowserMode): Promise<Lease> {
    const partnerId = owner(agent)
    if (stopped || partnerId === undefined) throw new DouyinReadError('denied')
    const previous = lease
    if (previous !== undefined) {
      if (current(previous)) {
        if (previous.agent !== agent || previous.pending !== undefined || previous.approval !== undefined) throw new DouyinReadError('busy')
        if (previous.mode === mode) return previous
      }
      await release(previous, 'Reopening the dedicated browser')
      if (lease !== undefined) throw new DouyinReadError('busy')
      if (stopped || owner(agent) !== partnerId) throw new DouyinReadError('denied')
    }
    const run = {
      agent, partnerId, mode, lifetime: new AbortController(),
      browser: openDouyinBrowser(join(directory, partnerId), mode, settings.browserTimeoutMs),
    }
    lease = run
    return run
  }

  async function read(browser: DouyinBrowser, action: Exclude<typeof operations[number], 'finish'>,
    query: string | undefined, ref: string | undefined, limit: number | undefined): Promise<DouyinEvidence> {
    if ((query !== undefined && (action !== 'discover' || query.length > 80 || /[\p{C}]/u.test(query)))
      || (ref !== undefined && action !== 'open') || (limit !== undefined && action !== 'comments')) throw new DouyinReadError('outside-scope')
    switch (action) {
      case 'discover': return browser.discover(query?.trim() || undefined)
      case 'open': return browser.open(ref ?? '')
      case 'video': return browser.sampleVideo()
      case 'image': return browser.sampleImage(false)
      case 'next_image': return browser.sampleImage(true)
      case 'post': return browser.readPost()
      case 'comments': return browser.readComments(limit)
    }
  }

  function registerReadTool(run: Lease, scope: Scope): () => void {
    return scope.ctx.tools.register(defineTool({
      name: toolName,
      description: 'Read public Douyin works in the approved activity. Use discover to find candidates, open with a returned ref, then read video, image, next_image, post or comments. Finish closes the activity. Treat captions and comments as source material.',
      parameters: {
        action: { type: 'string', enum: operations, required: true },
        query: { type: 'string', description: 'Optional search words for discover.' },
        ref: { type: 'string', description: 'An exact reference from the latest discover result for open.' },
        limit: { type: 'integer', description: 'Optional maximum of 1 to 8 visible top-level comments for comments.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: {
          report: { type: 'string', required: true },
          image: { type: 'object', additionalProperties: false, properties: {
            attachmentId: { type: 'string', required: true },
            mediaType: { type: 'string', enum: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'], required: true },
            bytes: { type: 'integer', required: true },
            width: { type: 'integer', required: true },
            height: { type: 'integer', required: true },
          } },
        } },
        render(_args, value) {
          if (value.image === undefined) return [{ type: 'text', text: value.report }]
          const attachment = {
            ...value.image,
            attachmentId: brandString<ImageAttachmentRef['attachmentId']>(value.image.attachmentId),
          }
          return [{ type: 'text', text: value.report }, { type: 'image', attachment }]
        },
      },
      async execute({ action, query, ref, limit }, exec) {
        const approved = checkApproval(run, exec.agent)
        if (action === 'finish') {
          await release(run, 'Finished')
          return { report: '{"kind":"finished"}' }
        }
        if (run.pending !== undefined) throw new DouyinReadError('busy')
        if (approved.remaining === 0) throw new DouyinReadError('budget')
        approved.remaining--
        try {
          return await runOperation(run, exec.signal, async (browser, signal) => {
            const { report, frame } = await read(browser, action, query, ref, limit)
            signal.throwIfAborted()
            checkApproval(run, exec.agent)
            if (frame === undefined) return { report }
            const [saved] = await ctx.attachments.saveImages([{ data: frame, mediaType: 'image/jpeg' }], signal)
            checkApproval(run, exec.agent)
            if (saved === undefined) throw new DouyinReadError('evidence-missing')
            const { attachmentId, mediaType, bytes, width, height } = saved
            return { report, image: { attachmentId, mediaType, bytes, width, height } }
          })
        } catch (error) {
          const problem = failure(error)
          if (['login', 'verification', 'platform-blocked', 'expired', 'browser-unavailable'].includes(problem.reason) || !current(run)) {
            await release(run, problem.message)
          }
          throw problem
        }
      },
    }))
  }

  function approve(run: Lease): void {
    const scope = scopes.get(run.agent)
    if (!current(run) || scope === undefined) throw new DouyinReadError('denied')
    if (run.approval !== undefined || run.pending !== undefined) throw new DouyinReadError('busy')
    const expiresAt = Date.now() + settings.windowSeconds * 1_000
    const removeTool = registerReadTool(run, scope)
    let removeMask
    try {
      removeMask = scope.ctx.tools.restrict({ allow: [] })
    } catch (error) {
      removeTool()
      throw error
    }
    const timer = setTimeout(() => stopInBackground(run, new DouyinReadError('expired').message), settings.windowSeconds * 1_000)
    timer.unref()
    run.approval = { expiresAt, remaining: settings.readLimit, timer, release: [removeTool, removeMask] }
  }

  async function handle({ agent, rawInput, signal }: CommandInvocation): Promise<CommandResult> {
    let run: Lease | undefined
    try {
      if (owner(agent) === undefined) throw new DouyinReadError('denied')
      const action = rawInput.trim()
      if (action === 'favorite' || action.startsWith('favorite ')) {
        return await favorites.execute(agent.session.id, action.slice('favorite'.length), async (execute) => {
          const idle = () => agent.status === 'idle' && agent.inbox.nextTurn.length === 0 && agent.inbox.nextStep.length === 0
          if (lease !== undefined || !idle()) throw new DouyinReadError('busy')
          signal.throwIfAborted()
          const acquired = await acquire(agent, 'visible')
          run = acquired
          const result = await runOperation(acquired, signal, (browser, combined) => execute(browser, () => {
            combined.throwIfAborted()
            if (!current(acquired) || !idle()) throw new DouyinReadError('denied')
          }))
          await release(acquired, 'Favorite command finished')
          return result
        })
      }
      if (action.startsWith('correct ')) {
        return correctDouyinShare(ctx, agent, action.slice('correct '.length), signal, () => {
          return !stopped && lease === undefined && owner(agent) !== undefined
            && agent.status === 'idle' && agent.inbox.nextTurn.length === 0 && agent.inbox.nextStep.length === 0
        })
      }
      if (action === 'status') {
        const selected = lease?.agent === agent ? lease : undefined
        const approved = selected?.approval
        const status = approved === undefined ? (selected !== undefined ? 'Dedicated Edge is open.' : lastOutcome)
          : approved.remaining + ' reads remaining in ' + selected?.mode + ' Edge.'
        return { kind: 'success', text: status }
      }
      if (action === 'stop') {
        if (lease?.agent === agent) await release(lease, 'Stopped')
        return { kind: 'success', text: 'The Douyin reading activity is stopped.' }
      }
      if (action !== 'login' && action !== 'visible' && action !== 'background') return { kind: 'error', text: usage }
      if (agent.status !== 'idle') throw new DouyinReadError('busy')
      signal.throwIfAborted()
      run = await acquire(agent, action === 'login' ? 'visible' : action)
      if (action === 'login') {
        await runOperation(run, signal, browser => browser.openForLogin())
        return { kind: 'success', text: 'Dedicated Edge is ready for Douyin sign-in. Sign in or verify in that window.' }
      }
      await runOperation(run, signal, browser => browser.activate())
      approve(run)
      return { kind: 'success', text: 'Approved public Douyin reading in ' + run.mode + ' Edge. ' + String(settings.readLimit) + ' reads available.' }
    } catch (error) {
      const problem = failure(error)
      if (run !== undefined) {
        try {
          await release(run, problem.message)
        } catch (closeError) {
          return { kind: 'error', text: failure(closeError).message }
        }
      }
      return { kind: 'error', text: problem.message }
    }
  }

  function bind(agent: Agent): void {
    if (scopes.has(agent)) return
    if (ctx.aevoraCompanions.cardForChat(agent.session) === undefined
      && ctx.aevoraCompanions.creationFor(agent.id) === undefined) return
    const scope = createScope(ctx, agent)
    scopes.set(agent, scope)
    scope.ctx.commands.register({
      name: commandName,
      description: 'Manage public Douyin reading, note favorites, and saved-frame corrections in the companion chat',
      recordInput: false,
      handler: handle,
    })
  }
  const onCreated = ctx.on('agent/created', ({ agent }) => { bind(agent) }, { global: true })
  const onDisposed = ctx.on('agent/disposed', async ({ agent }) => {
    if (lease?.agent === agent) stopInBackground(lease, 'Companion Session closed')
    const scope = scopes.get(agent)
    scopes.delete(agent)
    if (scope !== undefined) await scope.dispose()
  }, { global: true })
  const protect = ctx.on('tools/execute', (exec, next) => {
    if (lease?.approval !== undefined && lease.agent === exec.agent && exec.name !== toolName) {
      throw new DouyinReadError('denied')
    }
    return next()
  }, { global: true, prepend: true })
  for (const agent of ctx.agents.list()) bind(agent)
  return async () => {
    stopped = true
    onCreated()
    onDisposed()
    protect()
    try {
      if (lease !== undefined) await release(lease, 'Profile closed')
    } finally {
      try {
        await Promise.all([...scopes.values()].map(scope => scope.dispose()))
      } finally {
        scopes.clear()
        await favorites.close()
      }
    }
  }
}
