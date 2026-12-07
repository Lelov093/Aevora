/** Local playback and save controls on an admitted owner QQ message. */
import { useEffect, useRef, useState } from 'react'
import type { QqOwnerReceivedFile } from '../qq-owner-record.ts'
import type { AevoraControlKey } from './locales.ts'
import { Button } from './QqControls.tsx'
import css from './QqConversation.module.css'

export type ReadQqFile = (session: string, message: string, index: number, playback: boolean, signal: AbortSignal) => Promise<Uint8Array>

function wavDownloadName(name: string, bytes: Uint8Array): string | undefined {
  const header = String.fromCharCode(...bytes.subarray(0, 12))
  if (!['RIFF', 'RIFX', 'RF64'].includes(header.slice(0, 4)) || header.slice(8, 12) !== 'WAVE') return undefined
  const extension = name.lastIndexOf('.')
  return `${extension > 0 ? name.slice(0, extension) : name}.wav`
}

/** @param props - Original file occurrence, authorized reader, and localized controls. */
export function QqReceivedMedia({ file, load, label }: {
  file: QqOwnerReceivedFile
  load: (playback: boolean, signal: AbortSignal) => Promise<Uint8Array>
  label: (key: AevoraControlKey) => string
}) {
  const [url, setUrl] = useState<string>(), [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false), [playing, setPlaying] = useState(false)
  const active = useRef<AbortController>(), savedUrl = useRef<string>()
  const media = useRef<HTMLMediaElement | null>(null)
  useEffect(() => () => { if (url) URL.revokeObjectURL(url) }, [url])
  useEffect(() => () => {
    active.current?.abort()
    if (savedUrl.current) URL.revokeObjectURL(savedUrl.current)
  }, [])

  async function open(playback: boolean) {
    if (active.current) return
    if (playback && url) { setUrl(undefined); setPlaying(false); setFailed(false); return }
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    setFailed(false)
    try {
      const bytes = await load(playback, controller.signal)
      if (controller.signal.aborted) return
      const wavName = playback ? undefined : wavDownloadName(file.original.name, bytes)
      const playbackType = playback ? file.playback?.type : undefined
      const objectUrl = URL.createObjectURL(new Blob([new Uint8Array(bytes)], {
        type: playbackType ?? (wavName ? 'audio/wav' : 'application/octet-stream'),
      }))
      if (playback) setUrl(objectUrl)
      else {
        if (savedUrl.current) URL.revokeObjectURL(savedUrl.current)
        savedUrl.current = objectUrl
        const link = document.createElement('a')
        link.href = objectUrl
        link.download = wavName ?? file.original.name
        link.click()
      }
    } catch (error) {
      if (!controller.signal.aborted) setFailed(true)
    } finally {
      if (!controller.signal.aborted) { active.current = undefined; setBusy(false) }
    }
  }

  function play() {
    const element = media.current
    if (!element) return
    if (!element.paused) element.pause()
    else void element.play().catch(() => setFailed(true))
  }

  const name = file.original.name
  const type = file.playback?.type
  const playbackProps = { src: url, preload: 'metadata', ref: (value: HTMLMediaElement | null) => { media.current = value },
    onPlay: () => setPlaying(true), onPause: () => setPlaying(false), onEnded: () => setPlaying(false), onError: () => setFailed(true) }
  return <span className={css.receivedMedia}>
    <span className={css.receivedActions}>
      {type && <Button type="button" disabled={busy} aria-expanded={!!url} aria-label={`${label('qqMediaPreview')} ${name}`}
        onClick={() => void open(true)}>{label(url ? 'qqMediaClosePreview' : 'qqMediaPreview')}</Button>}
      <Button type="button" disabled={busy} aria-label={`${label('qqMediaSaveOriginal')} ${name}`}
        onClick={() => void open(false)}>{label('qqMediaSaveOriginal')}</Button>
    </span>
    {url && <span className={css.receivedPreview}>
      {type === 'image/gif' && <img src={url} alt={name} onError={() => setFailed(true)} />}
      {type === 'audio/wav' && <audio {...playbackProps} />}
      {type === 'video/mp4' && <video {...playbackProps} playsInline aria-label={name} />}
      {type !== 'image/gif' && <Button onClick={play}>{label(playing ? 'qqMediaPausePlayback' : 'qqMediaPlay')}</Button>}
    </span>}
    {busy && <span role="status">{label('qqMediaLoadingOriginal')}</span>}
    {failed && <span role="status">{label('qqMediaReadOriginalFailed')}</span>}
  </span>
}
