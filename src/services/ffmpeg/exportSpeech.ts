import type { Project, TimelineClip } from '@/types'
import { clipAudioSelection, timelineClipAssetId } from '@/utils/timeline'
import { decodeMonoPcm } from './speechTrim'
import { speechActivity, speechOnTimeline, type SpeechInterval } from './speechActivity'

/** Shared by canvas and Export view; never infer dialogue from an ambient soundtrack. */
export async function exportSpeech(project: Project, clips: TimelineClip[], voiceovers: Map<string, Blob>,
  sourceAudio: Map<string, boolean>, signal?: AbortSignal) {
  const speechByClip = new Map<string, SpeechInterval[]>()
  const missing = new Set<number>()
  for (const clip of clips.filter(clip => clip.enabled)) {
    signal?.throwIfAborted()
    const shot = project.shots.find(shot => shot.id === clip.shotId)
    const voice = voiceovers.get(clip.id)
    if (voice) {
      const pcm = await decodeMonoPcm(voice)
      signal?.throwIfAborted()
      const seconds = pcm.samples.length / pcm.sampleRate
      const duration = Math.max(0.1, clip.duration)
      const tempo = seconds > duration * 1.06 ? Math.min(1.35, seconds / duration) : 1
      speechByClip.set(clip.id, speechOnTimeline(speechActivity(pcm.samples, pcm.sampleRate), 0, 0, tempo, duration))
    } else {
      const videoId = timelineClipAssetId(project, clip)
      const ranges = videoId && shot?.lipSyncSpeechActivity?.[videoId]
      if (ranges && clipAudioSelection(project, clip, true).embeddedLipSync) speechByClip.set(clip.id,
        speechOnTimeline(ranges, 0, clip.sourceIn || 0, clip.speed > 0 ? clip.speed : 1, clip.duration))
      else if (shot?.voiceover?.trim() && sourceAudio.get(clip.id)) missing.add(shot.index + 1)
    }
  }
  return { speechByClip, missing: [...missing] }
}
