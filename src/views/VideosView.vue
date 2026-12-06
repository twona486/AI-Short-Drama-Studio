<script lang="ts">
import { reactive } from 'vue'

// Active requests outlive the video route.
const videoRuns = reactive(new Map<string, Map<string, string>>())
</script>

<script setup lang="ts">
import { generationEstimateLabel, confirmGenerationBatch } from '@/services/ai/generationCosts'
import { estimateShotVideoCosts, estimateShotFrameCosts, usesLtxShotVideo } from '@/services/canvas/runner'
import { confirmAction } from '@/utils/confirmAction'
import { t as translate } from '@/i18n'
import { ref, computed, onMounted, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useProjectStore, useAssetsStore, useSettingsStore, useToastStore } from '@/stores'
import { needsShotFrames, shotUsesFrames, stillModeForShot, shotMissingStill, usesLtxMotionFrames, reviewedLtxMotionFrames, ltxMotionFramesLimitedByLipSync } from '@/utils/videoStill'
import { applyShotVideoModel } from '@/services/canvas/videoModel'
import { generateShotVideo, generateShotFramePair, isFl2vaChainActive, rewriteShotPerformance, optimizeShotVideoPrompt } from '@/services/canvas/runner'
import { mapPool, VIDEO_GEN_CONCURRENCY } from '@/services/canvas/jobs'
import { getVideoPromptStyle } from '@/services/ai/runtime'
import { pickDocVideoResolution, videoResolutionChoices } from '@/services/ai/modelOptions'
import { isLtxTask } from '@/services/ai/ltxDesktopOptions'
import { LTX_DESKTOP_AUDIO_RESOLUTIONS } from '@/services/ai/capabilities/index'
import { effectiveShotAudioMode, shotLipSyncDuration } from '@/utils/shot'
import GlassCard from '@/components/common/GlassCard.vue'
import GradientButton from '@/components/common/GradientButton.vue'
import EmptyState from '@/components/common/EmptyState.vue'
import Tag from '@/components/common/Tag.vue'
import ProgressRing from '@/components/common/ProgressRing.vue'
import AssetPicker from '@/components/common/AssetPicker.vue'
import H3GenModeSelect from '@/components/settings/H3GenModeSelect.vue'
import VideoModelSelect from '@/components/settings/VideoModelSelect.vue'
import VideoResolutionSeg from '@/components/common/VideoResolutionSeg.vue'
import FramePairSlots from '@/components/canvas/FramePairSlots.vue'
import {
  normalizeH3GenMode,
  normalizeVideoGenModel,
  videoMaxSeconds,
  videoMinSeconds,
  type H3VideoGenMode,
  type Shot,
  type ID,
  type VideoGenModel,
  type VideoResolution
} from '@/types'
import { openLightbox } from '@/composables/useLightbox'

const router = useRouter()
const project = useProjectStore()
const assets = useAssetsStore()
const settings = useSettingsStore()
const toast = useToastStore()

const generating = computed(() => videoRuns.get(project.current?.id ?? ''))
const generatingCount = computed(() => shots.value.filter((shot) => generating.value?.has(shot.id)).length)
const optimizing = ref<Set<string>>(new Set())
const videoUrls = ref<Record<string, string>>({})
const imageUrls = ref<Record<string, string>>({})
const historyUrls = ref<Record<string, string>>({})
const expanded = ref<Set<string>>(new Set())
const pickerShotId = ref<string | null>(null)

onMounted(async () => {
  if (!project.current?.shots.length) {
    toast.warn(translate('common.makeStoryboardFirst'))
    router.push('/storyboard')
    return
  }
  for (const shot of shots.value) {
    if (isLtxTask(shot.videoTaskId)) void generateOne(shot)
  }
  await loadImages()
})

const shots = computed(() => project.current?.shots ?? [])
const isDigitalHuman = computed(() =>
  project.current?.pipelineMode === 'smart-speech' &&
  project.current?.speechWorkflow?.mode === 'digital-human'
)
const aspectRatio = computed(() => project.current?.settings.aspectRatio ?? '16:9')
const width = computed(() => project.current?.settings.width ?? 1280)
const height = computed(() => project.current?.settings.height ?? 720)
const aesthetic = computed(() => project.current?.script?.h3Aesthetic || project.current?.script?.aesthetic || '')
const videoPromptPlaceholder = computed(() =>
  getVideoPromptStyle() === 'formatted'
    ? translate('videos.promptHint')
    : translate('videos.sceneHint')
)

/** 시작·끝 프레임 모드는 프로젝트 연결 방식 또는 개별 샷 설정에서 적용된다. 프레임을 먼저 만들고 영상을 순서대로 생성한다. */
const fl2vaChain = computed(() => needsShotFrames(project.current))

