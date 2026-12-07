/** Parse a pairing that can only connect back to the local Desktop bridge. */
export function parsePairing(input) {
  if (typeof input !== 'string') return undefined
  const match = /^(p:|r:|f:)?(\d{1,5}):([A-Za-z0-9_-]{32})$/u.exec(input)
  if (match === null) return undefined
  const port = Number(match[2])
  if (port < 1 || port > 65535) return undefined
  const mode = { 'r:': 'playback-review', 'p:': 'playback-metadata', 'f:': 'tab-frame' }[match[1]]
  return { port, code: match[3], ...(mode === undefined ? {} : { mode }) }
}

/** Identify a public video page without relaying its URL or query. */
export function publicVideoId(value) {
  return approvedUrl(value) ? /^\/video\/(\d{16,21})\/?$/u.exec(new URL(value).pathname)?.[1] : undefined
}

/** Allow the intended public Douyin site. */
export function approvedUrl(value) {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && ['douyin.com', 'www.douyin.com'].includes(url.hostname)
      && !/\/(?:login|passport|user|message|pay)(?:\/|$)/iu.test(url.pathname)
  } catch {
    return false
  }
}

/** Send one control request or ephemeral audio chunk to the Desktop on loopback. */
export function postTabAudio(request, source, path, { signal, body, level, revision, videoId, review } = {}) {
  return fetch('http://127.0.0.1:' + request.port + path, {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: 'Bearer ' + request.code,
      'X-Aevora-Tab': String(source.window) + ':' + String(source.tab),
      ...(body === undefined ? {} : { 'Content-Type': path === '/fragment' ? 'application/json' : 'application/octet-stream' }),
      ...(level === undefined ? {} : { 'X-Aevora-Level': String(level) }),
      ...(revision === undefined ? {} : { 'X-Aevora-Playback': String(revision) }),
      ...(videoId === undefined ? {} : { 'X-Aevora-Video': videoId }),
      ...(source.publicVideoId === undefined ? {} : { 'X-Aevora-Public-Video': source.publicVideoId }),
      ...(review === undefined ? {} : { 'X-Aevora-Position': String(review.timeMs), 'X-Aevora-Playing': review.playing ? '1' : '0' }),
    },
    body,
    signal: AbortSignal.any([...(signal === undefined ? [] : [signal]), AbortSignal.timeout(3500)]),
  })
}

/** Relay source-lifetime events to an offscreen receiver if it exists. */
export function startTabShare(chromeApi, change) {
  void chromeApi.runtime.sendMessage({ command: 'edge-source-changed', change }).catch(() => undefined)
}

/** Check whether a browser event invalidates the paired source. */
export function invalidatesSource(source, change) {
  if (change.kind === 'changed') return change.tab === source.tab
  if (change.kind === 'focused') return change.window !== source.window
  return change.window === source.window && change.tab !== source.tab
}
