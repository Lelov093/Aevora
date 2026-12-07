/** One scoped Feishu credential exchange and message creation. @module */

import { z } from 'zod'
import type { PrepareFeishuTransport } from './outbound.ts'

const scope = 'im:message:send_as_bot'
const tokenUrl = 'https://accounts.feishu.cn/oauth/v3/token'
const messageUrl = 'https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id'
const maxResponseBytes = 64 * 1024
const tokenSchema = z.object({
  access_token: z.string().min(1).regex(/^[A-Za-z0-9._~+/=-]+$/),
  token_type: z.string().regex(/^bearer$/i),
  scope: z.literal(scope),
})

async function readJson(response: Response): Promise<unknown> {
  if (response.body === null) return undefined
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let text = ''
  let bytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return JSON.parse(text + decoder.decode())
      bytes += value.byteLength
      if (bytes > maxResponseBytes) return undefined
      text += decoder.decode(value, { stream: true })
    }
  } catch (_error) {
    return undefined
  } finally {
    await reader.cancel().catch((_error: unknown) => {
      // The body can already be closed or failed when releasing the reader.
    })
    reader.releaseLock()
  }
}

/**
 * Create the approved binding's live sender. Exchange the credential only when
 * called, and return no sender if Feishu does not grant the exact scope.
 * @param appId - the verified self-built app.
 * @param appSecret - credential resolved by the Host.
 * @param fetcher - Host fetch, replaced by a keyless fixture in tests.
 * @returns a credential exchange that cannot issue a message creation request.
 */
export function prepareFeishuTransport(appId: string, appSecret: string, fetcher = fetch): PrepareFeishuTransport {
  return async (signal) => {
    try {
      signal.throwIfAborted()
      const form = new URLSearchParams({ grant_type: 'client_credentials', client_id: appId, client_secret: appSecret, scope })
      const response = await fetcher(tokenUrl, { method: 'POST', body: form, redirect: 'error', signal })
      const payload = await readJson(response)
      const token = tokenSchema.safeParse(payload).data
      if (!response.ok || token === undefined || signal.aborted) return undefined
      return async (request, dispatchSignal) => {
        dispatchSignal.throwIfAborted()
        const receipt = await fetcher(messageUrl, {
          method: 'POST', redirect: 'error', signal: dispatchSignal,
          headers: { 'Authorization': 'Bearer ' + token.access_token, 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify(request.body),
        })
        return { status: receipt.status, body: await readJson(receipt) }
      }
    } catch (_error) {
      return undefined
    }
  }
}
