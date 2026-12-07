/** Render a local correction beside the original partner conversation. */
import type { Context } from '@deepseek-ai/cordis'
import type { ChatNode, ChatNodeViewProps } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ConversationNodeDefinitionInput } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots'
import { z } from 'zod'
import { DOUYIN_SHARE_CORRECTION, douyinShareCorrectionSchema, type DouyinShareCorrection } from '../douyin-share-record.ts'

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    /** A local correction and its saved image. */
    'aevora-douyin-share-correction': DouyinShareCorrection
  }
}

const correctionEvent = z.object({
  type: z.literal(DOUYIN_SHARE_CORRECTION),
  ignorable: z.literal(true),
  data: douyinShareCorrectionSchema,
})

const correctionNode: ConversationNodeDefinitionInput<DouyinShareCorrection> = {
  kind: 'aevora-douyin-share-correction',
  target: 'chat',
  match: {
    [DOUYIN_SHARE_CORRECTION]: (event) => {
      const parsed = correctionEvent.safeParse(event)
      return parsed.success ? { id: String(parsed.data.data.replySeq), role: 'start' } : null
    },
  },
  start: (_context, match) => douyinShareCorrectionSchema.parse(match.event.data),
  update: context => context.state,
  buildViewNode: (context): ChatNode<'aevora-douyin-share-correction'> | null => {
    if (context.start === undefined || context.state === undefined) return null
    return {
      id: context.id, key: context.key, kind: 'aevora-douyin-share-correction', target: 'chat',
      anchorSeq: context.start.event.seq, location: { kind: 'session' }, visibility: 'visible', data: context.state,
    }
  },
}

type CorrectionLabel = 'douyinCorrectionTitle' | 'douyinCorrectionScope' | 'douyinCorrectionObserved'
  | 'douyinCorrectionInference' | 'douyinCorrectionSource'
type CorrectionRowProps = Pick<ChatNodeViewProps<'aevora-douyin-share-correction'>, 'node' | 'loadImage'>
  & Pick<PropsRenderSlots<'conversation.chat.message.images'>, 'renderSlot'>
  & { readonly translate: (label: CorrectionLabel) => string }

function CorrectionRow({ node, loadImage, renderSlot, translate }: CorrectionRowProps) {
  const { observation, inference, videoId, attachment } = node.data
  return <article aria-label={translate('douyinCorrectionTitle')}>
    <header>{translate('douyinCorrectionTitle')}</header>
    <p>{translate('douyinCorrectionScope')}</p>
    <dl>
      <dt>{translate('douyinCorrectionObserved')}</dt>
      <dd>{observation}</dd>
      <dt>{translate('douyinCorrectionInference')}</dt>
      <dd>{inference}</dd>
    </dl>
    {renderSlot('conversation.chat.message.images', { images: [{ attachment }], loadImage, align: 'start' })}
    <p><a href={'https://www.douyin.com/video/' + videoId} target="_blank" rel="noreferrer">{translate('douyinCorrectionSource')}</a></p>
  </article>
}

/**
 * Register the correction row with the existing Session image loader.
 * @param ctx - Client scope with the Chat event and slot registries.
 * @param translate - The Aevora locale binding.
 */
export function installDouyinShareCorrectionRow(ctx: Context, translate: (label: CorrectionLabel) => string): void {
  ctx.slots.inject('conversation.chat.node', function* () {
    yield ctx.uiConversation.events.register(correctionNode)
    yield ctx.slots.register({
      name: 'conversation.chat.node', key: 'aevora-douyin-share-correction', inject: () => ({ translate }),
      children: { 'conversation.chat.message.images': { kind: 'single', scope: 'session' } },
    }, CorrectionRow)
  })
}