/** 시작·끝 프레임 모드를 사용하는 샷 중 프레임이 없는 항목. */
const shotsWithoutFrames = computed(() =>
  shots.value.filter(
    (s) => project.current && shotUsesFrames(s, project.current) && (!s.firstFrameAssetId || !s.lastFrameAssetId)
  )
)
const drawingFrames = ref(false)

async function confirmAllFrames() {
  const targets = shotsWithoutFrames.value
  const projectId = project.current?.id
  if (!targets.length || drawingFrames.value) return
  const message = translate('batch.frames', { count: targets.length })
  if (!await confirmGenerationBatch(message, targets.flatMap((shot) => estimateShotFrameCosts(shot))) || project.current?.id !== projectId) return
  await generateAllFrames(targets)
}

/** 이전 샷의 종료 프레임을 이어 받아 각 샷의 시작과 종료 프레임을 순서대로 만든다. */
async function generateAllFrames(shots: Shot[]) {
  if (!shots.length || drawingFrames.value) return
  const targets = [...shots].sort((a, b) => a.index - b.index)
  drawingFrames.value = true
  toast.info(translate('videos.drawSequentially', { p0: targets.length }), 4000)
  let done = 0
  for (const shot of targets) {
    try {
      await generateShotFramePair(shot)
      done += 1
    } catch (e: any) {
      toast.error(translate('videos.framesFailed', { p0: shot.index + 1, p1: e.message }))
    }
  }
  drawingFrames.value = false
  if (done) toast.success(translate('videos.framesReady', { p0: done }))
}

/** 프레임 연결을 해제하고 샷별 참조 이미지를 쓰는 자동 모드로 돌아간다. */
function turnOffChain() {
  const p = project.current
  if (!p) return
  p.settings = { ...p.settings, h3ShotChainMode: 'auto' }
  void project.save()
  toast.success(translate('videos.switchedAuto'))
}

/** 샷을 삭제하면 index가 연속되지 않을 수 있으므로 정렬 후 첫 샷을 찾는다. */
const firstShotId = computed(
  () => [...shots.value].sort((a, b) => a.index - b.index)[0]?.id ?? ''
)
function isFirstShot(shot: Shot) {
  return firstShotId.value !== '' && firstShotId.value === shot.id
}

const shotsWithoutStill = computed(() =>
  isDigitalHuman.value
    ? []
    : shots.value.filter(
        (s) =>
          !s.videoAssetId && !usesLtxShotVideo(s) && project.current &&
          normalizeH3GenMode(s.h3GenMode) !== 'fl2va' &&
          shotMissingStill(s, project.current)
      )
)

function shotH3Mode(shot: Shot): H3VideoGenMode {
  return normalizeH3GenMode(shot.h3GenMode)
}

function setShotH3Mode(shot: Shot, mode: H3VideoGenMode) {
  project.updateShot(shot.id, { h3GenMode: mode })
}

function shotVideoNodeId(shot: Shot) {
  return project.current?.canvas?.nodes.find((n) => n.type === 'shotVideo' && n.data.shotId === shot.id)?.id
}

function shotVideoModel(shot: Shot): VideoGenModel {
  const node = project.current?.canvas?.nodes.find((n) => n.type === 'shotVideo' && n.data.shotId === shot.id)
  return normalizeVideoGenModel(node?.data.videoModel ?? settings.config.defaultVideoModel)
}

function shotResolutionChoices(shot: Shot) {
  const model = shotVideoModel(shot)
  if (shot.audioMode === 'ltx-lip-sync') return [...LTX_DESKTOP_AUDIO_RESOLUTIONS]
  if (shotH3Mode(shot) === 'fl2va') return []
  const node = project.current?.canvas?.nodes.find((n) => n.type === 'shotVideo' && n.data.shotId === shot.id)
  const profileId = node?.data.videoProfileId || shot.videoProfileId || settings.config.activeVideoId
  const profile = settings.config.videos.find((item) => item.id === profileId)
  return videoResolutionChoices({ model, profile: model === 'h3' ? profile : null })
}

function shotVideoResolution(shot: Shot) {
  const node = project.current?.canvas?.nodes.find((n) => n.type === 'shotVideo' && n.data.shotId === shot.id)
  return pickDocVideoResolution(node?.data.videoResolution ?? project.current?.settings.defaultVideoResolution, shotResolutionChoices(shot))
}

function setShotVideoModel(shot: Shot, model: VideoGenModel) {
  const id = shotVideoNodeId(shot)
  if (!id) return
  applyShotVideoModel(id, model)
}

function setShotVideoResolution(shot: Shot, resolution: VideoResolution) {
  const id = shotVideoNodeId(shot)
  if (id) project.patchCanvasNode(id, { videoResolution: resolution })
}

function clampShotDuration(shot: Shot, raw: number) {
  const model = shotVideoModel(shot)
  const min = videoMinSeconds(model)
  const max = videoMaxSeconds(model)
  return Math.min(max, Math.max(min, Math.round(Number(raw) || shot.duration || min)))
}
const shotsWithoutVideo = computed(pendingVideos)

