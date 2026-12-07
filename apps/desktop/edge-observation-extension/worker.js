import { parsePairing, approvedUrl, publicVideoId, postTabAudio, invalidatesSource, startTabShare } from './tab-source.js'
import { readVisiblePlayback } from './playback.js'

let pending

async function waitForDesktop(request, attempt) {
  const signal = AbortSignal.any([attempt.controller.signal, AbortSignal.timeout(5000)])
  while (!signal.aborted) {
    const response = await postTabAudio(request, attempt, '/pair', { signal })
    if (response.status === 204) return response.headers.get('X-Aevora-Mode') ?? undefined
    if (response.status !== 409) throw new Error('Desktop declined the pairing')
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  signal.throwIfAborted()
}

async function selectedTab(attempt) {
  const tab = await chrome.tabs.get(attempt.tab)
  if (!tab.active || tab.windowId !== attempt.window || !approvedUrl(tab.url)
    || !(await chrome.windows.get(attempt.window)).focused) throw new Error('The selected tab changed')
  attempt.controller.signal.throwIfAborted()
  return tab
}

async function followPlayback(request, attempt) {
  const signal = attempt.controller.signal
  let documentId
  let revision = 0
  let current
  let upload
  let failed = false
  const kept = new Set()
  try {
    while (!signal.aborted && !failed && kept.size < 2) {
      const before = await selectedTab(attempt)
      const [reading] = await chrome.scripting.executeScript({
        target: { tabId: attempt.tab, frameIds: [0] }, func: readVisiblePlayback,
      })
      const after = await selectedTab(attempt)
      if (reading?.frameId !== 0 || !reading.documentId || (documentId !== undefined && documentId !== reading.documentId)) {
        throw new Error('The paired document changed')
      }
      documentId = reading.documentId
      const observed = before.url === after.url ? reading.result : null
      const now = performance.now()
      const gap = current === undefined ? 0 : now - current.checkedAt
      if (observed?.videoId !== current?.videoId || (observed && current && (
        gap > 1500 || observed.timeMs < current.lastMs || observed.timeMs - current.lastMs > gap * observed.rate + 200
      ))) {
        current?.cancellation.abort()
        revision += gap > 1500 ? 2 : 1
        const mark = revision
        const marker = await postTabAudio(request, attempt, '/playback', { signal, revision: mark, videoId: observed?.videoId })
        if (!marker.ok) throw new Error('Desktop revoked the playback')
        current = observed == null ? undefined : { videoId: observed.videoId, revision: mark, firstAt: now, checkedAt: now,
          firstMs: observed.timeMs, lastMs: observed.timeMs, sent: false, cancellation: new AbortController() }
      }
      if (current && observed) {
        current.checkedAt = now
        current.lastMs = observed.timeMs
        if (!kept.has(current.videoId) && !current.sent && now - current.firstAt >= 650 && current.lastMs > current.firstMs) {
          current.sent = true
          const item = current
          const uploadSignal = AbortSignal.any([signal, item.cancellation.signal])
          upload = postTabAudio(request, attempt, '/fragment', { signal: uploadSignal, revision: item.revision,
            videoId: item.videoId, body: JSON.stringify({ startMs: item.firstMs, endMs: item.lastMs }),
          }).then(response => {
            if (!response.ok) throw new Error('Desktop revoked the interval')
            kept.add(item.videoId)
          }).catch(() => {
            if (uploadSignal.aborted) return
            failed = true
          })
        }
      }
      await new Promise(resolve => setTimeout(resolve, 250))
    }
  } finally {
    current?.cancellation.abort()
    await upload
  }
  if (failed) throw new Error('The playback interval could not be confirmed')
}

async function followReview(request, attempt) {
  const revision = AbortSignal.timeout(25_000)
  const signal = AbortSignal.any([attempt.controller.signal, revision])
  let documentId
  let player
  try {
    while (!signal.aborted) {
      const sample = await readScopedVideo(attempt)
      if (sample === undefined || (documentId !== undefined && documentId !== sample.documentId)) return
      documentId = sample.documentId
      const observed = sample.result
      if (observed != null) {
        if (player !== undefined && player !== observed.videoId) return
        player = observed.videoId
        const response = await postTabAudio(request, attempt, '/review', { signal, videoId: player, review: observed })
        if (!response.ok) return
      } else if (player !== undefined) return
      await new Promise(resolve => setTimeout(resolve, 250))
    }
  } catch (error) {
    if (!signal.aborted) throw error
  }
}

async function readScopedVideo(attempt) {
  const before = await selectedTab(attempt)
  if (publicVideoId(before.url) !== attempt.publicVideoId) return undefined
  const [sample] = await chrome.scripting.executeScript({
    target: { tabId: attempt.tab, frameIds: [0] }, func: readVisiblePlayback, args: [true],
  })
  const after = await selectedTab(attempt)
  return publicVideoId(after.url) === attempt.publicVideoId && sample?.frameId === 0 && sample.documentId ? sample : undefined
}

async function takeTabFrame(request, attempt) {
  const signal = attempt.controller.signal
  const deadline = performance.now() + 3500
  let before = await readScopedVideo(attempt)
  while (before !== undefined && before.result == null && performance.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 200))
    before = await readScopedVideo(attempt)
  }
  if (before?.result?.playing !== false) throw new Error('Pause the approved public player before capturing')
  signal.throwIfAborted()
  const url = await chrome.tabs.captureVisibleTab(attempt.window, { format: 'jpeg', quality: 80 })
  const after = await readScopedVideo(attempt)
  if (after?.documentId !== before.documentId || after.result?.playing !== false || after.result.videoId !== before.result.videoId
    || after.result.timeMs !== before.result.timeMs || !url.startsWith('data:image/jpeg;base64,')) {
    throw new Error('The selected playback changed during capture')
  }
  signal.throwIfAborted()
  const frame = await postTabAudio(request, attempt, '/frame', { signal, body: url.slice('data:image/jpeg;base64,'.length) })
  if (!frame.ok) throw new Error('Desktop rejected the tab preview')
}

