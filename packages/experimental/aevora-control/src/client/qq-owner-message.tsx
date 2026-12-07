/** Desktop message rows for owner dialogue and stored external conversations. */
import { z } from 'zod'
import { useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ChatNodeViewProps } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ConversationNodeDefinitionInput } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { QQ_OWNER_MESSAGE, qqOwnerMessage, qqOwnerReceivedFiles, type QqOwnerMessage, type QqOwnerReceivedFile } from '../qq-owner-record.ts'
import { QQ_OWNER_IMAGE_DELIVERY, qqOwnerImageDelivery, type QqOwnerImageDelivery } from '../qq-owner-image-record.ts'
import { QQ_OWNER_MEDIA_DELIVERY, qqOwnerMediaDelivery, type QqMediaRejection, type QqOwnerMediaDelivery } from '../qq-owner-media-record.ts'
import type { AevoraControlKey } from './locales.ts'
import { Button } from './QqControls.tsx'
import { QqReceivedMedia, type ReadQqFile } from './QqReceivedMedia.tsx'
import css from './QqConversation.module.css'

type OwnerMessageData = QqOwnerMessage & { time: number; files?: readonly QqOwnerReceivedFile[] }

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    'aevora-qq-owner': OwnerMessageData
    'aevora-qq-external': ExternalRow
    'aevora-qq-owner-image': OwnerImageRowData
    'aevora-qq-owner-media': OwnerMediaRowData
  }
}

const node: ConversationNodeDefinitionInput<OwnerMessageData & { nativeVisible: boolean }> = {
  kind: 'aevora-qq-owner', target: 'chat',
  match: { [QQ_OWNER_MESSAGE]: event => {
    const data = qqOwnerMessage.safeParse(event.data).data
    return data ? { id: data.nativeMessageId ?? String(event.seq), role: 'start' } : null
  }, 'user/message': event => event.type === 'user/message' && 'aevoraOwnerQq' in event.data.source
    ? { id: String(event.data.id), role: 'update' } : null },
  start: (_context, match) => {
    const line = qqOwnerMessage.parse(match.event.data)
    return { ...line, time: match.event.time, nativeVisible: !!line.nativeMessageId && line.delivery.kind === 'sent' }
  },
  update: (context, match) => match.event.type === 'user/message'
    ? { ...context.state, nativeVisible: true, files: qqOwnerReceivedFiles(match.event.data.source) } : context.state,
  buildViewNode: context => context.start && context.state ? {
    kind: 'aevora-qq-owner', target: 'chat', id: context.id, key: context.key, anchorSeq: context.start.event.seq,
    location: { kind: 'session' }, visibility: context.state.nativeVisible ? 'hidden' : 'visible', data: context.state,
  } : null,
}

const external = z.object({ access: z.literal('external'), sessionId: z.string(), kind: z.enum(['group', 'private']),
  at: z.number(), text: z.string(), delivery: z.discriminatedUnion('kind', [z.object({ kind: z.literal('sent') }),
    z.object({ kind: z.literal('received') }), z.object({ kind: z.literal('legacy'), own: z.boolean().optional() })]) })
type ExternalRow = { text: string; time: number; outgoing: boolean; group: boolean }
const externalNode: ConversationNodeDefinitionInput<ExternalRow> = {
  kind: 'aevora-qq-external', target: 'chat',
  match: { 'plugin:aevora-control/qq-audience-message': event => external.safeParse(event.data).success
    ? { id: String(event.seq), role: 'start' } : null },
  start: (_context, match) => {
    const row = external.parse(match.event.data)
    return { text: row.text, time: row.at, outgoing: row.delivery.kind === 'sent' || (row.delivery.kind === 'legacy' && !!row.delivery.own), group: row.kind === 'group' }
  },
  update: context => context.state,
  buildViewNode: context => context.start && context.state ? { kind: 'aevora-qq-external', target: 'chat', id: context.id, key: context.key,
    anchorSeq: context.start.event.seq, location: { kind: 'session' }, visibility: 'visible', data: context.state } : null,
}
function ExternalMessageRow({ node, label, renderFactorySlot, loadImage }: Pick<ChatNodeViewProps<'aevora-qq-external'>,
  'node' | 'renderFactorySlot' | 'loadImage'> & { label: (key: AevoraControlKey) => string }) {
  return renderFactorySlot('conversation.chat.history-message', { ...node.data, loadImage, sourceLabel: label(node.data.group ? 'qqGroupSource' : 'qqSource') })
}

