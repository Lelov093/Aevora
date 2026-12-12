/** Fixed document retrieval and evidence extraction for the observation command. @module */
import { lookup } from 'node:dns'
import { writeFile } from 'node:fs/promises'
import type { LookupFunction } from 'node:net'
import { isAbsolute } from 'node:path'
import { proxyRouteFor } from '@deepseek-ai/dsh-http-proxy'
import { pageExcerpt } from '@deepseek-ai/dsh-tool-web'
import { HttpFetchProvider } from '@deepseek-ai/dsh-web-fetch-http'
import ipaddr from 'ipaddr.js'
import { Client } from 'undici'
import { activityProxy, supportsActivityProxy } from './activity-proxy.ts'

const PUBLIC_URL = 'https://www.rfc-editor.org/rfc/rfc7009.txt'
const RESPONSE_BYTES = 64 * 1024
const TITLE = 'RFC 7009 — OAuth 2.0 Token Revocation'
const SECTION = '2.1. Revocation Request'

/** Exact destination admitted by the connector configuration. */
export type ObservationTarget =
  | { readonly kind: 'public'; readonly url: URL; readonly directTrialReceipt?: string }
  | { readonly kind: 'fixture'; readonly url: URL }

/**
 * Resolve the fixed public document or an explicitly configured loopback fixture.
 * @param fixtureUrl - exact fixture URL if the test-only mode is active.
 * @param directTrialReceipt - optional absolute path to reserve a single operator-approved direct attempt.
 * @returns the destination and its connection policy.
 */
export function resolveTarget(fixtureUrl?: string, directTrialReceipt?: string): ObservationTarget {
  if (directTrialReceipt !== undefined && (fixtureUrl !== undefined || !isAbsolute(directTrialReceipt))) {
    throw new Error('A direct observation trial requires the fixed RFC and an absolute receipt path.')
  }
  if (fixtureUrl === undefined) {
    return { kind: 'public', url: new URL(PUBLIC_URL), ...directTrialReceipt === undefined ? {} : { directTrialReceipt } }
  }
  const url = new URL(fixtureUrl)
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.port === ''
    || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== ''
    || url.href !== fixtureUrl || url.href.length > 2_048) {
    throw new Error('Observation fixture requires a canonical loopback HTTP URL with a port and no credentials, query or fragment.')
  }
  return { kind: 'fixture', url }
}

/** Expected observation failure with text safe for the conversation. */
export class ObservationError extends Error {}

async function reserveDirectTrial(path: string): Promise<void> {
  try {
    await writeFile(path, '', { flag: 'wx', mode: 0o600 })
  } catch (error: unknown) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST') {
      throw new ObservationError('The approved direct observation attempt has already been used.')
    }
    throw new ObservationError('The direct observation attempt could not be reserved.')
  }
}

const lookupPublic: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { all: true }, (error, records) => {
    if (error) {
      callback(error, '')
      return
    }
    if (records.some(record => ipaddr.process(record.address).range() !== 'unicast')) {
      callback(new ObservationError('The approved hostname resolved to a non-public address.'), '')
      return
    }
    const eligible = options.family ? records.filter(record => record.family === options.family) : records
    const first = eligible[0]
    if (first === undefined) {
      callback(new ObservationError('No public address is available for the approved hostname.'), '')
    } else if (options.all) {
      callback(null, eligible)
    } else {
      callback(null, first.address, first.family)
    }
  })
}

async function fetchPage(target: ObservationTarget | { kind: 'activity'; url: URL }, signal: AbortSignal) {
  signal.throwIfAborted()
  const directTrial = target.kind === 'public' ? target.directTrialReceipt : undefined
  if (directTrial !== undefined) {
    if (target.url.href !== PUBLIC_URL) throw new ObservationError('The direct trial requires the approved RFC URL.')
    await reserveDirectTrial(directTrial)
    signal.throwIfAborted()
  }
  const route = directTrial === undefined ? proxyRouteFor(target.url) : undefined
  if (route?.proxied && target.kind !== 'activity') {
    throw new ObservationError('The active proxy cannot verify the observation destination address.')
  }
  const dispatcher = route?.proxied ? await activityProxy(target.url, route.proxy, lookupPublic, signal) : new Client(target.url.origin, {
    pipelining: 0,
    maxRequestsPerClient: 1,
    ...target.kind !== 'fixture' ? { connect: { lookup: lookupPublic } } : {},
  })
  const provider = new HttpFetchProvider({
    maxResponseBytes: RESPONSE_BYTES,
    maxBodyChars: RESPONSE_BYTES,
    timeoutMs: 10_000,
    maxRedirects: 0,
    userAgent: 'Aevora public document observation',
  }, dispatcher)
  try {
    const result = await provider.fetch({ url: target.url.href }, signal)
    signal.throwIfAborted()
    if (result.url !== target.url.href || result.statusCode !== 200) {
      throw new ObservationError('The source did not return the approved page.')
    }
    return result
  } finally {
    await dispatcher.destroy()
  }
}

async function fetchDocument(target: ObservationTarget, signal: AbortSignal) {
  const result = await fetchPage(target, signal)
  if (result.body.kind !== 'text' || result.truncated) {
    throw new ObservationError('The source did not return a complete, supported document at the approved URL.')
  }
  return { source: result.url, observedAt: new Date().toISOString(), content: result.body.content.replaceAll('\r\n', '\n') }
}

