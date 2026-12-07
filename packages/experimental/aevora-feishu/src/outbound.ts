/** An exact, single-dispatch approval for the bound Feishu test chat. @module */

import { randomBytes, randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-user-approval'
import { appendPluginRecord, pluginRecordOf, type SessionId } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { z } from 'zod'
import { operationIdSchema, outboundReceiptSchema, outcomeSchema, type FeishuOperationId, type FeishuOutboundOutcome } from './receipt.ts'
import { settleResponse, type FeishuDispatchResponse } from './settlement.ts'

/** Opt-in settings for reviewing one test message from the current binding. */
export interface OutboundPreviewConfig {
  readonly botLabel: string
  readonly approvalTimeoutMs: number
  /** Enable a single real send in the bound Session, with Feishu intake paused. */
  readonly delivery?: 'send-one'
}

interface Destination {
  readonly appId: string
  readonly tenantKey: string
  readonly chatId: string
  readonly senderOpenId: string
  readonly senderLabel: string
  readonly workspaceId: WorkspaceId
  readonly sessionId: SessionId
}

/** Exact Feishu creation request prepared from the approved binding. */
interface FeishuTextRequest {
  readonly method: 'POST'
  readonly path: '/open-apis/im/v1/messages'
  readonly query: { readonly receive_id_type: 'chat_id' }
  readonly body: {
    readonly receive_id: string
    readonly msg_type: 'text'
    readonly content: string
    readonly uuid: ReturnType<typeof randomUUID>
  }
}

type FeishuMessageTransport = (request: FeishuTextRequest, signal: AbortSignal) => Promise<FeishuDispatchResponse>

/** Exchange the live credential after approval, before any message can leave. */
export type PrepareFeishuTransport = (signal: AbortSignal) => Promise<FeishuMessageTransport | undefined>

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Keyless test transport for one approved dispatch. */
    feishuMessageTransport: FeishuMessageTransport
  }
}

const recordType = 'plugin:aevora-feishu/outbound-approved'
const dispatchType = 'plugin:aevora-feishu/outbound-dispatch'
const outcomeType = 'plugin:aevora-feishu/outbound-outcome'
interface ApprovedOutbound {
  readonly destination: Destination
  readonly expiresAt: number
  readonly callId: ToolCallId
  readonly request: FeishuTextRequest
}

const dispatchSchema = outboundReceiptSchema.omit({ outcome: true }).extend({ observedAt: z.number().int().nonnegative() })
type OutboundDispatch = z.infer<typeof dispatchSchema>
const dispatchOutcomeSchema = z.object({ operationId: operationIdSchema, outcome: outcomeSchema })
type OutboundSettlement = z.infer<typeof dispatchOutcomeSchema>

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    /** The single confirmed outbound request checkpoint made before invoking the configured transport. */
    'plugin:aevora-feishu/outbound-approved': ApprovedOutbound
    /** The single operation may have been dispatched once this checkpoint is durable. */
    'plugin:aevora-feishu/outbound-dispatch': OutboundDispatch
    /** Evidence observed from the original dispatch, correlated by operation ID. */
    'plugin:aevora-feishu/outbound-outcome': OutboundSettlement
  }
}

const approvedIdSchema = z.object({ request: z.object({ body: z.object({ uuid: operationIdSchema }) }) })
const stateSchema = z.object({ reserved: z.boolean(), approvedId: operationIdSchema.nullable(), receipt: outboundReceiptSchema.nullable() })
type OutboundState = z.infer<typeof stateSchema>

const approvedProjection = {
  key: 'aevora-feishu/outbound',
  stateVersion: 2,
  stateSchema,
  init: (): OutboundState => ({ reserved: false, approvedId: null, receipt: null }),
  apply(state, event): OutboundState {
    const record = pluginRecordOf(event)
    if (record?.type === recordType && !state.reserved) {
      return { ...state, reserved: true, approvedId: approvedIdSchema.safeParse(record.data).data?.request.body.uuid ?? null }
    }
    if (record?.type === dispatchType && state.receipt === null) {
      const dispatch = dispatchSchema.safeParse(record.data).data
      if (dispatch !== undefined && dispatch.operationId === state.approvedId) {
        const { observedAt, ...facts } = dispatch
        return { ...state, receipt: { ...facts, outcome: { status: 'unknown', reason: 'interrupted', observedAt } } }
      }
    }
    if (record?.type === outcomeType && state.receipt?.outcome.status === 'unknown' && state.receipt.outcome.reason === 'interrupted') {
      const result = dispatchOutcomeSchema.safeParse(record.data).data
      if (result !== undefined && result.operationId === state.receipt.operationId) {
        return { ...state, receipt: { ...state.receipt, outcome: result.outcome } }
      }
    }
    return state
  },
  wire: { summary: false, viewSchema: outboundReceiptSchema.nullable(), view: (state: OutboundState) => state.receipt },
} satisfies ProjectionDefinition<'aevora-feishu/outbound', OutboundState>

