/** Session-local dialogue for desktop follow-ups and confirmed owner QQ decisions. */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { QqTurnControls } from './qq-social-types.ts'
import { runOwnerTurn } from './qq-owner-turn.ts'
import { Service, type Context } from '@deepseek-ai/cordis'
import { pluginRecordOf, type UserMessage } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition, ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { z } from 'zod'
import { freezeMessage } from '@deepseek-ai/dsh-llm'
import { QQ_OWNER_MESSAGE, qqOwnerMessage, qqOwnerReceivedFiles } from './qq-owner-record.ts'
import { qqHistoryLine, qqPassages } from './qq-context.ts'
import { QqImageError } from './qq-inbound-media.ts'

const line = qqHistoryLine.extend({ seq: z.number() })
const schema = z.object({ sessionId: z.string(), lines: z.array(line) })
type Dialogue = z.infer<typeof schema>
function isDesktopContext(kind: string) {
  return kind === 'runtime-context' || kind === 'conscious-ocean-context'
}
const projection = {
  key: 'aevora-control/qq-owner-dialogue', stateVersion: 2, stateSchema: schema,
  init: header => ({ sessionId: header.id, lines: [] }),
  apply(state, event) {
    if ('surfaceOp' in event && event.surfaceOp && event.surfaceOp !== 'append') {
      const { startSeq, endSeq } = event.surfaceOp
      return { ...state, lines: state.lines.filter(row => row.seq < startSeq || row.seq > endSeq) }
    }
    const record = pluginRecordOf(event)
    if (record?.type !== QQ_OWNER_MESSAGE) return state
    const msg = qqOwnerMessage.safeParse(record.data).data
    if (!msg || msg.nativeMessageId || msg.sessionId !== state.sessionId) return state
    const own = msg.delivery.kind === 'sent'
    const next = { seq: event.seq, sender: own ? 'companion' : 'owner', own, text: msg.text.slice(0, 1600) }
    return { ...state, lines: [...state.lines.slice(-255), next] }
  },
} satisfies ProjectionDefinition<'aevora-control/qq-owner-dialogue', Dialogue>

declare module '@deepseek-ai/cordis' { interface Context { aevoraQqOwnerDialogue: QqOwnerDialogue } }

/** Recovers the bounded dialogue independently of the bot connection or participation switch. */
export class QqOwnerDialogue extends Service {
  static inject = ['sessionProjections', 'systemPrompt', 'llm']
  private readonly pending = new Map<string, { imageError?: QqImageError }>()
  private history!: ProjectionHandle<Dialogue>
  constructor(ctx: Context, private readonly limits: { historyMessages: number }) { super(ctx, 'aevoraQqOwnerDialogue') }
  protected async [Service.init]() {
    this.history = await this.ctx.sessionProjections.register(projection)
    const direct = new WeakMap<AbortSignal, string>()
    this.ctx.on('agent/pre-step', async ({ signal, messages, modelSelection }, next) => {
      const stale = messages.filter(m => 'aevoraOwnerQq' in m.source && !this.pending.has(m.id))
      if (stale.length && stale.length === messages.length) return { kind: 'reject' }
      let result = await next()
      if (stale.length && result.kind === 'enter') {
        result = { ...result, messages: result.messages.filter(m => !stale.some(item => item.id === m.id)) }
      }
      direct.delete(signal)
      if (result.kind === 'enter') {
        const images = result.messages.filter(m => this.pending.has(m.id) && m.content.some(b => b.type === 'image'))
        if (images.length) {
          const model = await this.ctx.llm.resolveModelInfo(modelSelection.provider, modelSelection.model, signal)
          if (model.inputModalities && !model.inputModalities.includes('image')) {
            const imageInputs = new Set(images.map(m => m.id))
            const remaining = result.messages.flatMap(m => {
              if (!imageInputs.has(m.id)) return [m]
              if (qqOwnerReceivedFiles(m.source).length) return [freezeMessage({ ...m,
                content: [...m.content.filter(block => block.type !== 'image'), { type: 'text',
                  text: '[QQ 附件读取情况]\n当前模型未启用图片输入。可参考附件的文字或音频转写，画面尚未识别。' }],
              })]
              const pending = this.pending.get(m.id)
              if (pending) pending.imageError = new QqImageError('model-unsupported')
              return []
            })
            if (remaining.every(m => isDesktopContext(m.source.kind))) return { kind: 'reject' }
            result = { ...result, messages: remaining }
          }
        }
      }
      if (result.kind === 'enter' && result.messages.every(m => m.source.kind === 'user' || isDesktopContext(m.source.kind))) {
        const user = result.messages.filter(m => m.source.kind === 'user')
        if (user.length) direct.set(signal, user.flatMap(m => m.content.flatMap(b => b.type === 'text' ? [b.text] : [])).join('\n'))
      }
      return result
    })
    this.ctx.systemPrompt.context({
      name: 'aevora:owner-qq-dialogue', order: this.ctx.systemPrompt.getContextOrder('TEAM_IDENTITY') + 2,
      admissionOnly: true, interpolate: false, text: ({ agent, signal }) => {
        if (!agent || !signal || signal.aborted) return ''
        const query = direct.get(signal)
        if (!query) return ''
        const history = this.history.stateOf(agent.session).lines.slice(-this.limits.historyMessages)
        if (!history.length) return ''
        const { earlier, recent } = qqPassages(history.map(({ sender, text, own }) => ({ sender, text, own })), query)
        return '以下是这个会话早期在本人 QQ 中收到的发言和已送达的回复。以较新的纠正为准。\n' +
          JSON.stringify({ earlier, recent })
      },
    })
  }
  /** Admit a live owner delivery while its original authorization and reply address are available.
   * @param agent - Agent from the confirmed owner binding.
   * @param input - Native message with admitted attachment references.
   * @param signal - Cancellation of the owner binding or connection.
   * @param controls - Overrides for this conversation's turn.
   * @returns The answer committed by the native turn.
   */
  async submit(agent: Agent, input: UserMessage, signal: AbortSignal, controls?: QqTurnControls) {
    const pending: { imageError?: QqImageError } = {}
    this.pending.set(input.id, pending)
    try { return await runOwnerTurn(this.ctx, agent, input, signal, controls) }
    catch (error) { throw pending.imageError ?? error }
    finally { this.pending.delete(input.id) }
  }
}
