import { loadMusicClips } from '@/services/ffmpeg/musicMix'
import { exportSpeech } from '@/services/ffmpeg/exportSpeech'
/**
 * 캔버스에서 최종 영상을 합성한다.
 */

import { t as translate } from '@/i18n'
import { exportVideo, trimTimelineBySpeech } from '@/services/ffmpeg'
import type { RealEsrganExport } from '@/services/ffmpeg/realEsrgan'
import { useAssetsStore, useProjectStore, useToastStore } from '@/stores'
import { canBuildExport, resolveExportCaptionCues, clipAudioSelection, ensureTimelineFromShots, timelineClipAssetId } from '@/utils/timeline'
import type { AspectRatio } from '@/types'
import { inspectCinemaCrop } from '@/services/ffmpeg/cinemaCrop'
import { playableMediaBlob } from '@/services/ffmpeg/probe'
import { cinemaCropRisk, cropPosition, preserveCinemaFrame } from '@/utils/cinemaCrop'
import { finalExportSize } from '@/utils/exportSize'
import { isDigitalHumanSpeechProject, needsExternalTts } from '@/utils/shot'

export async function generateFinalCut(
  onProgress?: (msg: string) => void,
  options?: { aspect: AspectRatio; scale: number; replacePrevious: boolean; finishing?: RealEsrganExport; signal?: AbortSignal; onPercent?: (percent: number) => void }
) {
  const signal = options?.signal ?? options?.finishing?.signal
  signal?.throwIfAborted()
  const project = useProjectStore()
  const assets = useAssetsStore()
  const p = project.current
  if (!p) throw new Error('열려 있는 프로젝트가 없습니다.')
  if (!canBuildExport(p)) {
    throw new Error('내보낼 영상이나 이미지가 없습니다. 먼저 스토리보드 샷 영상을 생성해 주세요.')
  }

  const { built, clips } = ensureTimelineFromShots(p)
  if (built) {
    project.setTimeline(clips)
  }
  const timeline = project.current!.timeline.filter((c) => c.enabled)
  if (!timeline.length) {
    throw new Error('타임라인이 비어 있어 합성할 수 없습니다.')
  }

  onProgress?.('소재를 준비하고 있어요…')
  const digitalHuman = isDigitalHumanSpeechProject(p)
  const mediaMap = new Map<string, { blob: Blob; kind: 'video' | 'image' }>()
  for (const clip of timeline) {
    signal?.throwIfAborted()
    const shot = p.shots.find((s) => s.id === clip.shotId)
    const assetId = timelineClipAssetId(p, clip)
    if (!assetId) continue
    const blob = await assets.getBlob(assetId)
    if (!blob) continue
    mediaMap.set(clip.id, {
      blob,
      kind: (assets.getMeta(assetId)?.kind || (shot?.videoAssetId ? 'video' : 'image')) as 'video' | 'image'
    })
  }
  if (mediaMap.size === 0) throw new Error('사용 가능한 스토리보드 자료가 없습니다.')

  const finishing = options?.finishing
  signal?.throwIfAborted()

  let working = timeline
  if (digitalHuman && p.speechWorkflow?.options.removePauses !== false) {
    onProgress?.('문장 앞뒤의 숨소리를 잘라내고 있어요…')
    working = await trimTimelineBySpeech(working, async (shotId) => mediaMap.get(timeline.find((clip) => clip.shotId === shotId)?.id || '')?.blob)
    project.setTimeline(working)
  }

  const voiceoverMap = new Map<string, string>()
  for (const clip of working) {
    const shot = p.shots.find((s) => s.id === clip.shotId)
    voiceoverMap.set(clip.shotId, shot?.voiceover ?? '')
  }

  const baseCaptionCues = resolveExportCaptionCues(p, working, !digitalHuman).filter((cue) => cue.text.trim() && cue.end > cue.start)
  const captionCues = [
    ...baseCaptionCues,
    ...(p.textOverlays || []).map((item, index) => ({
      id: baseCaptionCues.length + index + 1,
      start: item.startTime,
      end: item.startTime + item.duration,
      text: item.text,
      style: {
        fontFamily: item.fontFamily,
        fontSizeRatio: item.fontSizeRatio,
        color: item.color,
        position: item.position,
        xRatio: item.xRatio,
        yRatio: item.yRatio,
        bold: item.bold
      }
    }))
  ].sort((a, b) => a.start - b.start)

  let bgmBlob: Blob | undefined
  if (p.pipelineMode !== 'smart-speech' && p.bgmAssetId) {
    bgmBlob = await assets.getBlob(p.bgmAssetId)
  }

  const music = await loadMusicClips(p, id => assets.getBlob(id))

  const isSpeech = p.pipelineMode === 'smart-speech'
  const voiceoverAudioMap = new Map<string, Blob>()
  const sourceAudioMap = new Map<string, boolean>()
  for (const clip of working) {
    const shot = p.shots.find((s) => s.id === clip.shotId)
    if (!shot) continue
    const { embeddedLipSync, keepSource } = clipAudioSelection(p, clip, p.settings.keepAmbientAudio !== false)
    sourceAudioMap.set(clip.id, keepSource)
    if (embeddedLipSync || digitalHuman || !needsExternalTts(shot, p) || !shot.audioAssetId) continue
    const blob = await assets.getBlob(shot.audioAssetId)
    if (blob) voiceoverAudioMap.set(clip.id, blob)
  }
  for (const clip of working) {
    const { voiceAssetId } = clipAudioSelection(p, clip, p.settings.keepAmbientAudio !== false)
    if (!voiceAssetId) continue
    const blob = await assets.getBlob(voiceAssetId)
    if (blob) voiceoverAudioMap.set(clip.id, blob)
  }

  const aspect = options?.aspect ?? p.settings.aspectRatio
  const speech = music.some(clip => clip.duck) ? await exportSpeech(p, working, voiceoverAudioMap, sourceAudioMap, signal) : undefined
  for (const shot of speech?.missing ?? []) useToastStore().warn(translate('musicTrack.speechTimingMissing', { shot }))
  const { width, height } = finalExportSize(aspect, options?.scale)
  let exportTimeline = isSpeech
    ? working.map((clip) => ({ ...clip, transitionIn: 'none' as const, transitionDuration: 0 }))
    : working

  const cropWarnings: string[] = []
  const preserveFrameIds = new Set<string>()
  if (aspect === '21:9') {
    const adjusted: typeof exportTimeline = []
    for (const [index, clip] of exportTimeline.entries()) {
      signal?.throwIfAborted()
      const media = mediaMap.get(clip.id)
      if (media?.kind !== 'video') {
        adjusted.push(clip)
        continue
      }
      onProgress?.(translate('editTimeline.cinemaInspectProgress', { current: index + 1, total: exportTimeline.length }))
      const shot = p.shots.find(item => item.id === clip.shotId)
      const assetId = timelineClipAssetId(p, clip)
      const meta = assetId ? assets.getMeta(assetId) : undefined
      const ratio = meta?.kind === 'video' && meta.width > 0 && meta.height > 0 ? meta.width / meta.height : undefined
      const url = URL.createObjectURL(playableMediaBlob(media.blob, 'video'))
      try {
        const result = await inspectCinemaCrop(url, clip, shot, ratio, signal)
        const position = cropPosition(clip.cinemaCropY, result.position)
        const risk = cinemaCropRisk(result, position)
        if (preserveCinemaFrame(shot, risk) && (clip.cinemaCropY === undefined || risk)) preserveFrameIds.add(clip.id)
        if (risk) cropWarnings.push(`${index + 1}. ${shot?.title || clip.label || ''}`.trim())
        adjusted.push({ ...clip, cinemaCropY: position })
      } finally {
        URL.revokeObjectURL(url)
      }
    }
    exportTimeline = adjusted
  }

  const keepAmbient = isSpeech ? true : p.settings.keepAmbientAudio !== false
  const blob = await exportVideo({
    timeline: exportTimeline,
    mediaMap,
    voiceoverMap,
    width,
    height,
    fps: p.settings.fps,
    captionStyle: p.settings.captionStyle,
    fillVideoFrame: aspect === '21:9',
    preserveFrameIds,
    speechByClip: speech?.speechByClip,
    burnCaptions: p.settings.burnCaptions !== false,
    captionCues,
    captionBg: p.settings.captionBg,
    captionHighlight: p.settings.captionHighlight,
    captionHighlightColor: p.settings.captionHighlightColor,
    captionHighlightScale: p.settings.captionHighlightScale,
    music,
    bgm: bgmBlob,
    bgmVolume: p.settings.bgmVolume,
    bgmStartTime: p.bgmClip?.startTime,
    bgmSourceIn: p.bgmClip?.sourceIn,
    bgmDuration: p.bgmClip?.duration,
    originalVolume: isSpeech ? 1 : p.settings.originalVolume ?? 0.55,
    keepAmbientAudio: keepAmbient,
    sourceAudioMap,
    voiceoverAudioMap,
    format: 'mp4',
    finishing,
    signal,
    onPercent: options?.onPercent,
    onProgress
  })

  signal?.throwIfAborted()
  onProgress?.('영상을 저장하고 있어요…')
  const asset = await assets.add(blob, 'video', 'ai-generated', {
    filename: `final_${p.name || 'cut'}_${Date.now().toString(36)}.mp4`,
    prompt: `영상 · ${p.script?.topic || p.name || ''}`,
    projectId: p.id
  })
  if (signal?.aborted) {
    await assets.remove(asset.id)
    signal.throwIfAborted()
  }
  const previousFinalId = project.current?.finalVideoAssetId
  if (project.current?.id !== p.id) throw new Error(translate('ltx.projectChanged'))
  project.setFinalVideo(asset.id)

  // 캔버스 노드 상태를 갱신한다.
  if (project.current?.canvas) {
    const nodes = project.current.canvas.nodes.map((n) => {
      if (n.id === 'export' || n.id === 'final' || n.type === 'final') {
        return { ...n, status: 'success' as const, error: undefined }
      }
      return n
    })
    project.setCanvas({ ...project.current.canvas, nodes })
  }
  await project.save()
  if (options?.replacePrevious && project.current?.id === p.id && project.current.finalVideoAssetId === asset.id &&
      previousFinalId && previousFinalId !== asset.id &&
      !p.timeline.some((clip) => timelineClipAssetId(p, clip) === previousFinalId) &&
      !p.canvas?.nodes.some((node) => node.data.outputAssetId === previousFinalId || node.data.referenceAssetIds?.includes(previousFinalId))) {
    await assets.remove(previousFinalId)
  }
  if (cropWarnings.length) useToastStore().warn(translate('editTimeline.cinemaExportWarning', { titles: cropWarnings.join(', ') }), 8000)
  return asset
}
