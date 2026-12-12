/** Persisted companion diary entries and paragraph replies. */
import { z } from 'zod'
import type {} from '@deepseek-ai/dsh-session/types'

/** Session event rendered by the diary reader. */
export const DIARY_PAGE = 'plugin:aevora-control/diary-page' as const
/** Autonomous entries are visible in the library without adding a chat row. */
export const PRIVATE_DIARY_PAGE = 'plugin:aevora-control/private-diary' as const
/** One explicitly budgeted opportunity for a future reading in this chat. */
export const DIARY_PERMISSION = 'plugin:aevora-control/diary-permission' as const
/** The model selection and limits approved when the opportunity was armed. */
export const diaryPermission = z.discriminatedUnion('state', [
  z.object({ state: z.literal('armed'), id: z.string(), provider: z.string(), model: z.string(), inputTokens: z.int().positive(), outputTokens: z.int().positive() }),
  z.object({ state: z.literal('cancelled') }),
  z.object({ state: z.literal('skipped'), id: z.string(), usage: z.object({ input: z.int().nonnegative(), output: z.int().nonnegative() }).optional() }),
])
/** One reserved model invocation with its original evidence and selection. */
export const DIARY_REQUEST = 'plugin:aevora-control/diary-request' as const
const sourceUrl = z.url({ protocol: /^https?$/ })
const diarySource = z.object({
  kind: z.enum(['user', 'companion', 'reading', 'activity']), seq: z.int().nonnegative(), at: z.iso.datetime(),
  url: sourceUrl.optional(), label: z.string().min(1).optional(),
})
/** One experience in the diary owner's Session. Tool activities carry the tool name alone. */
export type DiarySource = z.infer<typeof diarySource>
/** Stored recall choice for an original diary page. */
export const diaryChoice = z.object({ id: z.string(), enabled: z.boolean(), revision: z.int().positive() })
/** A completed display record belonging to the Session that contains it. */
export const diaryPage = z.object({
  id: z.string(), readSeq: z.int().nonnegative(), readAt: z.iso.datetime(), writtenAt: z.iso.datetime(),
  author: z.string(), url: sourceUrl.optional(), paragraphs: z.array(z.string().min(1)).min(1),
  day: z.iso.date().optional(), sources: z.array(diarySource).nonempty().optional(), recall: z.literal('candidate').optional(),
  followup: z.object({ paragraph: z.int().positive(), quote: z.string(), question: z.string() }).optional(),
  usage: z.object({ input: z.int().nonnegative(), output: z.int().nonnegative() }).optional(),
}).refine(page => page.day ? !!page.sources : !!page.url && !page.sources)
/** Diary data shared by the Host command and Chat reader. */
export type DiaryPage = z.infer<typeof diaryPage>

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    /** Selected model, bounded input and evidence used to write one diary response. */
    'plugin:aevora-control/diary-request': {
      id: string; key: string; provider: string; model: string; effort: string; outputLimit: number; input: string
    }
    /** Current recall preference for one original diary in this Session. */
    'plugin:aevora-control/diary-context-choice': z.infer<typeof diaryChoice>
    /** Diary entry or paragraph reply, including corrections grounded in the saved reading. */
    'plugin:aevora-control/diary-page': DiaryPage
    /** A diary kept on the library shelf. */
    'plugin:aevora-control/private-diary': DiaryPage
    /** Session-local consent for one future model decision. */
    'plugin:aevora-control/diary-permission': z.infer<typeof diaryPermission>
  }
}
