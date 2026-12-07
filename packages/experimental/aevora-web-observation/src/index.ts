/** User-initiated, one-shot RFC observation over a Session-scoped MCP tool. @module */
import { randomBytes, randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CommandInvocation } from '@deepseek-ai/dsh-commands'
import type { CommandResult } from '@deepseek-ai/dsh-commands/types'
import { bindUrlHost, isLoopbackHost } from '@deepseek-ai/dsh-host-webserver'
import { proxyRouteFor } from '@deepseek-ai/dsh-http-proxy'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import * as McpClient from '@deepseek-ai/dsh-mcp-client'
import { createScope } from '@deepseek-ai/dsh-scope'
import type {} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-tools'
import Schema from '@deepseek-ai/schemastery'
import { toNodeHandler, type NodeIncomingMessageLike } from '@modelcontextprotocol/node'
import { createMcpHandler, McpServer, type CallToolResult } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { fixedPageReader, type ActivityPageReader, type FixedPageReader, ObservationError, readObservation, resolveTarget, type ObservationTarget } from './read.ts'

export { activityPageReader } from './read.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Anonymous retrieval from the single document configured in this Host. */
    aevoraFixedPage: FixedPageReader
    /** Anonymous retrieval of the public page approved in the partner's reading settings. */
    aevoraActivityPage: ActivityPageReader
  }
}

/** Optional programmatic fixture destination. Omitting it selects the fixed public document. */
export interface Config {
  /** Isolated engineering fixture at an exact loopback URL. */
  fixtureUrl?: string
  /** Operator-provided marker path for one direct attempt at the fixed public RFC. */
  directTrialReceipt?: string
  /** Restricts the direct receipt to this scheduled grant instead of the interactive command. */
  directTrialForGrant?: string
}

/** Loader schema for the optional observation connector. */
export const Config: Schema<Config> = Schema.object({
  fixtureUrl: Schema.string(),
  directTrialReceipt: Schema.string(),
  directTrialForGrant: Schema.string(),
})

/** Cordis plugin name for this optional connector. */
export const name = 'aevora-web-observation'

/** Native Host services used by the command and scoped tool. */
export const inject = ['commands', 'agents', 'tools', 'sessions', 'webServer']

const SERVER = 'aevora_observation'
const METHOD = 'read_rfc7009'
const TOOL = 'mcp__' + SERVER + '__' + METHOD
const RESULT_BYTES = 8 * 1024

interface ActiveTask {
  readonly owner: AbortController
  readonly done: Promise<void>
}

function failure(text: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text }] }
}

function errorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') return error.code
  return undefined
}

function readFailure(error: unknown, signal: AbortSignal): CallToolResult {
  if (signal.aborted) return failure('Observation stopped.')
  if (error instanceof ObservationError) return failure(error.message)
  switch (errorCode(error)) {
    case 'WEB_REDIRECT_BLOCKED': return failure('The approved source redirected. The new destination was not contacted.')
    case 'WEB_FETCH_TIMEOUT': return failure('The observation reached its time limit.')
    case 'WEB_FETCH_TOO_LARGE': return failure('The source exceeded the response size limit.')
    default: return failure('The approved source could not be read. Check its availability and the network policy.')
  }
}

