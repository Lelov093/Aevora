/** Verified Feishu private messages admitted to one existing Aevora Session. @module */
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { MessageId, boundContextSummary, createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition, ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { WebhookDeliveryId, WebhookRuleId, WebhookSourceId } from '@deepseek-ai/dsh-webhook'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import Schema from '@deepseek-ai/schemastery'
import { Domain, EventDispatcher, WSClient, type Logger } from '@larksuiteoapi/node-sdk'
import { z } from 'zod'
import { installOutboundPreview, type OutboundPreviewConfig } from './outbound.ts'
import { prepareFeishuTransport } from './transport.ts'

/** An operator-approved binding of one application, tenant, sender, and private chat. */
export interface Config {
  readonly appId: string
  readonly appSecretRef: string
  readonly tenantKey: string
  readonly chatId: string
  readonly senderOpenId: string
  readonly senderLabel: string
  readonly workspaceId: string
  readonly sessionId: string
  /** Exact text for a one-message trial in a fresh dedicated Session. */
  readonly sampleText?: string
  /** Optional Desktop review of exactly one outbound test message. */
  readonly outboundPreview?: OutboundPreviewConfig
}

/** Exact Host configuration for the optional connector. */
export const Config: Schema<Config> = Schema.object({
  appId: Schema.string().required(),
  appSecretRef: Schema.string().role('credential-ref').required(),
  tenantKey: Schema.string().required(),
  chatId: Schema.string().required(),
  senderOpenId: Schema.string().required(),
  senderLabel: Schema.string().required(),
  workspaceId: Schema.string().required(),
  sessionId: Schema.string().required(),
  sampleText: Schema.string(),
  outboundPreview: Schema.union([Schema.object({
    botLabel: Schema.string().required(),
    approvalTimeoutMs: Schema.number().required(),
    delivery: Schema.union(['send-one']),
  })]),
})

/** Cordis plugin identity. */
export const name = 'aevora-feishu'
/** Existing Host services used to verify the binding and checkpoint input. */
export const inject = ['agents', 'credentials', 'sessions', 'sessionProjections', 'workspaceRegistry']

const receive = 'im.message.receive_v1'
const stableId = z.string().min(1).max(256).regex(/^[a-zA-Z0-9_-]+$/)
const delivery = z.object({
  event_id: stableId,
  app_id: stableId,
  tenant_key: stableId,
  sender: z.object({
    sender_type: z.literal('user'),
    sender_id: z.object({ open_id: stableId }),
    tenant_key: stableId.optional(),
  }),
  message: z.object({
    chat_type: z.literal('p2p'),
    chat_id: stableId,
    message_type: z.literal('text'),
    message_id: stableId,
    content: z.string().max(65_536),
  }),
})
const textContent = z.object({ text: z.string().max(16_384).refine(text => text.trim().length > 0) })
const receiptSchema = z.record(z.string().regex(/^feishu-[a-f0-9]{64}$/), z.literal(true)).readonly()
type Receipts = z.infer<typeof receiptSchema>

const receiptProjection = {
  key: 'aevora-feishu/admission',
  stateVersion: 1,
  stateSchema: receiptSchema,
  init: (): Receipts => ({}),
  apply(state, event) {
    if (event.type !== 'agent/inbox/spliced') return state
    const accepted: Record<string, true> = {}
    for (const message of event.data.inserted) {
      if (message.source.kind === 'webhook' && message.source.provider === 'feishu'
        && /^feishu-[a-f0-9]{64}$/.test(message.id) && state[message.id] !== true) {
        accepted[message.id] = true
      }
    }
    return Object.keys(accepted).length === 0 ? state : { ...state, ...accepted }
  },
} satisfies ProjectionDefinition<'aevora-feishu/admission', Receipts>

const quiet: Logger = {
  error() {},
  warn() {},
  info() {},
  debug() {},
  trace() {},
}

function targetConfig(config: Config) {
  if (!/^cli_[a-fA-F0-9]{16}$/.test(config.appId)
    || !stableId.safeParse(config.tenantKey).success
    || !stableId.safeParse(config.chatId).success
    || !stableId.safeParse(config.senderOpenId).success) {
    throw new Error('Feishu binding requires a valid app, tenant, private chat, and sender id.')
  }
  for (const value of [config.workspaceId, config.sessionId, config.senderLabel]) {
    if (value.length === 0 || value.length > 256 || value.trim() !== value || /[\r\n]/.test(value)) {
      throw new Error('Feishu binding requires a workspace, session, and sender label.')
    }
  }
  if (config.sampleText !== undefined && !textContent.shape.text.safeParse(config.sampleText).success) {
    throw new Error('Feishu sample text must be a non-blank supported message.')
  }
  return {
    appId: config.appId,
    tenantKey: config.tenantKey,
    chatId: config.chatId,
    senderOpenId: config.senderOpenId,
    senderLabel: config.senderLabel,
    appSecretRef: credentialRef(config.appSecretRef),
    workspaceId: WorkspaceId(config.workspaceId),
    sessionId: SessionId(config.sessionId),
    sampleText: config.sampleText,
    source: WebhookSourceId('feishu-' + createHash('sha256')
      .update(JSON.stringify([config.appId, config.tenantKey, config.chatId])).digest('hex')),
  }
}

type Binding = ReturnType<typeof targetConfig>

function admittedMessage(data: unknown, binding: Binding) {
  const parsed = delivery.safeParse(data)
  if (!parsed.success) return undefined
  const { app_id, tenant_key, sender, message, event_id } = parsed.data
  if (app_id !== binding.appId || tenant_key !== binding.tenantKey
    || sender.sender_id.open_id !== binding.senderOpenId || message.chat_id !== binding.chatId
    || (sender.tenant_key !== undefined && sender.tenant_key !== binding.tenantKey)) return undefined
  let payload: unknown
  try {
    payload = JSON.parse(message.content)
  } catch {
    return undefined
  }
  const content = textContent.safeParse(payload)
  if (!content.success || (binding.sampleText !== undefined && content.data.text !== binding.sampleText)) return undefined
  const id = MessageId('feishu-' + createHash('sha256')
    .update(JSON.stringify([binding.appId, binding.tenantKey, binding.chatId, message.message_id])).digest('hex'))
  const input = createUserMessage({
    content: [{ type: 'text', text: content.data.text }],
    source: {
      kind: 'webhook',
      provider: 'feishu',
      source: binding.source,
      deliveryId: WebhookDeliveryId(event_id),
      ruleId: WebhookRuleId(name),
      form: 'notice',
      summary: boundContextSummary('Feishu private chat · ' + binding.senderLabel),
    },
  })
  return { ...input, id }
}

async function admit(
  ctx: Context,
  binding: Binding,
  receipts: ProjectionHandle<Receipts>,
  data: unknown,
  signal: AbortSignal,
): Promise<void> {
  const input = admittedMessage(data, binding)
  if (input === undefined) return
  signal.throwIfAborted()
  const workspace = ctx.workspaceRegistry.get(binding.workspaceId)
  if (!workspace?.sessionIds.includes(binding.sessionId) || ctx.workspaceRegistry.archivedSessionIds.includes(binding.sessionId)) return
  const agent = ctx.agents.get(binding.sessionId)
  if (agent === undefined || ctx.sessions.get(binding.sessionId) !== agent.session) {
    throw new Error('Open the bound Feishu Session to receive this message.')
  }
  const accepted = receipts.stateOf(agent.session)
  if (accepted[input.id] !== true) {
    if (binding.sampleText !== undefined && Object.keys(accepted).length !== 0) return
    agent.followup(input)
  }
  if (!await ctx.sessions.flush(agent.session)) {
    throw new Error('The bound Feishu Session has no durability checkpoint.')
  }
}

/**
 * Subscribe to the configured Feishu application's authenticated WebSocket.
 * @param ctx - owner of the existing host services and the connection lifetime.
 * @param config - the approved binding and local credential reference.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const binding = targetConfig(config)
  const credential = await ctx.credentials.resolve(binding.appSecretRef)
  if (!credential?.value) throw new Error('The Feishu application secret is unavailable.')
  const owner = new AbortController()
  const preview = config.outboundPreview
  if (preview !== undefined) {
    const { appId, tenantKey, chatId, senderOpenId, senderLabel, workspaceId, sessionId } = binding
    const destination = Object.freeze({ appId, tenantKey, chatId, senderOpenId, senderLabel, workspaceId, sessionId })
    const live = preview.delivery === 'send-one'
    if (live && binding.sampleText !== undefined) throw new Error('A Feishu send-only trial cannot have an inbound sample.')
    ctx.effect(() => () => { owner.abort() }, 'Feishu outbound binding')
    await installOutboundPreview(ctx, destination, preview, owner.signal,
      live ? prepareFeishuTransport(appId, credential.value) : undefined)
    if (live) return
  }
  const receipts = await ctx.sessionProjections.register(receiptProjection)
  const pending = new Set<Promise<void>>()
  const events = new EventDispatcher({ logger: quiet }).unregister('app_ticket').register({
    [receive](data) {
      if (owner.signal.aborted) return
      const accepted = admit(ctx, binding, receipts, data, owner.signal)
        .finally(() => { pending.delete(accepted) })
      pending.add(accepted)
      return accepted
    },
  })
  const client = new WSClient({
    appId: binding.appId,
    appSecret: credential.value,
    domain: Domain.Feishu,
    logger: quiet,
    onReady: () => { ctx.logger.info('Feishu private chat connection established.') },
    onError: () => { ctx.logger.warn('Feishu private chat connection is unavailable.') },
  })
  ctx.effect(() => async () => {
    owner.abort()
    events.unregister(receive)
    client.close({ force: true })
    await Promise.allSettled(pending)
  }, 'Feishu private chat connection')
  if (owner.signal.aborted) return
  await client.start({ eventDispatcher: events })
}
