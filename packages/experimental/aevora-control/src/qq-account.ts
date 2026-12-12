/** QQ connection settings and credential selection for the single gateway in a Profile. */
import { randomBytes } from 'node:crypto'
import { credentialRef, type CredentialProvider, type CredentialRef } from '@deepseek-ai/dsh-credentials'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { z } from 'zod'
import type { QqConnectionProblem } from './qq-social-types.ts'

const app = z.string().regex(/^\d{1,32}$/u)
const owner = z.object({ partner: z.string(), appId: app })
const binding = owner.extend({ slot: z.string().regex(/^[0-9a-f]{32}$/u).optional() })

/** Older records use the AppID reference. Disconnecting keeps the saved references for later reconnection. */
export const qqAccountSchema = owner.extend({
  enabled: z.boolean(), revision: z.int(), credentials: z.array(binding).optional(),
})

/** Only credential selectors are persisted alongside the account. */
export type QqAccount = z.infer<typeof qqAccountSchema>
type Binding = z.infer<typeof binding>
type Change = Pick<QqAccount, 'partner' | 'appId' | 'enabled'> & { expectedRevision: number; secret?: string | undefined }

function sameOwner(a: Binding, b: Binding) {
  return a.partner === b.partner && a.appId === b.appId
}

function reference({ appId, slot }: Binding): CredentialRef {
  return credentialRef('AEVORA_QQBOT_SECRET_' + appId + (slot ? '_' + slot : ''))
}

/**
 * @param account - Account committed by this Profile.
 * @returns The current credential reference, including the original AppID key for legacy records.
 */
export function qqCredential(account: QqAccount): CredentialRef {
  const saved = account.credentials?.find(entry => sameOwner(entry, account))
  if (account.credentials && !saved) throw refusal('missing')
  return reference(saved ?? account)
}

function refusal(reason: QqConnectionProblem) {
  return new RemoteError('aevora/qq-connection', 'QQ connection: ' + reason, { reason })
}

function readAccount(table: KvTable<string, QqAccount>) {
  try {
    return table.get('bot')
  } catch (error) {
    // The storage domain rejects reads after an indeterminate write. The candidate may be live.
    throw refusal('unconfirmed')
  }
}

async function discard(credentials: CredentialProvider, ref: CredentialRef) {
  try {
    await credentials.unset(ref)
  } catch (error) {
    throw refusal('cleanup')
  }
}

/**
 * Keep the effective reference unchanged until the account write commits. Call within the QQ writer queue.
 * @param table - Profile's account table.
 * @param credentials - Provider that owns all secret values.
 * @param change - Requested connection and displayed revision.
 * @param current - Whether the owner, selection and invocation still permit the change.
 * @returns The confirmed account to use for the gateway.
 */
export async function saveQqAccount(table: KvTable<string, QqAccount>, credentials: CredentialProvider,
  change: Change, current: () => boolean): Promise<QqAccount> {
  const { partner, appId, enabled, expectedRevision, secret } = change
  const old = readAccount(table)
  function check(account: QqAccount | undefined) {
    if (!current() || (account?.revision ?? 0) !== expectedRevision) throw refusal('changed')
    if (account?.enabled && account.partner !== partner) throw refusal('occupied')
    if (!app.safeParse(appId).success || (!enabled && (secret || !account || !sameOwner(account, change)))) throw refusal('app-id')
    if (account?.appId !== old?.appId || account?.partner !== old?.partner || account?.enabled !== old?.enabled) throw refusal('changed')
  }
  check(old)
  if (secret && !secret.trim()) throw refusal('missing')
  const saved = old?.credentials ?? (old ? [{ partner: old.partner, appId: old.appId }] : [])
  const prior = saved.find(entry => sameOwner(entry, change))
  if (enabled && !secret && !prior && saved.some(entry => entry.appId === appId)) throw refusal('missing')
  const next: Binding = secret ? { partner, appId, slot: randomBytes(16).toString('hex') } : prior ?? { partner, appId }
  const account: QqAccount = { partner, appId, enabled, revision: expectedRevision + 1,
    credentials: [...saved.filter(entry => !sameOwner(entry, next)), next] }
  const ref = reference(next)
  if (enabled) {
    let configured: boolean
    try {
      if (secret) await credentials.set(ref, secret)
      const resolved = await credentials.resolve(ref)
      configured = !!resolved && (!secret || resolved.value === secret)
    } catch (error) {
      if (secret) await discard(credentials, ref)
      throw refusal('credential')
    }
    if (!configured) {
      if (secret) await discard(credentials, ref)
      throw refusal(secret ? 'credential' : 'missing')
    }
  }
  try {
    check(readAccount(table))
  } catch (error) {
    if (secret) await discard(credentials, ref)
    throw error
  }
  try {
    await table.put('bot', account)
  } catch (error) {
    const actual = readAccount(table)
    if (actual && sameOwner(actual, account) && actual.revision === account.revision
      && actual.enabled === enabled && qqCredential(actual) === ref) return actual
    if (actual?.revision !== old?.revision || (secret && actual?.credentials?.some(entry => reference(entry) === ref))) {
      throw refusal('unconfirmed')
    }
    if (secret) await discard(credentials, ref)
    throw refusal('storage')
  }
  return account
}