async function pair(message, respond) {
  const request = parsePairing(message.code)
  if (pending !== undefined || request === undefined || !Number.isInteger(message.id)) {
    respond({ accepted: false })
    return
  }
  const attempt = { tab: message.id, window: undefined, mode: request.mode, following: false, controller: new AbortController() }
  pending = attempt
  let accepted = false
  let paired = false
  let stage = 'window'
  try {
    const tab = await chrome.tabs.get(message.id)
    if (!tab.active || !approvedUrl(tab.url)) throw new Error('Select the approved tab')
    attempt.window = tab.windowId
    if (request.mode === 'playback-review' || request.mode === 'tab-frame') {
      attempt.publicVideoId = publicVideoId(tab.url)
      if (attempt.publicVideoId === undefined) throw new Error('Select the public video page')
    }
    await chrome.action.setBadgeText({ tabId: tab.id, text: '' })
    accepted = true
    respond({ accepted: true })

    stage = 'desktop'
    const mode = await waitForDesktop(request, attempt)
    paired = true
    if (mode !== request.mode) throw new Error('Desktop returned a different observation mode')

    if (request.mode !== undefined) {
      stage = 'playback'
      attempt.following = true
      if (request.mode === 'playback-review') await followReview(request, attempt)
      else if (request.mode === 'tab-frame') await takeTabFrame(request, attempt)
      else await followPlayback(request, attempt)
      return
    }
    stage = 'capture'
    if (!await chrome.offscreen.hasDocument()) {
      await chrome.offscreen.createDocument({
        url: 'offscreen.html',
        reasons: ['USER_MEDIA'],
        justification: 'Play the approved Edge tab audio locally while sharing it with Aevora.',
      })
    }
    const currentTab = await selectedTab(attempt)
    if (currentTab.url !== tab.url) throw new Error('The selected tab changed')
    attempt.controller.signal.throwIfAborted()
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id })
    attempt.controller.signal.throwIfAborted()
    stage = 'first-audio'
    const result = await chrome.runtime.sendMessage({
      command: 'start-aevora-audio', tab: tab.id, window: tab.windowId, streamId, request,
    })
    if (result?.ok !== true) throw new Error('No audio received by Desktop')
    paired = false
  } catch {
    if (!accepted) respond({ accepted: false })
    else if (!attempt.controller.signal.aborted) {
      console.warn('Aevora tab connection failed at ' + stage)
      await chrome.action.setBadgeText({ tabId: attempt.tab, text: '!' }).catch(() => undefined)
    }
  } finally {
    if (paired) await postTabAudio(request, attempt, '/stop').catch(() => undefined)
    pending = undefined
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.url !== chrome.runtime.getURL('popup.html')) return false
  if (message.command === 'end-aevora-audio') pending?.controller.abort()
  if (message.command !== 'pair-tab') return false
  void pair(message, respond)
  return true
})

function sourceChanged(change) {
  if (pending !== undefined && (change.kind !== 'focused' || pending.following)
    && invalidatesSource(pending, change)) pending.controller.abort()
  startTabShare(chrome, change)
}

chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
  sourceChanged({ kind: 'activated', tab: tabId, window: windowId })
})
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === 'loading' || (change.url !== undefined && (pending?.mode === undefined || !approvedUrl(change.url)
    || (pending.publicVideoId !== undefined && publicVideoId(change.url) !== pending.publicVideoId)))) {
    sourceChanged({ kind: 'changed', tab: tabId })
  }
})
chrome.tabs.onRemoved.addListener(tabId => {
  sourceChanged({ kind: 'changed', tab: tabId })
})
chrome.windows.onFocusChanged.addListener(windowId => {
  sourceChanged({ kind: 'focused', window: windowId })
})