watch(
  () => shots.value.map(({ id, videoAssetId, videoHistoryIds }) => ({ id, videoAssetId, videoHistoryIds })),
  async (items, _, onCleanup) => {
    let stale = false
    onCleanup(() => { stale = true })
    const urls: Record<string, string> = {}
    for (const { id, videoAssetId } of items) {
      if (!videoAssetId) continue
      const url = await assets.getUrl(videoAssetId)
      if (url) urls[id] = url
    }
    if (!stale) {
      videoUrls.value = urls
      await loadHistory()
    }
  },
  { immediate: true }
)

async function loadImages() {
  for (const s of shots.value) {
    const previewId = isDigitalHuman.value
      ? project.current?.speechWorkflow?.imageAssetId || s.imageAssetId
      : s.boardAssetId || s.imageAssetId
    if (previewId) {
      const url = await assets.getUrl(previewId)
      if (url) imageUrls.value[s.id] = url
    }
  }
}

async function loadHistory() {
  const next: Record<string, string> = {}
  for (const s of shots.value) {
    for (const id of s.videoHistoryIds ?? []) {
      const url = await assets.ensureThumb(id)
      if (url) next[id] = url
    }
  }
  historyUrls.value = { ...historyUrls.value, ...next }
}

function updateVideoPrompt(shot: Shot, value: string) {
  project.setShotVideoPrompt(shot.id, value)
}

async function resetVideoPrompt(shot: Shot) {
  try {
    await rewriteShotPerformance(shot)
    toast.success(translate('videos.motionRewritten'))
  } catch (e: any) {
    toast.error(e?.message || translate('common.rewriteFailed'))
  }
}

async function optimizeVideoPrompt(shot: Shot) {
  if (optimizing.value.has(shot.id)) return
  optimizing.value = new Set(optimizing.value).add(shot.id)
  try {
    await optimizeShotVideoPrompt(shot)
    expanded.value = new Set(expanded.value).add(shot.id)
    toast.success(translate('common.optimized'))
  } catch (e: any) {
    toast.error(e?.message || translate('common.optimizationFailed'))
  } finally {
    const next = new Set(optimizing.value)
    next.delete(shot.id)
    optimizing.value = next
  }
}

function changeAudioMode(shot: Shot, mode: NonNullable<Shot['audioMode']>) {
  if (effectiveShotAudioMode(shot) === mode) return
  const hadVideo = Boolean(shot.videoAssetId)
  project.setShotAudioMode(shot.id, mode)
  if (hadVideo) toast.info(translate('videos.voiceChanged'), 6000)
}

function composedPrompt(shot: Shot) {
  return shot.compiledVideoPrompt ?? ''
}

