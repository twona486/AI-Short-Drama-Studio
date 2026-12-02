import type { TimelineClip } from '@/types'
import { CINEMA_RATIO, cinemaCrop, type CinemaCropShot } from '@/utils/cinemaCrop'
import { sampleVideoFrames } from './probe'

export async function inspectCinemaCrop(
  url: string,
  clip: Pick<TimelineClip, 'sourceIn' | 'speed' | 'duration'>,
  shot?: CinemaCropShot,
  sourceRatio = 16 / 9,
  signal?: AbortSignal
) {
  const detect = window.desktop?.detectCinemaFaces
  try {
    const { info, frames } = await sampleVideoFrames(url, (media) => {
      if (media.width > 0 && media.height > 0) sourceRatio = media.width / media.height
      if (!detect || sourceRatio >= CINEMA_RATIO * 0.995 || !media.duration || !Number.isFinite(media.duration)) return []
      const lastTime = Math.max(0.001, media.duration - 0.04)
      const start = Math.max(0, clip.sourceIn || 0)
      const duration = Math.min(clip.duration * (clip.speed > 0 ? clip.speed : 1), Math.max(0, media.duration - start))
      return [0.1, 0.5, 0.9].map(fraction => Math.max(0.001, Math.min(lastTime, start + duration * fraction)))
    }, signal)
    signal?.throwIfAborted()
    const faces = detect && frames.length ? await detect(frames) : []
    signal?.throwIfAborted()
    return cinemaCrop(info.width && info.height ? info.width / info.height : sourceRatio, shot, faces)
  } catch {
    signal?.throwIfAborted()
    return cinemaCrop(sourceRatio, shot)
  }
}