function OwnerMessageRow({ node, sourceLabel, renderFactorySlot, loadImage }: Pick<ChatNodeViewProps<'aevora-qq-owner'>,
  'node' | 'renderFactorySlot' | 'loadImage'> & { sourceLabel: string }) {
  return renderFactorySlot('conversation.chat.history-message', { outgoing: node.data.delivery.kind === 'sent',
    text: node.data.text, time: node.data.time, sourceLabel, loadImage })
}

type OwnerImageRowData = QqOwnerImageDelivery & { time: number }
const ownerImageNode: ConversationNodeDefinitionInput<OwnerImageRowData> = {
  kind: 'aevora-qq-owner-image', target: 'chat',
  match: { [QQ_OWNER_IMAGE_DELIVERY]: event => {
    const record = qqOwnerImageDelivery.safeParse(event.data).data
    return record ? { id: record.id, role: record.outcome.status === 'pending' ? 'start' : 'update' } : null
  } },
  start: (_context, match) => ({ ...qqOwnerImageDelivery.parse(match.event.data), time: match.event.time }),
  update: (context, match) => context.state && { ...qqOwnerImageDelivery.parse(match.event.data), time: context.state.time },
  buildViewNode: context => context.start && context.state ? {
    kind: 'aevora-qq-owner-image', target: 'chat', id: context.id, key: context.key, anchorSeq: context.start.event.seq,
    location: { kind: 'session' }, visibility: 'visible', data: context.state,
  } : null,
}

const imageOutcome = {
  pending: 'qqUncertain', sent: 'qqImageSent', failed: 'qqImageFailed', unknown: 'qqImageUnknown',
} as const
function SendReceipt({ title, receipt }: { title: string; receipt: string }) {
  const [show, setShow] = useState(false)
  return <div>
    <Button aria-expanded={show} onClick={() => setShow(!show)}>{title}</Button>
    {show && <code>{receipt}</code>}
  </div>
}

function OwnerImageDeliveryRow({ node, label, renderFactorySlot, loadImage }:
  Pick<ChatNodeViewProps<'aevora-qq-owner-image'>, 'node' | 'loadImage' | 'renderFactorySlot'>
  & { label: (key: AevoraControlKey) => string }) {
  const { attachment, outcome, time } = node.data
  return <div className={css.qqImageDelivery}>
    {renderFactorySlot('conversation.chat.user.content', {
      content: { text: '', attachments: [{ type: 'image', image: { attachment } }], extraBlocks: [] },
      loadImage, facts: {},
    })}
    {renderFactorySlot('conversation.chat.history-message', { outgoing: true, text: label(imageOutcome[outcome.status]),
      time, sourceLabel: label('qqSource'), loadImage })}
    {outcome.status === 'sent' && <SendReceipt title={label('qqImageReceipt')} receipt={outcome.receipt} />}
  </div>
}

type OwnerMediaRowData = QqOwnerMediaDelivery & { time: number }
const ownerMediaNode: ConversationNodeDefinitionInput<OwnerMediaRowData> = {
  kind: 'aevora-qq-owner-media', target: 'chat',
  match: { [QQ_OWNER_MEDIA_DELIVERY]: event => {
    const data = qqOwnerMediaDelivery.safeParse(event.data).data
    // A pre-upload refusal is the only record for its id. A result updates the existing row when there was a reservation.
    return data ? { id: data.id, role: 'start' } : null
  } },
  start: (_context, match) => ({ ...qqOwnerMediaDelivery.parse(match.event.data), time: match.event.time }),
  update: (context, match) => context.state && { ...qqOwnerMediaDelivery.parse(match.event.data), time: context.state.time },
  buildViewNode: context => context.start && context.state ? {
    kind: 'aevora-qq-owner-media', target: 'chat', id: context.id, key: context.key, anchorSeq: context.start.event.seq,
    location: { kind: 'session' }, visibility: 'visible', data: context.state,
  } : null,
}

