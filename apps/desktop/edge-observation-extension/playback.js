/** The selected tab's isolated world returns only a local media identity and position. */
export function readVisiblePlayback(includePaused = false) {
  if (document.visibilityState !== 'visible' || !document.hasFocus()) return null
  const visible = Array.from(document.querySelectorAll('video')).filter(video => {
    if ((!includePaused && (video.paused || video.ended)) || video.seeking || video.readyState < 2 || !Number.isFinite(video.duration)) return false
    if (!video.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
    const { width, height, left, right, top, bottom } = video.getBoundingClientRect()
    if (width < 144 || height < 144) return false
    const intersection = Math.max(0, Math.min(right, innerWidth) - Math.max(left, 0))
      * Math.max(0, Math.min(bottom, innerHeight) - Math.max(top, 0))
    return intersection >= width * height * 0.65
  })
  if (visible.length !== 1) return null
  const [video] = visible
  const resource = video.srcObject ?? video.currentSrc
  const timeMs = Math.round(video.currentTime * 1000)
  if (!resource || !Number.isSafeInteger(timeMs) || timeMs < 0) return null
  const key = Symbol.for('aevora.playback.identity')
  const state = globalThis[key] ??= { videos: new WeakMap(), count: 0 }
  let media = state.videos.get(video)
  if (media?.resource !== resource) {
    media = { resource, id: ++state.count }
    state.videos.set(video, media)
  }
  return { videoId: `edge-${media.id}`, timeMs, rate: video.playbackRate, ...(includePaused ? { playing: !video.paused && !video.ended } : {}) }
}
