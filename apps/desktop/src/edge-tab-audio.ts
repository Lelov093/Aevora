/** Authenticated loopback ingress for one paired Edge extension tab. */
import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { EdgeAudioPairing, EdgeFragmentInterval, EdgeReviewPlayback, EdgeTabIdentity,
  ExternalWindowImage } from './external-observation-protocol.ts'

const ORIGIN = 'chrome-extension://jmlhajaccmabdlehdmgghggijpclibdm'
const MAX_CHUNK_BYTES = 128 * 1024
const MAX_INTERVAL_BYTES = 128
const MAX_FRAME_BASE64_BYTES = 2 * 1024 * 1024

/** One admitted playback occurrence in the paired tab. */
export interface EdgeTabPlayback {
  readonly revision: number
  readonly videoId: string
  readonly signal: AbortSignal
  readonly audioChunks: number
}

/** Playback signals from the exact tab paired through the local bridge. */
export interface EdgeTabPlaybackSource {
  readonly tab: EdgeTabIdentity
  readonly signal: AbortSignal
  current(): EdgeTabPlayback | undefined
  subscribe(listener: () => void): () => void
}

/** Temporary audio pairing and the admitted chunk count. */
export interface EdgeTabAudio {
  readonly pairing: EdgeAudioPairing
  readonly chunks: number
  readonly level: number
  readonly closed: boolean
  readonly playback: EdgeTabPlaybackSource | undefined
  stop(): void
}

/** Receiver for a pairing that grants playback facts only. */
interface PlaybackReceiver {
  pair(source: EdgeTabPlaybackSource): Promise<boolean>
  change(source: EdgeTabPlaybackSource, revision: number, item: EdgeTabPlayback | undefined): Promise<boolean>
  fragment(source: EdgeTabPlaybackSource, item: EdgeTabPlayback, interval: EdgeFragmentInterval): Promise<boolean>
}

/** A review receives only the play state of one public video. */
interface ReviewReceiver {
  readonly publicVideoId: string
  pair(): void
  update(playback: EdgeReviewPlayback): boolean
}

/** A one-shot local preview belongs to the exact public video confirmed at pairing. */
interface TabFrameReceiver {
  readonly publicVideoId: string
  accept(image: ExternalWindowImage): boolean
}

function playbackRevision(value: unknown): number | undefined {
  return typeof value === 'string' && /^[1-9]\d{0,9}$/u.test(value) ? Number(value) : undefined
}

function fragmentInterval(body: string): EdgeFragmentInterval | undefined {
  try {
    const value: unknown = JSON.parse(body)
    if (typeof value !== 'object' || value === null || !('startMs' in value) || !('endMs' in value)) return undefined
    const { startMs, endMs } = value
    if (typeof startMs !== 'number' || typeof endMs !== 'number' || !Number.isSafeInteger(startMs)
      || !Number.isSafeInteger(endMs) || startMs < 0 || endMs <= startMs) return undefined
    return { startMs, endMs }
  } catch (_error: unknown) {
    return undefined
  }
}

/**
 * Listen only while the exact approved Edge window can supply the selected input.
 * @param current - Scope check made before pairing and after each body is read.
 * @param receiver - When provided, enables playback intervals and refuses audio uploads.
 * @returns A short-lived local pairing and its disposer.
 */