const mediaFailure = {
  'turn-incomplete': 'qqMediaIncomplete', 'no-result': 'qqMediaNoResult', 'source-unavailable': 'qqMediaSourceUnavailable',
  'media-invalid': 'qqMediaInvalid', limit: 'qqMediaLimit', 'voice-unavailable': 'qqMediaVoiceUnavailable',
  'binding-changed': 'qqMediaBindingChanged', 'connection-unavailable': 'qqMediaConnection',
  'platform-rejected': 'qqMediaRejected', 'file-unavailable': 'qqMediaFileUnavailable',
} satisfies Record<QqMediaRejection, AevoraControlKey>

function OwnerMediaDeliveryRow({ node, label, renderFactorySlot, loadImage }:
  Pick<ChatNodeViewProps<'aevora-qq-owner-media'>, 'node' | 'loadImage' | 'renderFactorySlot'>
  & { label: (key: AevoraControlKey) => string }) {
  const { fileName, media, outcome, time } = node.data
  const name = media?.name ?? fileName
  const summary = outcome.status === 'failed' ? mediaFailure[outcome.reason]
    : outcome.status === 'sent' ? 'qqMediaSent' : 'qqMediaUnknown'
  return <div className={css.qqImageDelivery}>
    {media?.bytes.storage === 'image' && renderFactorySlot('conversation.chat.user.content', {
      content: { text: '', attachments: [{ type: 'image', image: { attachment: media.bytes.ref } }], extraBlocks: [] },
      loadImage, facts: {},
    })}
    {renderFactorySlot('conversation.chat.history-message', { outgoing: true, text: [name, label(summary)].filter(Boolean).join('\n'),
      time, sourceLabel: label('qqSource'), loadImage })}
    {outcome.status === 'sent' && <SendReceipt title={label('qqMediaReceipt')} receipt={outcome.receipt} />}
  </div>
}

function SourceLabel({ messageId, useChat, label, contextKey, read }: PropsRuntime<'conversation.chat.reply-source'> & {
  label: (key: AevoraControlKey) => string; contextKey: Context['uiConversation']['contextKey']; read: ReadQqFile
}) {
  const entry = useChat(snapshot => snapshot.nodes.get(contextKey('aevora-qq-owner', messageId)))
  if (entry?.kind !== 'aevora-qq-owner') return null
  const { sessionId, files } = entry.data as OwnerMessageData
  return <span className={css.receivedSource}>
    <span>{label('qqSource')}</span>
    {files?.map((file, index) => <QqReceivedMedia key={`${index}:${file.original.attachmentId}`} file={file} label={label}
      load={(playback, signal) => read(sessionId, messageId, index, playback, signal)} />)}
  </span>
}

/** @param ctx - Desktop conversation registry. @param t - Current locale binding. @param read - Authorized original media reader. */
export function installQqOwnerRows(ctx: Context, t: (key: AevoraControlKey) => string, read: ReadQqFile): void {
  for (const name of ['conversation.chat.user-source', 'conversation.chat.reply-source'] as const) {
    ctx.slots.inject(name, () => ctx.slots.register({ name, id: 'aevora-qq', inject: () => ({ label: t, contextKey: ctx.uiConversation.contextKey, read }) }, SourceLabel))
  }
  ctx.slots.inject('conversation.chat.node', function* () {
    yield ctx.uiConversation.events.register(externalNode)
    yield ctx.slots.register({ name: 'conversation.chat.node', key: 'aevora-qq-external', inject: () => ({ label: t }) }, ExternalMessageRow)
    yield ctx.uiConversation.events.register(node)
    yield ctx.slots.register({ name: 'conversation.chat.node', key: 'aevora-qq-owner', inject: () => ({ sourceLabel: t('qqSource') }) }, OwnerMessageRow)
    yield ctx.uiConversation.events.register(ownerImageNode)
    yield ctx.slots.register({ name: 'conversation.chat.node', key: 'aevora-qq-owner-image', inject: () => ({ label: t }) }, OwnerImageDeliveryRow)
    yield ctx.uiConversation.events.register(ownerMediaNode)
    yield ctx.slots.register({ name: 'conversation.chat.node', key: 'aevora-qq-owner-media', inject: () => ({ label: t }) }, OwnerMediaDeliveryRow)
  })
}
