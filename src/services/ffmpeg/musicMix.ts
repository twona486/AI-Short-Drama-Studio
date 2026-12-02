import type { MusicTimelineClip, Project } from '@/types'
import { t } from '@/i18n'

export type ExportMusicClip = MusicTimelineClip & { blob: Blob }

export async function loadMusicClips(project: Project, getBlob: (id: string) => Promise<Blob | undefined>) {
  const media = new Map<string, Blob>()
  const clips: ExportMusicClip[] = []
  for (const clip of project.musicClips ?? []) {
    const blob = media.get(clip.assetId) ?? await getBlob(clip.assetId)
    if (!blob) throw new Error(t('musicTrack.missingAsset'))
    media.set(clip.assetId, blob)
    clips.push({ ...clip, blob })
  }
  return clips
}

export function musicMixFilter(clips: MusicTimelineClip[], duration: number, speech: { start: number; end: number }[],
  gains: ReadonlyMap<string, number> = new Map()) {
  const speechGain = speech.map(({ start, end }) =>
    `clip(min((t-(${(start - 0.12).toFixed(3)}))/0.12,(${(end + 0.24).toFixed(3)}-t)/0.24),0,1)`)
  const duck = speechGain.length ? `*(1-0.45*clip(${speechGain.join('+')},0,1))` : ''
  const filters = clips.map((clip, index) => {
    const start = Math.max(0, clip.startTime)
    const length = Math.min(clip.duration, duration - start)
    const fadeIn = Math.min(clip.fadeIn, length / 2)
    const fadeOut = Math.min(clip.fadeOut, length / 2)
    const volume = clip.volume * (clip.normalizeLoudness ? gains.get(clip.assetId) ?? 1 : 1)
    const fades = [
      fadeIn > 0 ? `afade=t=in:d=${fadeIn.toFixed(3)}` : '',
      fadeOut > 0 ? `afade=t=out:st=${(length - fadeOut).toFixed(3)}:d=${fadeOut.toFixed(3)}` : ''
    ].filter(Boolean)
    const chain = [
      `atrim=start=${clip.sourceIn.toFixed(3)}:duration=${length.toFixed(3)}`,
      'asetpts=PTS-STARTPTS', 'aresample=44100', 'aformat=sample_fmts=fltp:channel_layouts=stereo',
      ...fades, `adelay=${Math.round(start * 1000)}:all=1`,
      `volume='${volume}${clip.duck ? duck : ''}':eval=frame`
    ]
    return `[${index + 1}:a]${chain.join(',')}[music${index}]`
  })
  const inputs = clips.map((_, index) => `[music${index}]`).join('')
  return [...filters, `[0:a]${inputs}amix=inputs=${clips.length + 1}:duration=first:normalize=0,alimiter=limit=0.95:level=false:latency=true[a]`].join(';')
}
