/** Durable receipts for manually authorized favorite changes in the companion chat. */
import type { Context } from '@deepseek-ai/cordis'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import type { CommandResult } from '@deepseek-ai/dsh-commands'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { DouyinReadError, type DouyinBrowser, type DouyinFavoriteState, type DouyinNoteId } from './douyin-browser.ts'

type FavoriteOperationId = Branded<'AevoraDouyinFavoriteOperationId'>
type UseBrowser = (run: (browser: DouyinBrowser, admit: () => void) => Promise<CommandResult>) => Promise<CommandResult>

const notePrefix = 'https://www.douyin.com/note/'
const noteUrl = z.string().regex(/^https:\/\/www\.douyin\.com\/note\/\d{8,30}$/u)
const favoriteState = z.enum(['saved', 'unsaved'])
const request = z.union([
  z.tuple([z.literal('status'), noteUrl]),
  z.tuple([z.literal('set'), noteUrl, favoriteState, favoriteState, z.uuid()]),
])
const record = z.object({
  sessionId: z.string().min(1),
  url: noteUrl,
  expected: favoriteState,
  desired: favoriteState,
  startedAt: z.number().int().nonnegative(),
  verifiedAt: z.number().int().nonnegative().optional(),
  readback: z.object({
    httpStatus: z.number().int().min(200).max(299),
    statusCode: z.literal(0),
    observed: favoriteState.nullable(),
  }).optional(),
})
type FavoriteRecord = z.infer<typeof record>

const journal = defineDomain({
  name: 'aevora_douyin_favorites',
  version: 1,
  tables: { operations: domainTable<FavoriteOperationId, FavoriteRecord>(record) },
})

function stateLabel(state: DouyinFavoriteState): string {
  return state === 'saved' ? 'Saved' : 'Unsaved'
}

function receipt(id: FavoriteOperationId, operation: FavoriteRecord): CommandResult {
  if (operation.verifiedAt !== undefined) {
    return { kind: 'success', text: `Operation ${id} verified after reopening. ${stateLabel(operation.expected)} → ${stateLabel(operation.desired)}. ${operation.url}` }
  }
  let text = `Operation ${id} has an unconfirmed result.`
  const readback = operation.readback
  if (readback !== undefined) {
    text += ` Platform response was HTTP ${readback.httpStatus} with status_code=${readback.statusCode}.`
    text += readback.observed === null
      ? ' No favorite state was verifiable on the reopened note.'
      : ` The reopened note showed ${stateLabel(readback.observed)}.`
  }
  return { kind: 'error', text: `${text} Check the current favorite state for ${operation.url}.` }
}

/** Open the Profile journal used by human-only favorite commands.
 * @param ctx - Host that owns the dedicated browser and the storage backend.
 * @returns The command handler and the journal's disposer.
 */
export async function openDouyinFavorites(ctx: Context) {
  const domain = await ctx.storageDomain.open(journal)
  const operations = domain.table('operations')
  return {
    close: () => domain.close(),
    async execute(sessionId: SessionId, input: string, useBrowser: UseBrowser): Promise<CommandResult> {
      const parsed = request.safeParse(input.trim().split(/\s+/u))
      if (!parsed.success) return { kind: 'error', text: 'Use favorite status <note-url> or favorite set <note-url> <saved|unsaved> <saved|unsaved> <operation-id>.' }
      const [verb, url, expected, desired, operationId] = parsed.data
      const note = brandString<DouyinNoteId>(url.slice(notePrefix.length))
      if (verb === 'status') {
        return useBrowser(async browser => {
          await browser.openAuthorizedNote(note)
          const state = await browser.favoriteState()
          return { kind: 'success', text: `Favorite state verified. ${stateLabel(state)}. ${url}` }
        })
      }

      if (expected === desired) return { kind: 'error', text: 'Choose a different desired favorite state.' }
      const id = brandString<FavoriteOperationId>(operationId.toLowerCase())
      const prior = operations.get(id)
      if (prior !== undefined) {
        if (prior.sessionId !== sessionId || prior.url !== url || prior.expected !== expected || prior.desired !== desired) {
          throw new DouyinReadError('outside-scope')
        }
        return receipt(id, prior)
      }

      return useBrowser(async (browser, admit) => {
        await browser.openAuthorizedNote(note)
        const before = await browser.favoriteState()
        if (before !== expected) return { kind: 'error', text: `Operation ${id} requires ${stateLabel(expected)}. The page reports ${stateLabel(before)}. ${url}` }
        admit()
        const pending: FavoriteRecord = { sessionId, url, expected, desired, startedAt: Date.now() }
        try {
          await operations.put(id, pending)
        } catch (error) {
          ctx.logger.warn('Could not reserve Douyin favorite operation %s: %s', id, error)
          return { kind: 'error', text: `Saving the reservation for operation ${id} failed before dispatch.` }
        }

        try {
          const result = await browser.setFavorite(expected, desired, admit)
          const outcome = result.kind === 'verified'
            ? { ...pending, verifiedAt: Date.now() }
            : { ...pending, readback: result.readback }
          await operations.put(id, outcome)
          return receipt(id, outcome)
        } catch (error) {
          const detail = error instanceof DouyinReadError ? error.message : 'The browser or receipt could not settle the action.'
          ctx.logger.warn('Douyin favorite operation %s could not be verified: %s', id, error)
          return { kind: 'error', text: `Operation ${id} has an unconfirmed result. ${detail} Check the current favorite state for ${url}.` }
        }
      })
    },
  }
}