function publicPageUrl(input: string): URL | undefined {
  if (input.length > 2048 || !URL.canParse(input)) return
  const url = new URL(input)
  const host = url.hostname.replace(/\.$/u, '')
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.port
    || !host.includes('.') || host.endsWith('.localhost') || host.endsWith('.local')
    || ipaddr.isValid(host) || host.startsWith('[')) return
  return url
}

/** Reader for a user-approved public page, bound to the reading plugin lifetime. */
export interface ActivityPageReader {
  /** @param input - Proposed public HTTPS page. @returns Whether this route can be used without network access. */
  availableFor(input: string): boolean
  /**
   * @param input - Exact page approved for this opportunity.
   * @param signal - Stops the current read.
   * @param scope - A topic check selects its own passage from the bounded rendered document.
   * @returns A passage from the response and its final verified URL.
   */
  read(input: string, signal: AbortSignal, scope?: 'research'): Promise<{ source: string; excerpt: string }>
}

/**
 * @param lifetime - Aborts active reads when the owning plugin is disabled.
 * @returns An anonymous exact-page reader with no credentials or redirect following.
 */
export function activityPageReader(lifetime: AbortSignal): ActivityPageReader {
  return {
    availableFor(input) {
      const url = publicPageUrl(input)
      if (!url) return false
      const route = proxyRouteFor(url)
      return !route.proxied || supportsActivityProxy(route.proxy)
    },
    async read(input, signal, scope) {
      const url = publicPageUrl(input)
      if (!url) throw new ObservationError('A public HTTPS page is required.')
      const active = AbortSignal.any([lifetime, signal, AbortSignal.timeout(10_000)])
      const result = await fetchPage({ kind: 'activity', url }, active)
      active.throwIfAborted()
      const excerpt = pageExcerpt(result.body, RESPONSE_BYTES, scope === 'research' ? RESPONSE_BYTES : 512)
      if (!excerpt) throw new ObservationError('The approved page has no readable text.')
      return { source: result.url, excerpt }
    },
  }
}

/** Anonymous text retrieval at the configured fixed URL, scoped to the loaded Host. */
export interface FixedPageReader {
  readonly url: string
  /** Grant that may consume this reader’s single direct attempt. */
  readonly directGrantId?: string
  /**
   * @param signal - Activity cancellation.
   * @param grantId - Durable grant charged by the Host before dispatch.
   * @returns A short excerpt and its actual source.
   */
  read(signal: AbortSignal, grantId?: string): Promise<{ source: string; excerpt: string }>
}

/**
 * Bind scheduled reads to one source. A command's separate direct-network trial never carries into an activity.
 * @param fixtureUrl - Exact loopback URL in an engineering composition. Omission selects the fixed public RFC.
 * @param lifetime - Stops requests when the providing plugin unloads.
 * @param direct - Optional single-use direct route for one exact grant at the fixed RFC.
 * @returns A reader with a checkable destination and no model or command side effects.
 */
export function fixedPageReader(
  fixtureUrl: string | undefined, lifetime: AbortSignal, direct?: { grantId: string; receipt: string },
): FixedPageReader {
  const target = resolveTarget(fixtureUrl)
  const directTarget = direct && resolveTarget(fixtureUrl, direct.receipt)
  return {
    url: target.url.href,
    ...direct && { directGrantId: direct.grantId },
    async read(signal, grantId) {
      if (direct && grantId !== direct.grantId) throw new ObservationError('The direct route belongs to a different grant.')
      const active = AbortSignal.any([signal, lifetime])
      const document = await fetchDocument(directTarget ?? target, active)
      active.throwIfAborted()
      const excerpt = document.content.trim().slice(0, 512).trimEnd()
      if (!excerpt) throw new ObservationError('The approved document has no text to retain.')
      return { source: document.source, excerpt }
    },
  }
}

/**
 * Retrieve the fixed document for the original observation command.
 * @param target - Destination resolved at plugin load.
 * @param signal - Lifetime of the authorized observation.
 * @returns Source-attributed parameter definitions for the scoped MCP tool.
 */
export async function readObservation(target: ObservationTarget, signal: AbortSignal): Promise<string> {
  const { content: source, observedAt } = await fetchDocument(target, signal)
  const start = source.search(/^[ \t]*2\.1\.[ \t]+Revocation Request[ \t]*$/m)
  const remainder = start < 0 ? '' : source.slice(start)
  const end = remainder.search(/^[ \t]*2\.2\.[ \t]+Revocation Response[ \t]*$/m)
  const section = end < 0 ? '' : remainder.slice(0, end)
  const parameter = /^[ \t]*(token)[ \t]+REQUIRED\./m.exec(section)?.[1]
  const hints = [...section.matchAll(/^[ \t]*\*[ \t]+(access_token|refresh_token):/gm)].map(match => match[1])
  if (parameter === undefined || !hints.includes('access_token') || !hints.includes('refresh_token')) {
    throw new ObservationError('The requested parameter definitions are missing or incomplete.')
  }
  return [
    TITLE, 'Source: ' + target.url.href, 'Section: ' + SECTION, 'Observed at: ' + observedAt,
    'Required parameter: ' + parameter, 'Token type hints: ' + [...new Set(hints)].join(', '),
  ].join('\n')
}
