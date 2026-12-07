/** HTTPS CONNECT transport for one anonymously read page. */
import { addAbortListener } from 'node:events'
import type { LookupFunction } from 'node:net'
import { Client, ProxyAgent } from 'undici'

/**
 * @param proxy - Proxy URL selected by the Profile's HTTP routing policy.
 * @returns Whether the proxy accepts an HTTP CONNECT tunnel.
 */
export function supportsActivityProxy(proxy: string): boolean {
  const url = URL.parse(proxy)
  return url?.protocol === 'http:' || url?.protocol === 'https:'
}

/**
 * Resolve the approved hostname locally, then tunnel to that checked address while retaining the page's TLS identity.
 * @param url - Exact approved HTTPS page on its default port.
 * @param proxy - Configured HTTP or HTTPS proxy, including any proxy-only credentials.
 * @param lookupPublic - Rejects a hostname if any of its resolved addresses are non-public.
 * @param signal - Whole-read deadline and caller cancellation, including DNS resolution.
 * @returns The caller-owned transport for this one page.
 */
export async function activityProxy(url: URL, proxy: string, lookupPublic: LookupFunction, signal: AbortSignal): Promise<ProxyAgent> {
  if (!supportsActivityProxy(proxy) || url.protocol !== 'https:' || url.port) throw new Error('Unsupported reading proxy route.')
  signal.throwIfAborted()
  const authority = await new Promise<string>((resolve, reject) => {
    const aborted = addAbortListener(signal, () => reject(signal.reason))
    lookupPublic(url.hostname, { family: 0, all: false }, (error, address, family) => {
      aborted[Symbol.dispose]()
      if (error) reject(error)
      else if (typeof address !== 'string') reject(new Error('Expected one approved public address.'))
      else resolve(family === 6 ? '[' + address + ']:443' : address + ':443')
    })
  })
  signal.throwIfAborted()
  return new ProxyAgent({
    uri: proxy,
    requestTls: { servername: url.hostname },
    clientFactory: (origin, options) => new Client(origin.origin, options).compose(dispatch => (request, handler) => {
      if (request.method !== 'CONNECT' || request.path !== url.hostname + ':443'
        || !request.headers || Array.isArray(request.headers) || Symbol.iterator in request.headers) {
        throw new Error('Unexpected proxy tunnel request.')
      }
      return dispatch({ ...request, path: authority, headers: { ...request.headers, host: authority } }, handler)
    }),
  })
}