const toolName = 'feishu_preview_test_message'
const query = Object.freeze({ receive_id_type: 'chat_id' } as const)
const statuses = {
  'preview-confirmed': 'The Desktop user confirmed the Feishu test message preview. No live message was sent.',
  'undispatched': 'The Feishu test message was not dispatched. The binding or confirmation is unavailable, invalid, or already used.',
  'invalid-draft': 'The Feishu test preview takes no arguments. The bound recipient, private visibility, and fixed text cannot be changed.',
  'checkpoint-failed': 'The Feishu test message was not dispatched because the Session checkpoint did not complete.',
  'credential-unavailable': 'The Feishu test message was not dispatched. The credential exchange did not verify permission to send as the app.',
  'receipt-not-saved': 'The request may have been sent. The Session could not confirm a saved receipt. Verify the original chat before taking further action.',
} as const

function resultText(operationId: FeishuOperationId, outcome: FeishuOutboundOutcome): string {
  switch (outcome.status) {
    case 'created': return `Feishu confirmed message creation (${outcome.messageId}). Operation ${operationId}.`
    case 'rejected': return `Feishu refused to create the message (code ${outcome.code}). Operation ${operationId}.`
    case 'undispatched': return `The Feishu request did not leave Aevora. Operation ${operationId}.`
    case 'unknown': return `The Feishu message outcome is unknown. Check the original private chat. Do not resend. Operation ${operationId}.`
  }
}

function prepare(destination: Destination, botLabel: string, expiresAt: number) {
  const uuid = randomUUID()
  const testCode = 'C204-' + randomBytes(4).toString('hex').toUpperCase()
  const text = '收到，这是 Aevora 的测试回发。验收码 ' + testCode
  const request: FeishuTextRequest = Object.freeze({
    method: 'POST', path: '/open-apis/im/v1/messages', query,
    body: Object.freeze({ receive_id: destination.chatId, msg_type: 'text', content: JSON.stringify({ text }), uuid }),
  })
  const detail = [
    '发送一条飞书测试消息 / Send one Feishu test message',
    `机器人 / Bot · ${botLabel} (${destination.appId})`,
    `租户 / Tenant · ${destination.tenantKey}`,
    `接收方 / Recipient · ${destination.senderLabel} (${destination.senderOpenId})`,
    `单聊 / Direct chat · ${destination.chatId}`,
    '可见范围 / Visibility · 此用户和机器人 / This user and bot',
    `会话 / Aevora Session · ${destination.sessionId}`,
    `截止时间 / Expires at · ${new Date(expiresAt).toISOString()}`,
    '', text,
  ].join('\n')
  return { request, testCode, preview: Object.freeze({ detail, expiresAt }) }
}