function toggleExpanded(id: string) {
  const next = new Set(expanded.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expanded.value = next
}

const renderingMotionEnds = ref(new Set<ID>())

function motionFrameEditing(shot: Shot) {
  return usesLtxShotVideo(shot) && effectiveShotAudioMode(shot) !== 'ltx-lip-sync'
}

function needsMotionReview(shot: Shot) {
  return motionFrameEditing(shot) && usesLtxMotionFrames(shot) && !reviewedLtxMotionFrames(shot)
}

async function renderMotionEnd(shot: Shot) {
  const projectId = project.current?.id
  if (renderingMotionEnds.value.has(shot.id)) return
  renderingMotionEnds.value.add(shot.id)
  try {
    if (!await confirmGenerationBatch(translate('ltx.buildMotionEnd'), estimateShotFrameCosts(shot)) ||
      project.current?.id !== projectId) return
    await generateShotFramePair(shot)
  } catch (error) {
    if (project.current?.id === projectId) toast.error(error instanceof Error ? error.message : String(error))
  } finally {
    renderingMotionEnds.value.delete(shot.id)
  }
}

function approveMotionFrames(shot: Shot) {
  if (!shot.firstFrameAssetId || !shot.lastFrameAssetId) return
  project.updateShot(shot.id, { ltxFrameReview: { first: shot.firstFrameAssetId, last: shot.lastFrameAssetId } })
  void project.save()
}

async function generateOne(shot: Shot) {
  const projectId = project.current?.id
  if (!projectId || generating.value?.has(shot.id)) return
  if (!videoRuns.has(projectId)) videoRuns.set(projectId, new Map())
  const runs = videoRuns.get(projectId)!
  runs.set(shot.id, '')
  try {
    await generateShotVideo(shot, (msg) => runs.set(shot.id, msg))
    if (project.current?.id === projectId) toast.success(translate('videos.videoReady', { p0: shot.index + 1 }))
  } catch (e: any) {
    if (project.current?.id === projectId) toast.error(translate('videos.videoFailed', { p0: shot.index + 1, p1: e.message }))
  } finally {
    runs.delete(shot.id)
    if (!runs.size) videoRuns.delete(projectId)
  }
}

function pendingVideos() {
  return shots.value.filter((shot) =>
    !shot.videoAssetId && !generating.value?.has(shot.id) && !isLtxTask(shot.videoTaskId) && !needsMotionReview(shot)
  ).sort((a, b) => a.index - b.index)
}

function videoBatchCosts(targets = pendingVideos(), frames = fl2vaChain.value ? shotsWithoutFrames.value : []) {
  const seen = new Set<string>()
  return [...targets.flatMap(estimateShotVideoCosts), ...frames.flatMap((shot) => estimateShotFrameCosts(shot, seen))]
}

async function generateAll() {
  const projectId = project.current?.id
  if (drawingFrames.value) return
  const frames = fl2vaChain.value ? shotsWithoutFrames.value : []
  const targets = pendingVideos()
  if (!targets.length) return
  const message = [
    translate('batch.videos', { count: targets.length }),
    frames.length ? translate('batch.extraFrames', { count: frames.length }) : ''
  ].filter(Boolean).join('\n')
  if (!await confirmGenerationBatch(message, videoBatchCosts(targets, frames)) || project.current?.id !== projectId || drawingFrames.value) return
  await generateAllFrames(frames)
  if (project.current?.id !== projectId) return
  // 현재 샷의 시작 프레임은 이전 영상의 끝 프레임이다.
  const generateTarget = async (shot: Shot) => {
    const latest = project.current?.id === projectId && shots.value.find((item) => item.id === shot.id)
    if (latest && !latest.videoAssetId && !isLtxTask(latest.videoTaskId)) return generateOne(latest)
  }
  const chain = isFl2vaChainActive(project.current)
  if (chain) {
    toast.info(translate('videos.firstLastChain', { p0: targets.length }), 5000)
    await mapPool(targets, 1, generateTarget)
    return
  }
  await mapPool(targets, VIDEO_GEN_CONCURRENCY, generateTarget)
}

async function restoreHistory(shot: Shot, assetId: ID) {
  project.assignShotVideo(shot.id, assetId)
  await project.save()
  toast.success(translate('common.versionRestored'))
}

async function onPickerConfirm(ids: ID[]) {
  const shotId = pickerShotId.value
  pickerShotId.value = null
  if (!shotId || ids.length === 0) return
  const shot = shots.value.find((s) => s.id === shotId)
  if (!shot) return
  project.assignShotVideo(shot.id, ids[0])
  await project.save()
  const url = await assets.getUrl(ids[0])
  if (url) videoUrls.value[shot.id] = url
  await loadHistory()
  toast.success(translate('videos.videoSelected', { p0: shot.index + 1 }))
}

async function next() {
  if (shots.value.some((s) => !s.videoAssetId)) {
    if (!await confirmAction(translate('videos.goToEditConfirm'))) return
  }
  router.push('/edit')
}
</script>

<template>
  <div class="page">
    <header class="page-head">
      <div>
        <h1>{{ $t('videos.heading') }}</h1>
        <p v-if="isDigitalHuman">{{ $t('videos.lockReference') }}</p>
        <p v-else>{{ $t('videos.h3Hint') }}</p>
      </div>
      <div class="head-actions">
        <GradientButton type="ghost" @click="router.push('/images')">{{ $t('common.previousStep') }}</GradientButton>
        <GradientButton
          v-if="fl2vaChain && !isDigitalHuman"
          type="ghost"
          icon="🖼"
          :loading="drawingFrames"
          :disabled="shotsWithoutFrames.length === 0"
          @click="confirmAllFrames"
        >
          {{
            drawingFrames
              ? $t('videos.drawingFrames', { p0: shotsWithoutFrames.length })
              : shotsWithoutFrames.length
                ? $t('videos.drawFrames', { p0: shotsWithoutFrames.length })
                : $t('videos.firstLastReady')
          }}
          <small>{{ generationEstimateLabel(shotsWithoutFrames.flatMap((shot) => estimateShotFrameCosts(shot))) }}</small>
        </GradientButton>
        <GradientButton
          icon="✨"
          :loading="generatingCount > 0"
          :disabled="shotsWithoutVideo.length === 0"
          @click="generateAll"
        >
          {{
            generatingCount > 0
              ? $t('videos.generatingCount', { p0: generatingCount, p1: generatingCount + shotsWithoutVideo.length })
              : fl2vaChain
                ? $t('videos.generateSequentially')
                : $t('videos.generateAll')
          }}
          <small>{{ generationEstimateLabel(videoBatchCosts()) }}</small>
        </GradientButton>
        <GradientButton icon="→" @click="next">{{ $t('videos.next') }}</GradientButton>
      </div>
    </header>

    <GlassCard v-if="shotsWithoutStill.length > 0" padding="md" class="warn-card">
      {{ $t('videos.missingCountPrefix') }} {{ shotsWithoutStill.length }} {{ $t('videos.missingCountSuffix') }}
    </GlassCard>

    <GlassCard v-if="fl2vaChain && !isDigitalHuman" padding="md" class="chain-card">
      <div class="chain-row">
        <span>
          {{ $t('videos.firstLastDescription') }}
        </span>
        <button class="chain-off" @click="turnOffChain">{{ $t('videos.backToAuto') }}</button>
      </div>
    </GlassCard>

    <EmptyState
      v-if="shots.length === 0"
      icon="🎥"
      :title="$t('common.noStoryboard')"
      :description="$t('common.goToStoryboard')"
    />

    <div v-else class="grid">
      <GlassCard
        v-for="shot in shots"
        :key="shot.id"
        padding="md"
        :class="['shot-card', { generating: generating?.has(shot.id) }]"
      >
        <div class="shot-head">
          <div class="shot-num">{{ shot.index + 1 }}</div>
          <div class="shot-title">{{ shot.title }}</div>
          <Tag v-if="shot.largeMotionEndState" type="info" size="sm">{{ $t('ltx.largeMotion') }}</Tag>
          <Tag v-if="generating?.has(shot.id)" type="warning" size="sm">{{ $t('common.generating') }}</Tag>
          <Tag v-else-if="isLtxTask(shot.videoTaskId)" type="warning" size="sm">{{ $t('ltx.resume') }}</Tag>
          <Tag v-else-if="shot.videoAssetId" type="success" size="sm">{{ $t('common.generationComplete') }}</Tag>
          <Tag
            v-else-if="fl2vaChain && isFirstShot(shot) && !shot.firstFrameAssetId && !shot.imageAssetId"
            type="warning"
            size="sm"
          >{{ $t('videos.withoutFirstFrame') }}</Tag>
          <Tag v-else-if="shotH3Mode(shot) === 'fl2va' && !shot.lastFrameAssetId" type="error" size="sm">{{ $t('videos.missingLastFrame') }}</Tag>
          <Tag
            v-else-if="!usesLtxShotVideo(shot) && shotH3Mode(shot) !== 'fl2va' && project.current && stillModeForShot(shot, project.current) === 'storyboard' && !shot.boardAssetId"
            type="error"
            size="sm"
          >{{ $t('videos.missingBoard') }}</Tag>
          <Tag
            v-else-if="!usesLtxShotVideo(shot) && shotH3Mode(shot) !== 'fl2va' && project.current && stillModeForShot(shot, project.current) === 'keyframe' && !shot.imageAssetId"
            type="error"
            size="sm"
          >{{ $t('videos.missingKeyframe') }}</Tag>
          <Tag v-else size="sm">{{ $t('common.pendingGeneration') }}</Tag>
        </div>

        <div class="shot-video">
          <video
            v-if="videoUrls[shot.id] && !generating?.has(shot.id)"
            :src="videoUrls[shot.id]"
            controls
            muted
            loop
            playsinline
          />
          <div v-else-if="generating?.has(shot.id)" class="placeholder">
            <ProgressRing :progress="0.5" :size="64" :stroke-width="3" />
            <div class="progress-msg">{{ generating?.get(shot.id) || $t('common.processing') }}</div>
          </div>
          <div v-else class="placeholder">
            <img
              v-if="imageUrls[shot.id]"
              :src="imageUrls[shot.id]"
              class="still zoomable"
              alt=""
              :title="$t('common.clickFullImage')"
              @click="openLightbox(imageUrls[shot.id], 'image', shot.title)"
            />
            <div v-else class="placeholder-icon">🎬</div>
            <div class="placeholder-text">{{ $t('common.outOfDate') }}</div>
          </div>
        </div>

        <div
          v-if="(shot.videoHistoryIds?.length ?? 0) > 0"
          class="history"
        >
          <span class="history-label">{{ $t('common.history') }}</span>
          <button
            v-for="hid in shot.videoHistoryIds"
            :key="hid"
            class="history-item"
            :title="$t('common.useVersion')"
            @click="restoreHistory(shot, hid)"
          >
            <img
              v-if="historyUrls[hid]"
              class="zoomable"
              :src="historyUrls[hid]"
              alt=""
              :title="$t('common.restoreVersion')"
              @click="openLightbox(historyUrls[hid])"
            />
          </button>
        </div>

        <div v-if="!isDigitalHuman" class="h3-mode-block">
          <p v-if="usesLtxShotVideo(shot) && ltxMotionFramesLimitedByLipSync(shot)">{{ $t('ltx.motionLipSyncLimit') }}</p>
          <H3GenModeSelect v-if="!usesLtxShotVideo(shot)" :model-value="shotH3Mode(shot)" @update:model-value="setShotH3Mode(shot, $event)" />
          <label v-if="motionFrameEditing(shot)">
            <input
              type="checkbox"
              :checked="usesLtxMotionFrames(shot)"
              :disabled="renderingMotionEnds.has(shot.id) || generating?.has(shot.id)"
              @change="project.updateShot(shot.id, { ltxMotionFrames: ($event.target as HTMLInputElement).checked })"
            />
            {{ $t('ltx.motionFrameMode') }}
          </label>
          <FramePairSlots
            v-if="usesLtxShotVideo(shot) || shotUsesFrames(shot, project.current)"
            :first-only="usesLtxShotVideo(shot) && (effectiveShotAudioMode(shot) === 'ltx-lip-sync' || shot.ltxMotionFrames === false)"
            :last-required="motionFrameEditing(shot) && usesLtxMotionFrames(shot)"
            :first-id="shot.firstFrameAssetId"
            :last-id="shot.lastFrameAssetId"
            :first-hint="$t(usesLtxShotVideo(shot) && !usesLtxMotionFrames(shot) ? 'framePairSlots.singleFrameHint' : 'framePairSlots.selectStart')"
            @update:first-id="project.updateShot(shot.id, { firstFrameAssetId: $event })"
            @update:last-id="project.updateShot(shot.id, { lastFrameAssetId: $event })"
          />
          <div v-if="motionFrameEditing(shot) && usesLtxMotionFrames(shot)">
            <label>
              {{ $t('common.endFramePrompt') }}
              <textarea
                class="prompt-edit"
                rows="2"
                :disabled="renderingMotionEnds.has(shot.id)"
                :value="shot.endFramePrompt ?? ''"
                :placeholder="shot.largeMotionEndState || $t('common.endFramePromptHint')"
                @input="project.updateShot(shot.id, { endFramePrompt: ($event.target as HTMLTextAreaElement).value })"
              />
            </label>
            <GradientButton size="sm" :loading="renderingMotionEnds.has(shot.id)" :disabled="renderingMotionEnds.has(shot.id) || generating?.has(shot.id)" @click="renderMotionEnd(shot)">
              {{ $t(shot.lastFrameAssetId ? 'ltx.rebuildMotionEnd' : 'ltx.buildMotionEnd') }}
            </GradientButton>
            <GradientButton v-if="needsMotionReview(shot) && shot.firstFrameAssetId && shot.lastFrameAssetId" size="sm" :disabled="renderingMotionEnds.has(shot.id)" @click="approveMotionFrames(shot)">
              {{ $t('ltx.approveMotionFrames') }}
            </GradientButton>
            <p v-if="needsMotionReview(shot)">{{ $t('ltx.reviewMotionFramesHint') }}</p>
          </div>
        </div>
        <div class="shot-info">
          <div v-if="!isDigitalHuman" class="info-row">
            <VideoModelSelect :model-value="shotVideoModel(shot)" @update:model-value="setShotVideoModel(shot, $event)" />
          </div>
          <div v-if="!isDigitalHuman && shotVideoNodeId(shot) && shotResolutionChoices(shot).length > 1" class="info-row">
            <span>{{ $t('common.resolution') }}</span>
            <VideoResolutionSeg
              :model-value="shotVideoResolution(shot)"
              :choices="shotResolutionChoices(shot)"
              @update:model-value="setShotVideoResolution(shot, $event)"
            />
          </div>
          <label class="info-row">
            <span>{{ $t('common.length') }}</span>
            <input
              class="dur-input"
              type="number"
              :min="videoMinSeconds(shotVideoModel(shot))"
              :max="videoMaxSeconds(shotVideoModel(shot))"
              step="1"
              :value="shot.duration"
              @change="project.updateShot(shot.id, { duration: clampShotDuration(shot, Number(($event.target as HTMLInputElement).value)) })"
            />
          </label>
          <label class="info-row">
            <span>{{ $t('common.cameraMotion') }}</span>
            <select
              class="cam-select"
              :value="shot.cameraMovement"
              @change="project.updateShot(shot.id, { cameraMovement: ($event.target as HTMLSelectElement).value as Shot['cameraMovement'] })"
            >
              <option value="push">{{ $t('common.cameraPush') }}</option>
              <option value="pull">{{ $t('common.cameraPull') }}</option>
              <option value="pan">{{ $t('common.cameraPan') }}</option>
              <option value="tilt">{{ $t('common.cameraTrack') }}</option>
              <option value="orbit">{{ $t('common.cameraOrbit') }}</option>
              <option value="static">{{ $t('common.cameraFixed') }}</option>
            </select>
          </label>
          <label v-if="!isDigitalHuman" class="info-row">
            <span>{{ $t('videos.voice') }}</span>
            <select
              class="cam-select"
              :value="effectiveShotAudioMode(shot)"
              @focus="project.checkShotLipSync(shot)"
              @change="changeAudioMode(shot, ($event.target as HTMLSelectElement).value as NonNullable<Shot['audioMode']>)"
            >
              <option value="h3-dialogue" :disabled="!project.shotSupportsVideoVoice(shot)">{{ $t('common.h3Dialogue') }}</option>
              <option value="h3-voiceover" :disabled="!project.shotSupportsVideoVoice(shot)">{{ $t('videos.h3Offscreen') }}</option>
              <option value="ltx-lip-sync" :disabled="!project.shotSupportsLipSync(shot)">{{ $t('lipSync.mode') }}</option>
              <option value="tts">{{ $t('videos.postTtsMode') }}</option>
              <option value="none">{{ $t('videos.environmentOnly') }}</option>
            </select>
          </label>
          <div v-else class="info-row">
            <span>{{ $t('videos.voice') }}</span>
            <strong>{{ $t('videos.withAudio') }}</strong>
          </div>
          <p v-if="!isDigitalHuman && Math.abs((shotLipSyncDuration(shot) ?? shot.duration) - shot.duration) >= 0.01">
            {{ $t('lipSync.durationMismatch', { planned: shot.duration, actual: shotLipSyncDuration(shot)?.toFixed(2) }) }}
          </p>
          <p v-if="!isDigitalHuman && !project.shotSupportsVideoVoice(shot)">{{ $t('common.videoVoiceUnsupported') }}</p>
        </div>

        <div class="shot-prompt">
          <div class="prompt-bar">
            <div class="prompt-label">{{ $t('videos.submittedPrompt') }}</div>
            <div class="prompt-tools">
              <button class="reset-btn" :disabled="optimizing.has(shot.id)" @click="optimizeVideoPrompt(shot)">
                {{ optimizing.has(shot.id) ? $t('common.optimizing') : $t('common.optimizePrompt') }}
              </button>
              <button class="reset-btn" @click="resetVideoPrompt(shot)">{{ $t('videos.rewriteMotion') }}</button>
              <button class="reset-btn" @click="toggleExpanded(shot.id)">
                {{ expanded.has(shot.id) ? $t('videos.hideH3Format') : $t('videos.showH3Format') }}
              </button>
            </div>
          </div>
          <textarea
            class="prompt-edit"
            rows="5"
            :value="shot.compiledVideoPrompt ?? ''"
            :placeholder="videoPromptPlaceholder"
            @input="updateVideoPrompt(shot, ($event.target as HTMLTextAreaElement).value)"
          />
          <pre v-if="expanded.has(shot.id)" class="composed">{{ composedPrompt(shot) }}</pre>
        </div>

        <label v-if="usesLtxShotVideo(shot)">
          {{ $t('ltx.motionDirection') }}
          <textarea
            class="prompt-edit"
            rows="2"
            :value="shot.motionDirection ?? ''"
            :placeholder="$t('ltx.motionDirectionHint')"
            @input="project.updateShot(shot.id, { motionDirection: ($event.target as HTMLTextAreaElement).value })"
          />
        </label>
        <div class="shot-actions">
          <GradientButton
            v-if="!shot.videoAssetId"
            size="sm"
            icon="✨"
            :loading="generating?.has(shot.id)"
            :disabled="generating?.has(shot.id) || renderingMotionEnds.has(shot.id) || (!isLtxTask(shot.videoTaskId) && needsMotionReview(shot))"
            @click="generateOne(shot)"
          >
            {{ isLtxTask(shot.videoTaskId) && !generating?.has(shot.id) ? $t('ltx.resume') : $t('common.generateVideo') }}
            <small>{{ generationEstimateLabel(estimateShotVideoCosts(shot)) }}</small>
          </GradientButton>
          <GradientButton
            v-else
            size="sm"
            type="secondary"
            icon="🔄"
            :loading="generating?.has(shot.id)"
            @click="generateOne(shot)"
          >
            {{ isLtxTask(shot.videoTaskId) && !generating?.has(shot.id) ? $t('ltx.resume') : $t('common.regenerate') }}
            <small>{{ generationEstimateLabel(estimateShotVideoCosts(shot)) }}</small>
          </GradientButton>
          <GradientButton
            size="sm"
            type="ghost"
            @click="pickerShotId = shot.id"
          >
            {{ $t('common.useFromLibrary') }}
          </GradientButton>
        </div>
      </GlassCard>
    </div>

    <AssetPicker
      :open="!!pickerShotId"
      kind="video"
      :multiple="false"
      :title="$t('videos.useFromLibrary')"
      @close="pickerShotId = null"
      @confirm="onPickerConfirm"
    />
  </div>
</template>

<style scoped>
.page {
  padding: var(--space-6);
  max-width: 1400px;
  margin: 0 auto;
}
.page-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  margin-bottom: var(--space-5);
  gap: var(--space-4);
  flex-wrap: wrap;
}
.page-head h1 {
  font-size: 24px;
  font-weight: 700;
  margin: 0 0 var(--space-1);
}
.page-head p {
  font-size: 13px;
  color: var(--color-text-3);
  margin: 0;
}
.head-actions {
  display: flex;
  gap: var(--space-2);
  flex-wrap: wrap;
}
.warn-card {
  margin-bottom: var(--space-4);
  border-color: var(--color-warning);
  color: var(--color-warning);
  background: rgba(245, 158, 11, 0.1);
}
.chain-card {
  margin-bottom: var(--space-4);
  border-color: var(--color-info, #60a5fa);
  color: var(--color-text-2);
  background: rgba(96, 165, 250, 0.1);
  line-height: 1.6;
}

.chain-row {
  display: flex;
  align-items: flex-start;
  gap: var(--space-3);
}

.chain-row span {
  flex: 1;
}

.chain-off {
  flex: none;
  padding: 4px 10px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: transparent;
  color: var(--color-text-2);
  font-size: 12px;
  cursor: pointer;
}

.chain-off:hover {
  background: var(--color-fill-hover, rgba(255, 255, 255, 0.06));
  color: var(--color-text-1);
}

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(340px, 1fr));
  gap: var(--space-4);
}
.shot-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.shot-card.generating {
  border-color: var(--color-accent);
}
.shot-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.shot-num {
  width: 24px;
  height: 24px;
  border-radius: var(--radius-sm);
  background: var(--grad-primary);
  color: white;
  font-size: 11px;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.shot-title {
  flex: 1;
  font-size: 14px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.shot-video {
  position: relative;
  aspect-ratio: 16/9;
  background: #000;
  border-radius: var(--radius-md);
  overflow: hidden;
  border: 1px solid var(--color-border);
}
.shot-video video {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
.placeholder {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  color: var(--color-text-4);
  background: var(--grad-primary-soft);
  position: relative;
}
.still {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  opacity: 0.35;
}
.placeholder-icon {
  font-size: 32px;
  opacity: 0.5;
  z-index: 1;
}
.placeholder-text {
  font-size: 12px;
  z-index: 1;
}
.progress-msg {
  font-size: 11px;
  color: var(--color-text-3);
  text-align: center;
  padding: 0 var(--space-2);
}
.history {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.history-label {
  font-size: 10px;
  color: var(--color-text-4);
  font-weight: 600;
}
.history-item {
  width: 36px;
  height: 36px;
  border-radius: 4px;
  overflow: hidden;
  border: 1px solid var(--color-border);
  padding: 0;
}
.history-item img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.h3-mode-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.shot-info {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 8px;
  font-size: 12px;
}
.info-row {
  min-width: 0;
  background: var(--color-bg-2);
  border-radius: var(--radius-sm);
  padding: 8px 10px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  color: var(--color-text-3);
  gap: 10px;
}
.info-row span {
  flex-shrink: 0;
  white-space: nowrap;
}
.info-row strong {
  font-size: 12px;
  font-weight: 600;
  color: var(--color-text-1);
}
.info-row:last-child {
  grid-column: 1 / -1;
}
.dur-input,
.cam-select {
  min-width: 0;
  flex: 1;
  width: auto;
  max-width: 100%;
  background: var(--color-bg-1);
  border: 1px solid var(--color-border);
  color: var(--color-text-1);
  border-radius: 4px;
  padding: 4px 8px;
  font-size: 12px;
  font-weight: 600;
}
.shot-prompt {
  background: var(--color-bg-2);
  border-radius: var(--radius-sm);
  padding: 8px 10px;
}
.prompt-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
  flex-wrap: wrap;
}
.prompt-label {
  font-size: 10px;
  color: var(--color-text-4);
  text-transform: uppercase;
  letter-spacing: 0.5px;
  font-weight: 600;
}
.prompt-tools {
  display: flex;
  gap: 4px;
}
.reset-btn {
  font-size: 11px;
  color: var(--color-accent-2);
  padding: 2px 6px;
  border-radius: var(--radius-sm);
}
.reset-btn:disabled {
  opacity: 0.4;
  cursor: default;
}
.reset-btn:hover {
  background: var(--grad-primary-soft);
}
.prompt-edit {
  width: 100%;
  resize: vertical;
  min-height: 88px;
  background: var(--color-bg-1);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  color: var(--color-text-2);
  font-size: 12px;
  line-height: 1.5;
  padding: 8px;
  font-family: inherit;
}
.prompt-edit:focus {
  outline: none;
  border-color: var(--color-accent);
}
.composed {
  margin: 8px 0 0;
  padding: 8px;
  background: var(--color-bg-0);
  border-radius: var(--radius-sm);
  font-size: 11px;
  color: var(--color-text-3);
  white-space: pre-wrap;
  line-height: 1.5;
  max-height: 160px;
  overflow: auto;
}
.shot-actions {
  display: flex;
  gap: var(--space-2);
  flex-wrap: wrap;
}
.shot-actions > * {
  flex: 1;
}
.voice-pick {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--color-text-3);
}
.vo-player {
  width: 100%;
  margin-top: 8px;
  height: 32px;
}
</style>
