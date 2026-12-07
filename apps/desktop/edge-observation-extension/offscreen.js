import { invalidatesSource, postTabAudio } from './tab-source.js'

let active
function stop() {
  const share = active
  active = undefined
  if (share === undefined) return
  share.controller.abort()
  void postTabAudio(share.request, share, '/stop').catch(() => undefined)
  if (share.recorder?.state === 'recording') share.recorder.stop()
  share.stream?.getTracks().forEach(track => track.stop())
  void share.context?.close().catch(() => undefined)
}

async function start(message) {
  stop()
  const controller = new AbortController()
  const share = { controller, request: message.request, tab: message.tab, window: message.window, inFlight: false }
  active = share
  const firstChunk = Promise.withResolvers()
  const cancelled = new Promise(resolve => {
    controller.signal.addEventListener('abort', () => resolve(undefined), { once: true })
  })
  const startupTimer = setTimeout(() => { if (active === share) stop() }, 5000)

  try {
    const opening = navigator.mediaDevices.getUserMedia({
      video: false,
      audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: message.streamId } },
    }).then(stream => {
      if (active === share) return stream
      stream.getTracks().forEach(track => track.stop())
      return undefined
    })
    const stream = await Promise.race([opening, cancelled])
    if (stream === undefined) return false
    if (stream.getVideoTracks().length !== 0 || stream.getAudioTracks().length !== 1) {
      stream.getTracks().forEach(track => track.stop())
      throw new Error('A single audio track is required')
    }
    share.stream = stream
    const context = new AudioContext()
    share.context = context
    const source = context.createMediaStreamSource(stream)
    const meter = context.createAnalyser()
    meter.fftSize = 256
    const samples = new Float32Array(meter.fftSize)
    source.connect(meter).connect(context.destination)
    await Promise.race([context.resume(), cancelled])
    controller.signal.throwIfAborted()
    const recorder = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' })
    share.recorder = recorder
    recorder.addEventListener('dataavailable', event => {
      if (active !== share || event.data.size === 0) return
      if (share.inFlight) { stop(); return }
      share.inFlight = true
      meter.getFloatTimeDomainData(samples)
      const sum = samples.reduce((acc, value) => acc + value * value, 0)
      const level = Math.min(1000, Math.round(1000 * Math.sqrt(sum / samples.length)))
      void postTabAudio(share.request, share, '/audio', { body: event.data, signal: controller.signal, level })
        .then(response => {
          if (response.status !== 204) throw new Error('Audio authorization is no longer valid')
          firstChunk.resolve(true)
        }).catch(() => {
          if (active === share) stop()
        }).finally(() => { share.inFlight = false })
    })
    stream.getAudioTracks()[0].addEventListener('ended', () => { if (active === share) stop() })
    recorder.start(750)
    return await Promise.race([firstChunk.promise, cancelled]) === true
  } catch {
    if (active === share) stop()
    return false
  } finally {
    clearTimeout(startupTimer)
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return false
  if (message.command === 'start-aevora-audio' && sender.tab === undefined
    && (sender.url === undefined || sender.url === chrome.runtime.getURL('worker.js'))) {
    void start(message).then(ok => respond({ ok }))
    return true
  }
  if ((message.command === 'end-aevora-audio' && sender.url === chrome.runtime.getURL('popup.html'))
    || (message.command === 'edge-source-changed' && active !== undefined && invalidatesSource(active, message.change))) {
    stop()
  }
  return false
})