export async function openEdgeTabAudio(
  current: () => boolean,
  receiver?: PlaybackReceiver | ReviewReceiver | TabFrameReceiver,
): Promise<EdgeTabAudio> {
  const code = randomBytes(24).toString('base64url')
  const headers = { 'Access-Control-Allow-Origin': ORIGIN, 'Cache-Control': 'no-store' }
  const scoped = receiver !== undefined && 'publicVideoId' in receiver ? receiver : undefined
  const review = scoped !== undefined && 'update' in scoped ? scoped : undefined
  const tabFrame = scoped !== undefined && 'accept' in scoped ? scoped : undefined
  const fragments = receiver !== undefined && 'fragment' in receiver ? receiver : undefined
  const lifetime = new AbortController()
  const listeners = new Set<() => void>()
  let tabKey: string | undefined
  let playbackSource: EdgeTabPlaybackSource | undefined
  let revision = 0
  let playback: { readonly mark: EdgeTabPlayback; readonly controller: AbortController; count: number } | undefined
  let chunks = 0
  let level = 0
  let gotFrame = false
  let frameInFlight = false
  function reply(response: ServerResponse, status: number, paired = false): void {
    response.writeHead(status, paired && receiver !== undefined ? { ...headers,
      'X-Aevora-Mode': tabFrame !== undefined ? 'tab-frame' : review !== undefined ? 'playback-review' : 'playback-metadata',
      'Access-Control-Expose-Headers': 'X-Aevora-Mode' } : headers)
    response.end()
  }

  function receiveTabFrame(request: IncomingMessage, response: ServerResponse, target: TabFrameReceiver): void {
    if (gotFrame || frameInFlight || request.url !== '/frame' || request.headers['x-aevora-public-video'] !== target.publicVideoId
      || request.headers['content-type'] !== 'application/octet-stream') { reply(response, 403); return }
    frameInFlight = true
    let size = 0
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_FRAME_BASE64_BYTES) request.destroy()
      else chunks.push(chunk)
    })
    request.once('end', () => {
      if (gotFrame || lifetime.signal.aborted || !current()) { reply(response, 409); return }
      const data = Buffer.concat(chunks).toString('utf8')
      if (!data.startsWith('/9j/') || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(data)) {
        reply(response, 400)
        return
      }
      gotFrame = true
      try {
        const accepted = target.accept({ mediaType: 'image/jpeg', data })
        response.once('finish', stop)
        reply(response, accepted ? 204 : 409)
      } catch (_error: unknown) { fail(response) }
    })
  }
  function updatePlayback(request: IncomingMessage, response: ServerResponse): void {
    const next = playbackRevision(request.headers['x-aevora-playback'])
    const videoId = request.headers['x-aevora-video']
    if (next === undefined || (videoId !== undefined && (typeof videoId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/u.test(videoId)))) {
      reply(response, 400)
      return
    }
    if (next <= revision) { reply(response, 409); return }
    const previous = playback
    revision = next
    playback = undefined
    if (videoId !== undefined) {
      const controller = new AbortController()
      const entry = {
        controller, count: 0,
        mark: { revision: next, videoId, signal: controller.signal, get audioChunks() { return entry.count } },
      }
      playback = entry
    }
    level = 0
    previous?.controller.abort()
    try {
      for (const listener of listeners) listener()
      const source = playbackSource
      if (source === undefined || fragments === undefined) { reply(response, 204); return }
      const marked = playback?.mark
      void fragments.change(source, next, marked).then((accepted) => {
        if (revision !== next || !current() || lifetime.signal.aborted) reply(response, 409)
        else if (accepted) reply(response, 204)
        else fail(response)
      }, () => { fail(response) })
    } catch (_error: unknown) {
      fail(response)
    }
  }

  function fail(response: ServerResponse): void {
    response.once('finish', stop)
    reply(response, 500)
  }

  function receiveFragment(request: IncomingMessage, response: ServerResponse, target: PlaybackReceiver): void {
    const source = playbackSource
    const item = playback?.mark
    if (source === undefined || item === undefined || playbackRevision(request.headers['x-aevora-playback']) !== item.revision
      || request.headers['x-aevora-video'] !== item.videoId) { reply(response, 409); return }
    if (request.headers['content-type'] !== 'application/json') { reply(response, 400); return }
    const body: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_INTERVAL_BYTES) request.destroy()
      else body.push(chunk)
    })
    request.once('end', () => {
      if (item.signal.aborted || source.current() !== item) { reply(response, 409); return }
      const interval = fragmentInterval(Buffer.concat(body).toString('utf8'))
      if (interval === undefined) { reply(response, 400); return }
      void target.fragment(source, item, interval).then((accepted) => {
        reply(response, accepted && source.current() === item ? 204 : 409)
      }, () => {
        if (item.signal.aborted || source.current() !== item) reply(response, 409)
        else fail(response)
      })
    })
  }
  function receive(request: IncomingMessage, response: ServerResponse): void {
    if (request.headers.origin !== ORIGIN || lifetime.signal.aborted) { reply(response, 403); return }
    if (request.method === 'OPTIONS') {
      response.writeHead(204, {
        ...headers,
        'Access-Control-Allow-Methods': 'POST',
        'Access-Control-Allow-Private-Network': 'true',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Aevora-Tab, X-Aevora-Level, X-Aevora-Playback, X-Aevora-Video, '
          + 'X-Aevora-Public-Video, X-Aevora-Position, X-Aevora-Playing',
      })
      response.end()
      return
    }
    const source = request.headers['x-aevora-tab']
    if (request.method !== 'POST' || request.headers.authorization !== 'Bearer ' + code
      || typeof source !== 'string' || !/^\d{1,10}:\d{1,10}$/u.test(source)) {
      reply(response, 403)
      return
    }
    if (request.url === '/pair' && tabKey === undefined) {
      if (scoped !== undefined && request.headers['x-aevora-public-video'] !== scoped.publicVideoId) { reply(response, 403); return }
      if (!current()) { reply(response, 409); return }
      tabKey = source
      const [window, tab] = source.split(':')
      playbackSource = {
        tab: { windowId: Number(window), tabId: Number(tab) }, signal: lifetime.signal,
        current: () => !lifetime.signal.aborted && current() ? playback?.mark : undefined,
        subscribe(listener) {
          if (!lifetime.signal.aborted) listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
      }
      if (review !== undefined) { review.pair(); reply(response, 204, true); return }
      if (tabFrame !== undefined) { reply(response, 204, true); return }
      if (fragments === undefined) { reply(response, 204); return }
      void fragments.pair(playbackSource).then((accepted) => {
        if (accepted && current() && !lifetime.signal.aborted) reply(response, 204, true)
        else fail(response)
      }, () => { fail(response) })
      return
    }
    if (request.url === '/stop' && source === tabKey) {
      response.once('finish', stop)
      reply(response, 204)
      return
    }
    if (source !== tabKey || !current()) { reply(response, 403); return }
    if (tabFrame !== undefined) { receiveTabFrame(request, response, tabFrame); return }
    if (review !== undefined) {
      const { 'x-aevora-public-video': video, 'x-aevora-video': player,
        'x-aevora-position': position, 'x-aevora-playing': playing } = request.headers
      if (request.url !== '/review' || video !== review.publicVideoId || typeof player !== 'string' || !/^edge-\d{1,6}$/u.test(player)
        || typeof position !== 'string' || !/^\d{1,10}$/u.test(position) || (playing !== '0' && playing !== '1')) {
        reply(response, 403)
        return
      }
      try { reply(response, review.update({ player, positionMs: Number(position), playing: playing === '1' }) ? 204 : 409) }
      catch (_error: unknown) { fail(response) }
      return
    }
    if (request.url === '/playback') { updatePlayback(request, response); return }
    if (fragments !== undefined) {
      if (request.url === '/fragment') receiveFragment(request, response, fragments)
      else reply(response, 403)
      return
    }
    if (request.url !== '/audio' || request.headers['content-type'] !== 'application/octet-stream') {
      reply(response, 403)
      return
    }
    const admitted = playback
    const header = request.headers['x-aevora-playback']
    if (revision === 0 ? header !== undefined : admitted === undefined || playbackRevision(header) !== admitted.mark.revision) {
      reply(response, 409)
      return
    }
    const meter = request.headers['x-aevora-level']
    if (typeof meter !== 'string' || !/^\d{1,4}$/u.test(meter) || Number(meter) > 1000) { reply(response, 400); return }
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_CHUNK_BYTES) request.destroy()
    })
    request.once('end', () => {
      if (size === 0 || size > MAX_CHUNK_BYTES || lifetime.signal.aborted || !current()) { reply(response, 403); return }
      if (playback !== admitted || (admitted === undefined && revision !== 0)) { reply(response, 409); return }
      if (admitted !== undefined) admitted.count += 1
      chunks += 1
      level = Number(meter)
      reply(response, 204)
    })
  }
  const server = createServer({ requestTimeout: 4000, headersTimeout: 2000 }, receive)
  function stop(): void {
    if (lifetime.signal.aborted) return
    lifetime.abort()
    const previous = playback
    playback = undefined
    previous?.controller.abort()
    listeners.clear()
    server.close()
    server.closeAllConnections()
  }
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const address = server.address()
  if (address === null || typeof address === 'string') { server.close(); throw new Error('Missing loopback audio address') }
  return {
    pairing: { port: address.port, code },
    get chunks() { return chunks },
    get level() { return level },
    get closed() { return lifetime.signal.aborted },
    get playback() { return playbackSource },
    stop,
  }
}
