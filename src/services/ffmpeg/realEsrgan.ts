import type { ExportFFmpeg } from './nativeExport'
import { t } from '@/i18n'
import { desktop } from '@/services/desktop'
import { readFile, writeFile } from './client'
import { ESRGAN_BATCH_SIZE } from './realEsrganOptions'

export interface RealEsrganExport {
  signal: AbortSignal
  onProgress: (percent: number) => void
}

interface ClipFrames {
  input: string
  normalizedAudio: string
  output: string
  sourceIn: number
  duration: number
  speed: number
  fps: number
  width: number
  height: number
  videoFilter: string
}

export async function finishClip(ffmpeg: ExportFFmpeg, clip: ClipFrames, finishing: RealEsrganExport) {
  const { signal, onProgress } = finishing
  const execute = async (args: string[]) => {
    signal.throwIfAborted()
    const status = await ffmpeg.exec(args)
    signal.throwIfAborted()
    if (status !== 0) throw new Error(t('realEsrgan.processingFailed'))
  }

  const prefix = 'esrgan-frame-'
  const pattern = `${prefix}%07d.png`
  const finishedPattern = `${prefix}%07d.jpg`
  const speed = clip.speed === 1 ? '' : `setpts=PTS/${clip.speed},`
  await execute([
    '-ss', String(clip.sourceIn), '-i', clip.input, '-t', String(clip.duration),
    '-map', '0:v:0', '-vf', `${speed}fps=${clip.fps}`,
    '-frames:v', String(Math.max(1, Math.ceil(clip.duration * clip.fps))),
    '-c:v', 'png', '-compression_level', '1', '-threads', '1', pattern
  ])
  const names = (await ffmpeg.listDir('/')).map((entry) => entry.name)
    .filter((name) => name.startsWith(prefix)).sort()
  if (!names.length) throw new Error(t('realEsrgan.processingFailed'))

  const id = crypto.randomUUID()
  const cancel = () => desktop().cancelEsrgan(id)
  signal.addEventListener('abort', cancel, { once: true })
  try {
    for (let index = 0; index < names.length; index += ESRGAN_BATCH_SIZE) {
      const batch = names.slice(index, index + ESRGAN_BATCH_SIZE)
      const frames = await Promise.all(batch.map((name) => readFile(ffmpeg, name)))
      signal.throwIfAborted()
      const result = await desktop().esrganBatch({ id, frames, width: clip.width, height: clip.height })
      signal.throwIfAborted()
      if ('error' in result) throw new Error(t(`realEsrgan.${result.error}`))
      if (result.frames.length !== batch.length) throw new Error(t('realEsrgan.processingFailed'))
      for (let i = 0; i < batch.length; i++) {
        await writeFile(ffmpeg, batch[i].replace(/\.png$/, '.jpg'), result.frames[i])
        await ffmpeg.deleteFile(batch[i])
      }
      onProgress(Math.round((index + batch.length) / names.length * 100))
    }

    await execute([
      '-framerate', String(clip.fps), '-i', finishedPattern, '-i', clip.normalizedAudio,
      '-map', '0:v:0', '-map', '1:a:0?', '-vf', clip.videoFilter, '-t', String(clip.duration),
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18', '-c:a', 'copy', clip.output
    ])
  } finally {
    for (const name of names) {
      await ffmpeg.deleteFile(name).catch(() => {})
      await ffmpeg.deleteFile(name.replace(/\.png$/, '.jpg')).catch(() => {})
    }
    signal.removeEventListener('abort', cancel)
  }
}
