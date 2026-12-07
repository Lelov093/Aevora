/** Local decoding of bounded owner QQ attachments for playback and model input. */
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { SaveImageAttachment } from '@deepseek-ai/dsh-attachment'
import { validateWave } from '@deepseek-ai/dsh-experimental-speech-to-text/wave'
import { pcmToWav } from '@tencent-connect/qqbot-nodejs/protocol'
import sharp from 'sharp'
import { decode, isSilk } from 'silk-wasm'

const run = promisify(execFile)
const sampleRate = 16_000
const visualSize = 512
const framesPerSecond = 2

function indices(total: number, maximum: number): number[] {
  const count = Math.min(total, maximum)
  return Array.from({ length: count }, (_, index) => count <= 1 ? 0 : Math.round(index * (total - 1) / (count - 1)))
}

async function transcode(args: string[], maxBuffer: number, signal: AbortSignal): Promise<Buffer> {
  const executable = process.env.AEVORA_QQ_FFMPEG || 'ffmpeg'
  const { stdout } = await run(executable, [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-max_alloc', '134217728', '-filter_threads', '1', ...args,
  ], { encoding: 'buffer', maxBuffer, signal, windowsHide: true })
  return stdout
}

async function withMediaFile<T>(data: Uint8Array, work: (input: string, dir: string) => Promise<T>, signal: AbortSignal): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'aevora-qq-media-'))
  try {
    const input = join(dir, 'media')
    await writeFile(input, data, { signal })
    return await work(input, dir)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  }
}

function pcm(input: string, args: string[], maxSeconds: number, signal: AbortSignal) {
  return transcode(['-protocol_whitelist', 'file,pipe', ...args, '-threads', '1', '-i', input, '-t', String(maxSeconds),
    '-map', '0:a:0', '-vn', '-ac', '1', '-ar', String(sampleRate), '-f', 's16le', 'pipe:1'], sampleRate * 2 * maxSeconds + 8_192, signal)
}

function audioFormat(bytes: Uint8Array): string {
  const header = Buffer.from(bytes.subarray(0, 12)).toString('ascii')
  if (header.startsWith('RIFF') && header.slice(8) === 'WAVE') return 'wav'
  if (header.startsWith('#!AMR')) return 'amr'
  if (header.startsWith('OggS')) return 'ogg'
  if (header.startsWith('ID3') || (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0)) return 'mp3'
  throw Error('QQ_AUDIO_FORMAT_UNAVAILABLE')
}

/** @param bytes - Original QQ GIF. @param maximum - Available Session image slots. @param maxPixels - Per-frame raster bound.
 * @param signal - Owner authorization and preparation lifetime. @returns Representative frames in playback order.
 */
export async function gifFrames(bytes: Uint8Array, maximum: number, maxPixels: number, signal: AbortSignal): Promise<SaveImageAttachment[]> {
  const metadata = await sharp(bytes, { limitInputPixels: maxPixels }).metadata()
  const selected: SaveImageAttachment[] = []
  for (const page of indices(metadata.pages ?? 1, maximum)) {
    signal.throwIfAborted()
    const data = await sharp(bytes, { page, limitInputPixels: maxPixels }).resize({ width: visualSize, height: visualSize,
      fit: 'inside', withoutEnlargement: true }).png().toBuffer()
    selected.push({ data, mediaType: 'image/png' })
  }
  return selected
}

/** @param bytes - WAV, SILK or a QQ audio file. @param maxSeconds - Maximum transcription audio. @param signal - Preparation lifetime.
 * @returns Mono PCM16 WAV for the configured speech recognizer and Desktop playback.
 */
export async function ownerVoiceWave(bytes: Uint8Array, maxSeconds: number, signal: AbortSignal): Promise<Uint8Array> {
  signal.throwIfAborted()
  try {
    validateWave(bytes, maxSeconds)
    return bytes
  } catch (error) {
    // QQ voice may use another WAV layout or SILK. Decode that input below.
  }
  const samples = isSilk(bytes) ? (await decode(bytes, sampleRate)).data
    : await withMediaFile(bytes, input => pcm(input, ['-f', audioFormat(bytes)], maxSeconds, signal), signal)
  signal.throwIfAborted()
  return pcmToWav(samples.subarray(0, maxSeconds * 2 * sampleRate), sampleRate)
}

/** @param bytes - Original MP4. @param maximum - Available Session image slots. @param maxSeconds - Decoded prefix.
 * @param signal - Preparation lifetime. @returns Timestamped frames and audio if the clip carries a readable track.
 */
export async function ownerVideoParts(bytes: Uint8Array, maximum: number, maxSeconds: number, signal: AbortSignal) {
  return withMediaFile(bytes, async (input, dir) => {
    const mov = ['-f', 'mov', '-enable_drefs', '0']
    const audio = await pcm(input, mov, maxSeconds, signal).catch(() => {
      signal.throwIfAborted()
      return undefined
    })
    const frames: { time: number; image: SaveImageAttachment }[] = []
    if (maximum > 0) {
      try {
        await transcode(['-protocol_whitelist', 'file,pipe', ...mov, '-threads', '1', '-i', input, '-t', String(maxSeconds),
          '-map', '0:v:0', '-an', '-vf', `fps=${framesPerSecond}:start_time=0,scale=${visualSize}:${visualSize}:force_original_aspect_ratio=decrease`,
          '-frames:v', String(maxSeconds * framesPerSecond), '-q:v', '5', join(dir, 'frame-%04d.jpg')], 64 * 1024, signal)
        const names = (await readdir(dir)).filter(name => /^frame-\d+\.jpg$/u.test(name)).sort()
        for (const index of indices(names.length, maximum)) {
          const data = await readFile(join(dir, names[index]!), { signal })
          frames.push({ time: index / framesPerSecond, image: { data, mediaType: 'image/jpeg' } })
        }
      } catch (error) {
        signal.throwIfAborted()
        if (!audio?.length) throw error
      }
    }
    return { frames, ...(audio?.length && { wave: pcmToWav(audio, sampleRate) }) }
  }, signal)
}