async function runTask(
  ctx: Context,
  invocation: CommandInvocation,
  target: ObservationTarget,
  owner: AbortController,
  started: (result: CommandResult) => void,
): Promise<void> {
  const { agent, signal } = invocation
  const { host, port, protocol } = ctx.webServer
  const urlHost = isLoopbackHost(host) ? bindUrlHost(host) : undefined
  if (urlHost === undefined || port === undefined || protocol !== 'http:') {
    throw new ObservationError('Observation requires the active loopback Desktop Host.')
  }
  const path = '/__aevora-observation/' + randomUUID()
  const route = new URL(protocol + '//' + urlHost + ':' + String(port) + path)
  if (proxyRouteFor(route).proxied) throw new ObservationError('The internal MCP connection requires a direct loopback route.')

  const auth = 'Bearer ' + randomBytes(32).toString('base64url')
  const message = createUserMessage({
    source: { kind: 'user' },
    content: [{
      type: 'text',
      text: 'Observe the approved RFC 7009 section 2.1 using ' + TOOL
        + '. Report its required parameter, the two token type hints, and the source and observation time.'
        + ' Use the tool evidence for the answer. If it is unavailable, report the incomplete observation.',
    }],
  })
  const scope = createScope(ctx, agent)
  let turn: { id: number; signal: AbortSignal } | undefined
  let reading: Promise<CallToolResult> | undefined
  const ended = Promise.withResolvers<void>()
  const end = () => { ended.resolve() }
  owner.signal.addEventListener('abort', end, { once: true })

  const sdk = createMcpHandler(() => {
    const server = new McpServer({ name: SERVER, version: '1.0.0' }, { capabilities: { tools: {} } })
    server.registerTool(METHOD, {
      description: 'Read the approved public RFC 7009 section and return the source and parameter definitions.',
      inputSchema: z.strictObject({}),
      annotations: { readOnlyHint: true },
    }, async (_args, request) => {
      if (turn === undefined || turn.signal.aborted || owner.signal.aborted || ctx.agents.get(agent.id) !== agent) {
        return failure('The observation task is no longer authorized for this Session.')
      }
      if (reading !== undefined) return failure('The observation request has already been used.')
      const requestSignal = AbortSignal.any([request.mcpReq.signal, turn.signal, owner.signal])
      requestSignal.throwIfAborted()
      reading = readObservation(target, requestSignal).then(
        (text): CallToolResult => {
          const result: CallToolResult = { content: [{ type: 'text', text }] }
          return Buffer.byteLength(JSON.stringify(result), 'utf8') > RESULT_BYTES
            ? failure('The observation evidence exceeded the result size limit.')
            : result
        },
        (error: unknown) => readFailure(error, requestSignal),
      )
      return await reading
    })
    return server
  })
  const handle = toNodeHandler(sdk)
  let removeRoute: (() => void) | undefined

  try {
    scope.ctx.on('agent/pre-step', async (event, next) => {
      const decision = await next()
      if (event.agent === agent && decision.kind === 'enter' && !event.signal.aborted
        && decision.messages.some(candidate => candidate.id === message.id)) {
        turn = { id: event.turn, signal: event.signal }
      }
      return decision
    })
    scope.ctx.effect(() => ctx.on('session/event', (session, event) => {
      if (session === agent.session && event.type === 'turn/end' && event.data.turn === turn?.id) owner.abort()
    }), 'aevora-observation: Session completion')
    scope.ctx.on('tools/execute', (execution, next) => {
      if (execution.name === TOOL
        && (execution.agent !== agent || turn === undefined || turn.signal.aborted || owner.signal.aborted)) {
        throw new ObservationError('The observation tool requires the authorized task in this Session.')
      }
      return next()
    })

    await agent.runMaintenance(async (maintenance) => {
      const setup = AbortSignal.any([maintenance, owner.signal, signal])
      setup.throwIfAborted()
      removeRoute = ctx.webServer.register({
        kind: 'exact', path,
        async handler(req, res) {
          if (owner.signal.aborted || req.url !== path || req.headers.host !== route.host
            || !isLoopbackHost(req.socket.remoteAddress ?? '') || req.headers.origin !== undefined
            || req.headers.authorization !== auth) {
            res.writeHead(403).end()
            return
          }
          await handle(req as NodeIncomingMessageLike, res)
        },
      })
      const stop = () => { void scope.dispose().catch(() => { ctx.logger.warn('Observation MCP setup failed to close.') }) }
      setup.addEventListener('abort', stop, { once: true })
      try {
        await scope.ctx.plugin(McpClient, McpClient.Config({
          transport: 'streamable-http',
          serverName: SERVER,
          url: route.href,
          headers: { Authorization: auth },
          toolCallTimeoutMs: 15_000,
          failOnStartupError: true,
          reconnect: { enabled: false },
        }))
        setup.throwIfAborted()
        if (ctx.agents.get(agent.id) !== agent) throw new ObservationError('The Session is no longer active.')
        agent.followup(message)
      } finally {
        setup.removeEventListener('abort', stop)
      }
    })

    started({ kind: 'success', text: 'Reading the approved RFC section in this Session.' })
    await Promise.race([agent.whenIdle(), ended.promise])
  } finally {
    owner.abort()
    owner.signal.removeEventListener('abort', end)
    removeRoute?.()
    const cleanups = await Promise.allSettled([scope.dispose(), sdk.close(), ...(reading === undefined ? [] : [reading])])
    if (cleanups.some(result => result.status === 'rejected')) ctx.logger.warn('Observation resources did not all close cleanly.')
  }
}

/**
 * Register the existing composer command for an optional one-shot observation.
 * @param ctx - Web Host and native Session services.
 * @param config - deployment configuration.
 */
export function apply(ctx: Context, config: Config): void {
  const grantId = config.directTrialForGrant
  let direct: { grantId: string; receipt: string } | undefined
  if (grantId !== undefined) {
    if (!z.uuid().safeParse(grantId).success || !config.directTrialReceipt) {
      throw new Error('A scheduled direct trial requires its grant UUID and one unused receipt path.')
    }
    direct = { grantId, receipt: config.directTrialReceipt }
  }
  const target = resolveTarget(config.fixtureUrl, direct ? undefined : config.directTrialReceipt)
  const lifetime = new AbortController()
  ctx.effect(() => () => { lifetime.abort() }, 'aevora-observation: fixed document reads')
  ctx.provide('aevoraFixedPage', fixedPageReader(config.fixtureUrl, lifetime.signal, direct))
  const tasks = new Map<Agent, ActiveTask>()
  let closing = false
  ctx.effect(() => async () => {
    closing = true
    const pending = [...tasks.values()]
    for (const task of pending) task.owner.abort()
    await Promise.allSettled(pending.map(task => task.done))
  }, 'aevora-observation: active tasks')
  ctx.commands.register({
    name: 'observe-rfc',
    description: 'Read the approved RFC 7009 section and report its source',
    recordInput: false,
    handler(invocation) {
      const { agent, rawInput } = invocation
      if (rawInput.trim() !== '' || invocation.attachments.length !== 0) {
        return { kind: 'error', text: '/observe-rfc takes no arguments or attachments.' }
      }
      if (closing || agent.status !== 'idle' || tasks.has(agent)) {
        return { kind: 'error', text: 'The Session must be idle to start a document observation.' }
      }
      const owner = new AbortController()
      const started = Promise.withResolvers<CommandResult>()
      const done = Promise.resolve().then(
        () => runTask(ctx, invocation, target, owner, started.resolve),
      ).catch((error: unknown) => {
        started.resolve({
          kind: 'error',
          text: error instanceof ObservationError ? error.message : 'The observation could not start in this Session.',
        })
      }).finally(() => { tasks.delete(agent) })
      tasks.set(agent, { owner, done })
      return started.promise
    },
  })
}