async function observeDispatch(
  send: Context['feishuMessageTransport'], request: FeishuTextRequest, destination: Destination, signal: AbortSignal,
): Promise<FeishuOutboundOutcome> {
  if (signal.aborted) return { status: 'undispatched', observedAt: Date.now() }
  const stopped = Promise.withResolvers<undefined>()
  const onAbort = () => { stopped.resolve(undefined) }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    const response = await Promise.race([send(request, signal), stopped.promise])
    if (response === undefined) return { status: 'unknown', reason: 'cancelled', observedAt: Date.now() }
    return settleResponse(response, destination, Date.now())
  } catch (_error) {
    return { status: 'unknown', reason: 'no-response', observedAt: Date.now() }
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

/**
 * Register the scoped test-message tool and its durable single-use check.
 * @param ctx - connector owner with the native tool, approval, and Session services.
 * @param destination - immutable verified private-chat and Session binding.
 * @param config - visible bot name and approval lifetime.
 * @param lifetime - binding revocation signal.
 * @param prepareTransport - optional live credential exchange for the bound app.
 */
export async function installOutboundPreview(
  ctx: Context, destination: Destination, config: OutboundPreviewConfig, lifetime: AbortSignal, prepareTransport?: PrepareFeishuTransport,
): Promise<void> {
  const tools = ctx.get('tools')
  const approval = ctx.get('approval')
  if (tools === undefined || approval === undefined) throw new Error('Feishu outbound preview requires the native tools and approval services.')
  const { botLabel, approvalTimeoutMs } = config
  if (!/^oc_/.test(destination.chatId) || !/^ou_/.test(destination.senderOpenId)
    || /[\p{C}\p{Zl}\p{Zp}]/u.test(destination.senderLabel) || /[\p{C}\p{Zl}\p{Zp}]/u.test(destination.sessionId)
    || botLabel.length === 0 || botLabel.length > 100 || botLabel.trim() !== botLabel || /[\p{C}\p{Zl}\p{Zp}]/u.test(botLabel)
    || !Number.isSafeInteger(approvalTimeoutMs) || approvalTimeoutMs <= 0 || approvalTimeoutMs > 300_000) {
    throw new Error('Feishu outbound preview requires a private chat and recipient, plain labels, and an approval lifetime from 1 to 300000 ms.')
  }
  const approved = await ctx.sessionProjections.register(approvedProjection)
  if (lifetime.aborted) return
  let pending = false

  const owns = (agent: Agent | undefined): agent is Agent => {
    if (lifetime.aborted || agent?.session.id !== destination.sessionId) return false
    const workspace = ctx.workspaceRegistry.get(destination.workspaceId)
    return workspace?.sessionIds.includes(destination.sessionId) === true
      && !ctx.workspaceRegistry.archivedSessionIds.includes(destination.sessionId)
      && ctx.agents.get(destination.sessionId) === agent && ctx.sessions.get(destination.sessionId) === agent.session
  }
  const tool = defineTool({
    name: toolName,
    description: 'Ask the Desktop user to review one fixed text message to the bound Feishu private chat. Takes no arguments. Use only if the user asks for the Feishu test preview.',
    parameters: {},
    output: {
      schema: { type: 'string' },
      render: (_args, text) => [{ type: 'text', text }],
    },
    execute: async (args, { agent, callId, parent, signal }) => {
      if (Object.keys(args).length !== 0) return statuses['invalid-draft']
      if (parent !== undefined || !owns(agent)) return statuses.undispatched
      const state = approved.stateOf(agent.session)
      if (state.receipt !== null) return resultText(state.receipt.operationId, state.receipt.outcome)
      if (pending || state.reserved) return statuses.undispatched
      pending = true
      const deadline = new AbortController()
      const timeout = setTimeout(() => { deadline.abort() }, approvalTimeoutMs)
      timeout.unref()
      try {
        const cancellation = AbortSignal.any([signal, lifetime, deadline.signal])
        const expiresAt = Date.now() + approvalTimeoutMs
        const { request, preview, testCode } = prepare(destination, botLabel, expiresAt)
        const operationId = operationIdSchema.parse(request.body.uuid)
        const session = agent.session
        const turn = ctx.agents.turnBoundaryOf(session).lastTurn
        const fixtureTransport = prepareTransport === undefined ? ctx.get('feishuMessageTransport') : undefined
        const decision = await approval.requestInteractive({ agent, callId, toolName, signal: cancellation }, preview)
        if (decision.outcome !== 'allowed-once') return statuses.undispatched
        const canDispatch = () => decision.isCurrent() && owns(agent) && !cancellation.aborted
          && (prepareTransport !== undefined || ctx.get('feishuMessageTransport') === fixtureTransport)
        if (!canDispatch()) return statuses.undispatched
        const saveOutcome = async (outcome: FeishuOutboundOutcome): Promise<boolean> => {
          try {
            appendPluginRecord(session, outcomeType, { operationId, outcome })
            return await ctx.sessions.flush(session)
          } catch (_error) {
            return false
          }
        }
        const checkpoint = async (reserve: boolean, dispatch: boolean): Promise<boolean> => {
          let dispatchRecorded = false
          try {
            if (reserve) appendPluginRecord(session, recordType, { destination, expiresAt, callId, request })
            if (dispatch) {
              appendPluginRecord(session, dispatchType, {
                operationId, turn, recipient: destination.senderLabel, testCode, observedAt: Date.now(),
              })
              dispatchRecorded = true
            }
            if (await ctx.sessions.flush(session)) return true
          } catch (_error) {
            // A failed checkpoint cannot authorize an external request.
          }
          if (dispatchRecorded) await saveOutcome({ status: 'undispatched', observedAt: Date.now() })
          return false
        }
        if (!await checkpoint(true, fixtureTransport !== undefined)) return statuses['checkpoint-failed']
        let transport = fixtureTransport
        if (prepareTransport !== undefined) {
          if (!canDispatch()) return statuses.undispatched
          transport = await prepareTransport(cancellation)
          if (!canDispatch()) return statuses.undispatched
          if (transport === undefined) return statuses['credential-unavailable']
          if (!await checkpoint(false, true)) return statuses['checkpoint-failed']
        }
        if (transport === undefined) return canDispatch() ? statuses['preview-confirmed'] : statuses.undispatched
        const outcome: FeishuOutboundOutcome = canDispatch()
          ? await observeDispatch(transport, request, destination, cancellation)
          : { status: 'undispatched', observedAt: Date.now() }
        if (!await saveOutcome(outcome) && outcome.status !== 'undispatched') return statuses['receipt-not-saved']
        return resultText(operationId, outcome)
      } finally {
        clearTimeout(timeout)
        pending = false
      }
    },
  })
  ctx.effect(() => tools.register(tool, { when: ({ agent }) => owns(agent) }), 'Feishu test-message preview')
}
