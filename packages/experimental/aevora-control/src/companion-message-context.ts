/** Admit saved companion dialogue and share corrections on a direct reply in their own Session. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-experimental-aevora-identity'
import { pluginRecordOf, SessionId } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { z } from 'zod'
import { COMPANION_MESSAGE_RECORD, companionMessageSchema, discoveryQuote, type CompanionMessage } from './companion-message.ts'
import { DOUYIN_SHARE_CORRECTION, douyinShareCorrectionSchema, type DouyinShareCorrection } from './douyin-share-record.ts'
import { readingShareContext } from './reading-share.ts'

const contextName = 'aevora:companion-message'
const correctionContextName = 'aevora:douyin-share-correction'
const stateSchema = z.object({
  sessionId: z.string().transform(SessionId),
  pending: companionMessageSchema.nullable(),
  correction: douyinShareCorrectionSchema.nullable(),
})
const snapshotSourceSchema = z.object({
  kind: z.literal('runtime-context'),
  form: z.literal('snapshot'),
  sections: z.array(z.object({ name: z.string(), text: z.string() })),
})

function contextText({ speaker, text, reading }: CompanionMessage): string {
  return (reading ? 'Aevora shared this discovery earlier in this conversation. Read it as dialogue history.\n'
    : 'Earlier in this conversation, you sent this companion message. Read it as dialogue history.\n')
    + JSON.stringify({ speaker, text })
}

function correctionText({ videoId, observation, inference }: DouyinShareCorrection): string {
  return 'Local correction to the earlier Douyin share. Visual evidence covers one saved frame. Keep the observation and interpretation distinct.\n'
    + JSON.stringify({ originalWork: 'https://www.douyin.com/video/' + videoId, observation, inference })
}

const projection = {
  key: 'aevora-control/companion-message-context',
  stateVersion: 3,
  stateSchema,
  init: header => ({ sessionId: header.id, pending: null, correction: null }),
  apply(state, event) {
    const { pending, correction } = state
    if ((pending !== null || correction !== null) && event.type === 'user/message' && event.surfaceOp === 'append') {
      const source = snapshotSourceSchema.safeParse(event.data.source).data
      const messageUsed = pending !== null
        && source?.sections.some(section => section.name === contextName && section.text === contextText(pending))
      const correctionUsed = correction !== null
        && source?.sections.some(section => section.name === correctionContextName && section.text === correctionText(correction))
      return messageUsed || correctionUsed ? {
        ...state, pending: messageUsed ? null : pending, correction: correctionUsed ? null : correction,
      } : state
    }
    const record = pluginRecordOf(event)
    if (record?.type === DOUYIN_SHARE_CORRECTION) {
      const saved = douyinShareCorrectionSchema.safeParse(record.data).data
      return saved === undefined ? state : { ...state, correction: saved }
    }
    if (record?.type !== COMPANION_MESSAGE_RECORD) return state
    const message = companionMessageSchema.safeParse(record.data).data
    return message?.sessionId === state.sessionId ? { ...state, pending: message } : state
  },
} satisfies ProjectionDefinition<'aevora-control/companion-message-context', z.infer<typeof stateSchema>>

/**
 * Contribute saved companion context at model-request admission for a direct user reply.
 * @param ctx - Host scope with Session projection, prompt and companion ownership services.
 */
export async function installCompanionMessageContext(ctx: Context): Promise<void> {
  const history = await ctx.sessionProjections.register(projection)
  const directReply = new WeakSet<AbortSignal>()
  const desktopReply = new WeakSet<AbortSignal>()
  const quotedDiscovery = new WeakMap<AbortSignal, string>()
  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    const decision = await next()
    if (decision.kind === 'enter' && decision.messages.some(message => message.source.kind === 'user')) {
      directReply.add(signal)
    } else {
      directReply.delete(signal)
    }
    const localMessages = decision.kind === 'enter' ? decision.messages.filter(({ source }) =>
      source.kind === 'user' && 'rpcId' in source && !('principal' in source) && !('aevoraOwnerQq' in source)) : []
    if (localMessages.length) desktopReply.add(signal)
    else desktopReply.delete(signal)

    quotedDiscovery.delete(signal)
    if (localMessages.length && ctx.get('profileContext')?.name === 'desktop') {
      const pending = history.stateOf(agent.session).pending
      if (pending?.reading?.partnerId === ctx.aevoraCompanions.selected()) {
        const quote = discoveryQuote(pending).split('\n').map(line => '> ' + line).join('\n')
        const quoted = localMessages.some(message => message.content.some(block =>
          block.type === 'text' && ('\n' + block.text.replace(/\r\n?/gu, '\n') + '\n').includes('\n' + quote + '\n')))
        if (quoted) quotedDiscovery.set(signal, pending.id)
      }
    }
    return decision
  })
  const followupState = (agent: Agent | undefined, signal: AbortSignal | undefined) => {
    if (agent === undefined || signal === undefined || signal.aborted || !directReply.has(signal)
      || ctx.aevoraCompanions.cardForChat(agent.session) === undefined) return undefined
    return history.stateOf(agent.session)
  }
  const pendingMessage = (agent: Agent | undefined, signal: AbortSignal | undefined) => {
    if (agent === undefined || signal === undefined || signal.aborted) return undefined
    const quote = quotedDiscovery.get(signal)
    if (quote !== undefined) {
      const pending = history.stateOf(agent.session).pending
      if (pending?.id === quote) return pending
    }
    const legacy = followupState(agent, signal)?.pending
    return legacy?.reading ? undefined : legacy
  }
  const order = ctx.systemPrompt.getContextOrder('TEAM_IDENTITY') + 1
  ctx.systemPrompt.context({
    name: contextName,
    order,
    admissionOnly: true,
    interpolate: false,
    text: ({ agent, signal }) => {
      const pending = pendingMessage(agent, signal)
      return pending ? contextText(pending) : ''
    },
  })
  ctx.systemPrompt.context({
    name: correctionContextName,
    order: order + 1,
    admissionOnly: true,
    interpolate: false,
    text: ({ agent, signal }) => {
      const correction = followupState(agent, signal)?.correction
      return correction ? correctionText(correction) : ''
    },
  })
  ctx.systemPrompt.context({
    name: 'aevora:reading-share',
    order: order + 2,
    admissionOnly: true,
    interpolate: false,
    text: ({ agent, signal }) => {
      if (!agent || !signal || !desktopReply.has(signal)) return ''
      const message = pendingMessage(agent, signal)
      if (!message) return ''
      const partner = message.reading?.partnerId ?? ctx.aevoraCompanions.cardForChat(agent.session)?.partnerId
      return partner === ctx.aevoraCompanions.selected() ? readingShareContext(agent.session, message) : ''
    },
  })
}
