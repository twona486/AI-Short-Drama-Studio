<script setup lang="ts">
import { estimateImage, generationEstimateLabel, confirmGenerationBatch } from '@/services/ai/generationCosts'
import { confirmAction } from '@/utils/confirmAction'
import { t as translate } from '@/i18n'
import { ref, computed, onMounted, shallowReactive } from 'vue'
import { useRouter } from 'vue-router'
import { useProjectStore, useAssetsStore, useToastStore, useLibraryStore, useSettingsStore } from '@/stores'
import { generateImage, characterSheetPrompt, ensureCharacterSheetWhiteBackground, scenePlatePrompt } from '@/services/ai'
import { imageModelForProject } from '@/services/ai/runtime'
import { DRAW_THINGS_PROVIDER } from '@/services/ai/drawThingsOptions'
import { effectiveImagePrompt } from '@/utils/shot'
import {
  collectShotRefIds,
  composeShotImagePrompt,
  imageRefSlots,
  missingCastAssets,
  boundSubjectIds,
  sceneAssetForShot
} from '@/utils/consistency'
import GlassCard from '@/components/common/GlassCard.vue'
import GradientButton from '@/components/common/GradientButton.vue'
import EmptyState from '@/components/common/EmptyState.vue'
import Tag from '@/components/common/Tag.vue'
import ProgressRing from '@/components/common/ProgressRing.vue'
import AssetPicker from '@/components/common/AssetPicker.vue'
import ImageModelSelect from '@/components/settings/ImageModelSelect.vue'
import { lookFromScript } from '@/utils/visualStyle'
import { openLightbox } from '@/composables/useLightbox'
import { pickLocalFiles } from '@/utils/pickLocalFiles'
import type { Shot, ID, Subject, Scene } from '@/types'

const router = useRouter()
const project = useProjectStore()
const assets = useAssetsStore()
const library = useLibraryStore()
const toast = useToastStore()
const settings = useSettingsStore()

const generating = ref<Set<string>>(new Set())
const drawThingsJobs = shallowReactive(new Map<string, AbortController>())
function drawThingsSignal(id: string) {
  if (settings.config.image.provider !== DRAW_THINGS_PROVIDER) return undefined
  const controller = new AbortController()
  drawThingsJobs.set(id, controller)
  return controller.signal
}

function cancelDrawThings(id: string) {
  drawThingsJobs.get(id)?.abort()
}

function finishDrawThingsRequest(id: string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  drawThingsJobs.delete(id)
}

function reportCancelled(signal?: AbortSignal) {
  if (!signal?.aborted) return false
  toast.info(translate('drawThings.cancelled'))
  return true
}
const progress = ref<Record<string, string>>({})
const imageUrls = ref<Record<string, string>>({})
const refUrls = ref<Record<string, string[]>>({})
const historyUrls = ref<Record<string, string>>({})
const picker = ref<{ mode: 'main' | 'ref'; shotId: string } | null>(null)

onMounted(async () => {
  if (!project.current?.shots.length) {
    toast.warn(translate('common.makeStoryboardFirst'))
    router.push('/storyboard')
    return
  }
  await loadImages()
  await loadRefImages()
  await loadHistory()
  await loadCastImages()
})

const shots = computed(() => project.current?.shots ?? [])
const aspectRatio = computed(() => project.current?.settings.aspectRatio ?? '16:9')
const width = computed(() => project.current?.settings.width ?? 1280)
const height = computed(() => project.current?.settings.height ?? 720)
const style = computed(() => project.current?.script?.style ?? 'cinematic')
const projectRefIds = computed(() => project.current?.script?.referenceAssetIds ?? [])
const projectRefUrls = ref<string[]>([])
const projectRefIdList = computed(() => projectRefIds.value)
const subjects = computed(() => project.current?.subjects ?? [])
const scenes = computed(() => project.current?.scenes ?? [])
const sheetUrls = ref<Record<string, string>>({})
const plateUrls = ref<Record<string, string>>({})
const missing = computed(() =>
  project.current
    ? missingCastAssets(project.current)
    : { subjects: [] as Subject[], scenes: [] as Scene[] }
)

async function loadCastImages() {
  const nextSheets: Record<string, string> = {}
  const nextPlates: Record<string, string> = {}
  for (const s of subjects.value) {
    if (!s.designSheetAssetId) continue
    const u = await assets.getUrl(s.designSheetAssetId)
    if (u) nextSheets[s.id] = u
  }
  for (const s of scenes.value) {
    if (!s.plateAssetId) continue
    const u = await assets.getUrl(s.plateAssetId)
    if (u) nextPlates[s.id] = u
  }
  sheetUrls.value = nextSheets
  plateUrls.value = nextPlates
}

async function productRefBlobs(): Promise<Blob[]> {
  const blobs: Blob[] = []
  for (const id of projectRefIds.value) {
    const b = await assets.getBlob(id)
    if (b) blobs.push(b)
  }
  return blobs.slice(0, 3)
}

async function loadImages() {
  for (const s of shots.value) {
    if (s.imageAssetId) {
      const url = await assets.getUrl(s.imageAssetId)
      if (url) imageUrls.value[s.id] = url
    }
  }
}

async function loadHistory() {
  const next: Record<string, string> = {}
  for (const s of shots.value) {
    for (const id of s.imageHistoryIds ?? []) {
      const url = await assets.getUrl(id)
      if (url) next[id] = url
    }
  }
  historyUrls.value = { ...historyUrls.value, ...next }
}

async function loadRefImages() {
  projectRefUrls.value = []
  for (const id of projectRefIds.value) {
    const url = await assets.getUrl(id)
    if (url && !projectRefUrls.value.includes(url)) {
      projectRefUrls.value.push(url)
    }
  }
  for (const s of shots.value) {
    if (s.referenceAssetIds && s.referenceAssetIds.length > 0) {
      const urls: string[] = []
      for (const id of s.referenceAssetIds) {
        const u = await assets.getUrl(id)
        if (u) urls.push(u)
      }
      refUrls.value[s.id] = urls
    }
  }
}

async function collectRefBlobs(shot: Shot): Promise<{ blobs: Blob[]; labels: string[] }> {
  if (!project.current) return { blobs: [], labels: [] }
  const bundle = collectShotRefIds(shot, project.current)
  const blobs: Blob[] = []
  const labels: string[] = []
  for (let i = 0; i < bundle.ids.length; i++) {
    const b = await assets.getBlob(bundle.ids[i])
    if (!b) continue
    blobs.push(b)
    labels.push(bundle.labels[i])
  }
  return { blobs, labels }
}

function kindLabel(k: string) {
  return k === 'animal' ? translate('images.animal') : k === 'other' ? translate('images.object') : translate('images.person')
}

function shotLockPreview(shot: Shot): { url?: string; label: string }[] {
  if (!project.current) return []
  return imageRefSlots(shot, project.current)
    .filter((s) => s.locked)
    .map((s) => {
      const sub = subjects.value.find((x) => x.designSheetAssetId === s.id)
      const scn = scenes.value.find((x) => x.plateAssetId === s.id)
      const url = (sub && sheetUrls.value[sub.id]) || (scn && plateUrls.value[scn.id])
      return { url, label: s.label }
    })
}

function selectedSubjectIds(shot: Shot) {
  return boundSubjectIds(shot, subjects.value)
}

function toggleSubjectRef(shot: Shot, id: ID, checked: boolean) {
  const selected = new Set(selectedSubjectIds(shot))
  if (checked) selected.add(id)
  else selected.delete(id)
  project.updateShot(shot.id, { subjectIds: [...selected], manualSubjectRefs: true })
}

function promptOf(shot: Shot) {
  return effectiveImagePrompt(shot)
}

function updateImagePrompt(shot: Shot, value: string) {
  project.updateShot(shot.id, { imagePrompt: value })
}

function resetImagePrompt(shot: Shot) {
  project.updateShot(shot.id, { imagePrompt: shot.visualPrompt })
  toast.info(translate('images.originalRestored'))
}

async function generateSubjectSheet(sub: Subject) {
  if (!project.current || generating.value.has(sub.id)) return
  generating.value.add(sub.id)
  const signal = drawThingsSignal(sub.id)
  try {
    progress.value[sub.id] = translate('images.progressCharacter')
    const refs = await productRefBlobs()
    const useRefs = refs.length > 0 && (Boolean(sub.fromReference) || sub.kind === 'other')
    const look = lookFromScript(project.current.script)
    const prompt = ensureCharacterSheetWhiteBackground(
      sub.sheetPrompt?.trim() || characterSheetPrompt(sub, look.style, useRefs, look)
    )
    if (prompt !== (sub.sheetPrompt || '')) {
      project.updateSubject(sub.id, { sheetPrompt: prompt })
    }
    const result = await generateImage(
      {
        prompt,
        style: look.style,
        width: 1792,
        height: 1024,
        aspectRatio: '16:9',
        referenceImages: useRefs ? refs : undefined,
        referenceLabels: useRefs
          ? refs.map(() => `photo of character "${sub.name}", copy identity exactly`)
          : undefined,
        model: imageModelForProject(project.current.pipelineMode),
        signal
      },
      (msg) => {
        progress.value[sub.id] = msg
      }
    )
    finishDrawThingsRequest(sub.id, signal)
    const asset = await assets.add(result.blob, 'image', 'ai-generated', {
      filename: `character_${sub.name}_${Date.now().toString(36)}`,
      prompt,
      projectId: project.current.id
    })
    await library.addCategorized(result.blob, 'character', 'ai-generated', {
      filename: asset.filename,
      prompt
    })
    project.updateSubject(sub.id, { designSheetAssetId: asset.id })
    await project.save()
    const url = await assets.getUrl(asset.id)
    if (url) sheetUrls.value = { ...sheetUrls.value, [sub.id]: url }
    toast.success(translate('images.characterReady', { p0: sub.name }))
  } catch (e: any) {
    if (!reportCancelled(signal)) toast.error(translate('images.characterFailed', { p0: sub.name, p1: e.message }))
  } finally {
    drawThingsJobs.delete(sub.id)
    generating.value.delete(sub.id)
    delete progress.value[sub.id]
  }
}

async function generateScenePlate(scn: Scene) {
  if (!project.current || generating.value.has(scn.id)) return
  generating.value.add(scn.id)
  const signal = drawThingsSignal(scn.id)
  try {
    progress.value[scn.id] = translate('images.progressScene')
    const look = lookFromScript(project.current.script)
    const prompt = scenePlatePrompt(scn, look.style, look)
    const result = await generateImage(
      {
        prompt,
        style: look.style,
        width: width.value,
        height: height.value,
        aspectRatio: aspectRatio.value,
        model: imageModelForProject(project.current.pipelineMode),
        signal
      },
      (msg) => {
        progress.value[scn.id] = msg
      }
    )
    finishDrawThingsRequest(scn.id, signal)
    const asset = await assets.add(result.blob, 'image', 'ai-generated', {
      filename: `scene_${scn.name}_${Date.now().toString(36)}`,
      prompt,
      projectId: project.current.id
    })
    await library.addCategorized(result.blob, 'scene', 'ai-generated', {
      filename: asset.filename,
      prompt
    })
    project.updateScene(scn.id, { plateAssetId: asset.id })
    await project.save()
    const url = await assets.getUrl(asset.id)
    if (url) plateUrls.value = { ...plateUrls.value, [scn.id]: url }
    toast.success(translate('images.sceneReady', { p0: scn.name }))
  } catch (e: any) {
    if (!reportCancelled(signal)) toast.error(translate('images.sceneFailed', { p0: scn.name, p1: e.message }))
  } finally {
    drawThingsJobs.delete(scn.id)
    generating.value.delete(scn.id)
    delete progress.value[scn.id]
  }
}

function pendingCast() {
  return {
    subjects: missing.value.subjects.filter((sub) => !generating.value.has(sub.id)),
    scenes: missing.value.scenes.filter((scene) => !generating.value.has(scene.id))
  }
}

async function confirmMissingCast() {
  const cast = pendingCast()
  const projectId = project.current?.id
  if (!cast.subjects.length && !cast.scenes.length) return
  const message = translate('batch.cast', { characters: cast.subjects.length, scenes: cast.scenes.length })
  if (!await confirmGenerationBatch(message, imageBatchCosts([], cast)) || project.current?.id !== projectId) return
  await generateMissingCast(cast)
}

async function generateMissingCast(cast = pendingCast()) {
  for (const sub of cast.subjects) {
    if (!generating.value.has(sub.id)) await generateSubjectSheet(sub)
  }
  for (const scn of cast.scenes) {
    if (!generating.value.has(scn.id)) await generateScenePlate(scn)
  }
}

function imageRequestEstimate() {
  return estimateImage({ width: width.value, height: height.value, aspectRatio: aspectRatio.value })
}

function imageBatchCosts(targets = shots.value.filter((shot) => !shot.imageAssetId && !generating.value.has(shot.id)), cast = pendingCast()) {
  return [
    ...Array.from({ length: targets.length + cast.scenes.length }, imageRequestEstimate),
    ...cast.subjects.map(() => estimateImage({ width: 1792, height: 1024, aspectRatio: '16:9' }))
  ]
}

async function generateOne(shot: Shot, prepareCast = true) {
  if (!project.current || generating.value.has(shot.id)) return
  const projectId = project.current.id
  generating.value.add(shot.id)
  const signal = drawThingsSignal(shot.id)
  try {
    if (prepareCast && (missing.value.subjects.length || missing.value.scenes.length)) {
      progress.value[shot.id] = translate('images.progressPrepareRefs')
      await generateMissingCast()
    }
    progress.value[shot.id] = translate('images.preparing')
    if (project.current?.id !== projectId) return
    shot = shots.value.find((item) => item.id === shot.id) ?? shot
    const { blobs: refBlobs, labels } = await collectRefBlobs(shot)
    if (project.current?.id !== projectId) return
    const prompt = composeShotImagePrompt(
      shot,
      project.current,
      promptOf(shot) || shot.title
    )
    if (refBlobs.length > 0) {
      progress.value[shot.id] = translate('images.progressImageToImage', { p0: refBlobs.length })
    } else {
      progress.value[shot.id] = translate('images.progressTextToImage')
    }

    const result = await generateImage(
      {
        prompt,
        style: lookFromScript(project.current.script).style,
        width: width.value,
        height: height.value,
        aspectRatio: aspectRatio.value,
        shotId: shot.id,
        referenceImages: refBlobs.length > 0 ? refBlobs : undefined,
        referenceLabels: labels.length > 0 ? labels : undefined,
        model: imageModelForProject(project.current.pipelineMode),
        signal
      },
      (msg) => {
        progress.value[shot.id] = msg
      }
    )
    if (project.current?.id !== projectId) return
    progress.value[shot.id] = translate('images.progressSave')
    finishDrawThingsRequest(shot.id, signal)
    const asset = await assets.add(result.blob, 'image', 'ai-generated', {
      filename: `shot_${shot.index + 1}_${Date.now().toString(36)}`,
      prompt,
      generation: result.generation,
      projectId: project.current.id,
      shotId: shot.id
    })
    await library.addCategorized(result.blob, 'other', 'ai-generated', {
      filename: asset.filename,
      prompt
    })
    project.assignShotImage(shot.id, asset.id)
    await project.save()
    const url = await assets.getUrl(asset.id)
    if (url) imageUrls.value[shot.id] = url
    await loadHistory()
    toast.success(
      translate('images.shotImageReady', { p0: shot.index + 1, p1: refBlobs.length > 0 ? translate('images.lockedCount', { p0: refBlobs.length }) : '' })
    )
  } catch (e: any) {
    if (!reportCancelled(signal)) toast.error(translate('images.shotImageFailed', { p0: shot.index + 1, p1: e.message }))
  } finally {
    drawThingsJobs.delete(shot.id)
    generating.value.delete(shot.id)
    delete progress.value[shot.id]
  }
}

async function generateAll() {
  const projectId = project.current?.id
  const cast = pendingCast()
  const targets = shots.value.filter((shot) => !shot.imageAssetId && !generating.value.has(shot.id))
  if (!targets.length && !cast.subjects.length && !cast.scenes.length) {
    toast.warn(translate('batch.empty'))
    return
  }
  const message = translate('batch.images', { shots: targets.length, characters: cast.subjects.length, scenes: cast.scenes.length })
  if (!await confirmGenerationBatch(message, imageBatchCosts(targets, cast)) || project.current?.id !== projectId) return
  await generateMissingCast(cast)
  for (const shot of targets) {
    if (project.current?.id !== projectId) break
    if (!shot.imageAssetId && !generating.value.has(shot.id)) await generateOne(shot, false)
  }
}

async function regenerate(shot: Shot) {
  if (!await confirmAction(translate('images.regenerateConfirm', { number: shot.index + 1 }))) return
  await generateOne(shot)
}

async function triggerRefUpload(shotId: string) {
  const shot = shots.value.find((s) => s.id === shotId)
  if (!shot) return
  let files: File[]
  try {
    files = await pickLocalFiles({ kind: 'image', multiple: true })
  } catch (e: any) {
    toast.error(e?.message || translate('common.referenceReadFailed'))
    return
  }
  let count = 0
  for (const file of files) {
    if (!file.type.startsWith('image/')) continue
    try {
      const asset = await assets.add(file, 'image', 'uploaded', {
        filename: file.name,
        projectId: project.current?.id,
        shotId: shot.id
      })
      const ids = [...(shot.referenceAssetIds ?? []), asset.id]
      project.updateShot(shot.id, { referenceAssetIds: ids })
      const url = await assets.getUrl(asset.id)
      if (url) {
        const list = refUrls.value[shot.id] ?? []
        refUrls.value[shot.id] = [...list, url]
      }
      count++
    } catch (e) {
      console.error('upload ref failed', e)
    }
  }
  if (count > 0) toast.success(translate('images.referencesAddedToLibrary', { p0: count }))
}

async function removeRef(shot: Shot, assetId: string) {
  const ids = (shot.referenceAssetIds ?? []).filter((i) => i !== assetId)
  project.updateShot(shot.id, { referenceAssetIds: ids })
  const urls: string[] = []
  for (const id of ids) {
    const u = await assets.getUrl(id)
    if (u) urls.push(u)
  }
  refUrls.value[shot.id] = urls
}

async function triggerProjectRefUpload() {
  if (!project.current?.script) {
    toast.warn(translate('common.emptyProject'))
    return
  }
  let files: File[]
  try {
    files = await pickLocalFiles({ kind: 'image', multiple: true })
  } catch (e: any) {
    toast.error(e?.message || translate('common.referenceReadFailed'))
    return
  }
  const script = project.current.script
  const ids = [...(script.referenceAssetIds ?? [])]
  let count = 0
  for (const file of files) {
    if (!file.type.startsWith('image/')) continue
    try {
      const asset = await assets.add(file, 'image', 'uploaded', {
        filename: file.name,
        projectId: project.current?.id
      })
      ids.push(asset.id)
      const url = await assets.getUrl(asset.id)
      if (url && !projectRefUrls.value.includes(url)) {
        projectRefUrls.value.push(url)
      }
      count++
    } catch (e) {
      console.error('upload ref failed', e)
    }
  }
  project.setScript({ ...script, referenceAssetIds: ids })
  if (count > 0) toast.success(translate('images.projectReferencesAdded', { p0: count }))
}

async function removeProjectRef(assetId: string) {
  if (!project.current?.script) return
  const script = project.current.script
  const ids = (script.referenceAssetIds ?? []).filter((i) => i !== assetId)
  project.setScript({ ...script, referenceAssetIds: ids })
  projectRefUrls.value = []
  for (const id of ids) {
    const u = await assets.getUrl(id)
    if (u) projectRefUrls.value.push(u)
  }
}

async function onPickerConfirm(ids: ID[]) {
  const ctx = picker.value
  picker.value = null
  if (!ctx || ids.length === 0) return
  const shot = shots.value.find((s) => s.id === ctx.shotId)
  if (!shot) return

  if (ctx.mode === 'main') {
    const id = ids[0]
    project.assignShotImage(shot.id, id)
    await project.save()
    const url = await assets.getUrl(id)
    if (url) imageUrls.value[shot.id] = url
    await loadHistory()
    toast.success(translate('images.shotImageSelected', { p0: shot.index + 1 }))
    return
  }

  const merged = [...new Set([...(shot.referenceAssetIds ?? []), ...ids])]
  project.updateShot(shot.id, { referenceAssetIds: merged })
  const urls: string[] = []
  for (const id of merged) {
    const u = await assets.getUrl(id)
    if (u) urls.push(u)
  }
  refUrls.value[shot.id] = urls
  toast.success(translate('images.referencesFromLibrary', { p0: ids.length }))
}

async function restoreHistory(shot: Shot, assetId: ID) {
  project.assignShotImage(shot.id, assetId)
  await project.save()
  const url = await assets.getUrl(assetId)
  if (url) imageUrls.value[shot.id] = url
  await loadHistory()
  toast.success(translate('common.versionRestored'))
}

function next() {
  router.push('/videos')
}
</script>

<template>
  <div class="page">
    <header class="page-head">
      <div>
        <h1>{{ $t('images.heading') }}</h1>
        <p>{{ $t('images.workflowHint') }}</p>
      </div>
      <div class="head-actions">
        <GradientButton type="ghost" @click="router.push('/storyboard')">{{ $t('common.previousStep') }}</GradientButton>
        <ImageModelSelect />
        <GradientButton
          icon="✨"
          :loading="generating.size > 0"
          @click="generateAll"
        >
          {{ generating.size > 0 ? $t('images.generatingCount', { p0: generating.size }) : $t('images.batchGenerate') }}
          <small>{{ generationEstimateLabel(imageBatchCosts()) }}</small>
        </GradientButton>
        <GradientButton icon="→" @click="next">{{ $t('images.next') }}</GradientButton>
      </div>
    </header>

    <GlassCard padding="md" class="cast-board">
      <div class="pr-head">
        <div>
          <h3>{{ $t('images.characterDesign') }}</h3>
          <p>
            {{ $t('images.characterTip') }}
          </p>
        </div>
        <GradientButton
          size="sm"
          :loading="subjects.some((s) => generating.has(s.id)) || scenes.some((s) => generating.has(s.id))"
          :disabled="!missing.subjects.length && !missing.scenes.length"
          @click="confirmMissingCast"
        >
          {{ missing.subjects.length || missing.scenes.length ? $t('images.generateMissing') : $t('images.allReady') }}
          <small>{{ generationEstimateLabel(imageBatchCosts([], pendingCast())) }}</small>
        </GradientButton>
      </div>
      <div v-if="subjects.length === 0" class="pr-empty">
        {{ $t('images.noSubjects') }}
      </div>
      <div v-else class="cast-grid">
        <div v-for="sub in subjects" :key="sub.id" class="cast-card">
          <div class="cast-thumb">
            <img
              v-if="sheetUrls[sub.id] && !drawThingsJobs.has(sub.id)"
              class="zoomable"
              :src="sheetUrls[sub.id]"
              :alt="sub.name"
              :title="$t('common.clickFullImage')"
              @click="openLightbox(sheetUrls[sub.id], 'image', sub.name)"
            />
            <div v-else-if="generating.has(sub.id)" class="placeholder generating-placeholder">
              <ProgressRing :progress="0.5" :size="40" :stroke-width="3" />
              <div class="progress-msg">{{ progress[sub.id] }}</div>
              <button v-if="drawThingsJobs.has(sub.id)" type="button" @click="cancelDrawThings(sub.id)">{{ $t('drawThings.stopWaiting') }}</button>
            </div>
            <div v-else class="placeholder">
              <div class="placeholder-icon">👤</div>
              <div class="placeholder-text">{{ $t('images.pendingCharacter') }}</div>
            </div>
          </div>
          <div class="cast-meta">
            <div class="cast-name">
              {{ sub.name }}
              <Tag size="sm">{{ kindLabel(sub.kind) }}</Tag>
              <Tag v-if="sub.fromReference" type="accent" size="sm">{{ $t('common.referenceImage') }}</Tag>
            </div>
            <textarea
              class="cast-desc"
              rows="2"
              :value="sub.description"
              @blur="project.updateSubject(sub.id, { description: ($event.target as HTMLTextAreaElement).value })"
            />
            <GradientButton
              size="sm"
              :type="sub.designSheetAssetId ? 'ghost' : 'primary'"
              :loading="generating.has(sub.id)"
              @click="generateSubjectSheet(sub)"
            >
              {{ sub.designSheetAssetId ? $t('images.regenerateCharacter') : $t('images.generateCharacter') }}
            </GradientButton>
          </div>
        </div>
      </div>

      <div class="pr-head scene-head">
        <div>
          <h3>{{ $t('images.scenePlate') }}</h3>
          <p>{{ $t('images.scenePlateDesc') }}</p>
        </div>
      </div>
      <div v-if="scenes.length === 0" class="pr-empty">{{ $t('images.noScenes') }}</div>
      <div v-else class="cast-grid">
        <div v-for="scn in scenes" :key="scn.id" class="cast-card">
          <div class="cast-thumb">
            <img
              v-if="plateUrls[scn.id] && !drawThingsJobs.has(scn.id)"
              class="zoomable"
              :src="plateUrls[scn.id]"
              :alt="scn.name"
              :title="$t('common.clickFullImage')"
              @click="openLightbox(plateUrls[scn.id], 'image', scn.name)"
            />
            <div v-else-if="generating.has(scn.id)" class="placeholder generating-placeholder">
              <ProgressRing :progress="0.5" :size="40" :stroke-width="3" />
              <div class="progress-msg">{{ progress[scn.id] }}</div>
              <button v-if="drawThingsJobs.has(scn.id)" type="button" @click="cancelDrawThings(scn.id)">{{ $t('drawThings.stopWaiting') }}</button>
            </div>
            <div v-else class="placeholder">
              <div class="placeholder-icon">🏞</div>
              <div class="placeholder-text">{{ $t('images.pendingScene') }}</div>
            </div>
          </div>
          <div class="cast-meta">
            <div class="cast-name">{{ scn.name }}</div>
            <textarea
              class="cast-desc"
              rows="2"
              :value="scn.description"
              @blur="project.updateScene(scn.id, { description: ($event.target as HTMLTextAreaElement).value })"
            />
            <GradientButton
              size="sm"
              :type="scn.plateAssetId ? 'ghost' : 'primary'"
              :loading="generating.has(scn.id)"
              @click="generateScenePlate(scn)"
            >
              {{ scn.plateAssetId ? $t('images.regenerateScene') : $t('images.generateScene') }}
            </GradientButton>
          </div>
        </div>
      </div>
    </GlassCard>

    <GlassCard padding="md" class="project-refs">
      <div class="pr-head">
        <div>
          <h3>{{ $t('images.extraReferences') }}</h3>
          <p>{{ $t('images.projectReferenceHint') }}</p>
        </div>
        <button class="upload-btn" @click="triggerProjectRefUpload">
          {{ $t('images.upload') }}
        </button>
      </div>
      <div v-if="projectRefUrls.length === 0" class="pr-empty">
        {{ $t('images.noProjectReferences') }}
      </div>
      <div v-else class="pr-list">
        <div v-for="(url, i) in projectRefUrls" :key="i" class="pr-item">
          <img
            class="zoomable"
            :src="url"
            alt=""
            :title="$t('common.clickFullImage')"
            @click="openLightbox(url)"
          />
          <button
            class="pr-del"
            @click="removeProjectRef(projectRefIdList[i])"
            :title="$t('images.removeProjectReference')"
          >×</button>
        </div>
      </div>
    </GlassCard>

    <EmptyState
      v-if="shots.length === 0"
      icon="🎨"
      :title="$t('common.noStoryboard')"
      :description="$t('common.goToStoryboard')"
    />

    <div v-else class="grid">
      <GlassCard
        v-for="shot in shots"
        :key="shot.id"
        padding="md"
        :class="['shot-card', { generating: generating.has(shot.id) }]"
      >
        <div class="shot-head">
          <div class="shot-num">{{ shot.index + 1 }}</div>
          <div class="shot-title">{{ shot.title }}</div>
          <Tag v-if="shot.imageAssetId" type="success" size="sm">{{ $t('common.generated') }}</Tag>
          <Tag v-else-if="generating.has(shot.id)" type="warning" size="sm">{{ $t('common.generating') }}</Tag>
          <Tag v-else size="sm">{{ $t('common.pendingGeneration') }}</Tag>
        </div>

        <div class="shot-image">
          <img
            v-if="imageUrls[shot.id] && !drawThingsJobs.has(shot.id)"
            class="zoomable"
            :src="imageUrls[shot.id]"
            :alt="shot.title"
            :title="$t('common.clickFullImage')"
            @click="openLightbox(imageUrls[shot.id], 'image', shot.title)"
          />
          <div v-else-if="generating.has(shot.id)" class="placeholder generating-placeholder">
            <ProgressRing :progress="0.5" :size="60" :stroke-width="3" />
            <div class="progress-msg">{{ progress[shot.id] || $t('common.preparing') }}</div>
            <button v-if="drawThingsJobs.has(shot.id)" type="button" @click="cancelDrawThings(shot.id)">{{ $t('drawThings.stopWaiting') }}</button>
          </div>
          <div v-else class="placeholder">
            <div class="placeholder-icon">🖼</div>
            <div class="placeholder-text">{{ $t('common.outOfDate') }}</div>
          </div>
        </div>

        <div
          v-if="(shot.imageHistoryIds?.length ?? 0) > 0"
          class="history"
        >
          <span class="history-label">{{ $t('common.history') }}</span>
          <button
            v-for="hid in shot.imageHistoryIds"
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

        <div class="shot-prompt">
          <div class="prompt-bar">
            <div class="prompt-label">{{ $t('images.editablePrompt') }}</div>
            <button class="reset-btn" @click="resetImagePrompt(shot)">{{ $t('images.restoreOriginal') }}</button>
          </div>
          <textarea
            class="prompt-edit"
            rows="4"
            :value="shot.imagePrompt ?? shot.visualPrompt"
            :placeholder="$t('images.promptPlaceholder')"
            @input="updateImagePrompt(shot, ($event.target as HTMLTextAreaElement).value)"
          />
        </div>

        <fieldset v-if="subjects.length || scenes.length" class="shot-cast-links" :disabled="generating.has(shot.id)">
          <legend>{{ $t('images.shotCastLinks') }}</legend>
          <div v-if="subjects.length" class="shot-subjects">
            <label v-for="subject in subjects" :key="subject.id">
              <input
                type="checkbox"
                :checked="selectedSubjectIds(shot).includes(subject.id)"
                @change="toggleSubjectRef(shot, subject.id, ($event.target as HTMLInputElement).checked)"
              />
              {{ subject.name }}
            </label>
            <button
              v-if="shot.manualSubjectRefs"
              type="button"
              class="reset-btn"
              @click="project.updateShot(shot.id, { subjectIds: [], manualSubjectRefs: false })"
            >{{ $t('images.autoSubjectRefs') }}</button>
          </div>
          <label v-if="scenes.length" class="shot-scene">
            {{ $t('images.shotScene') }}
            <select
              :value="shot.sceneId || ''"
              @change="project.updateShot(shot.id, { sceneId: ($event.target as HTMLSelectElement).value || undefined })"
            >
              <option value="">{{ $t('images.autoSceneRef', { name: project.current && sceneAssetForShot({ ...shot, sceneId: undefined }, project.current)?.name }) }}</option>
              <option v-for="scene in scenes" :key="scene.id" :value="scene.id">{{ scene.name }}</option>
            </select>
          </label>
        </fieldset>

        <div class="shot-refs">
          <div class="refs-head">
            <span class="refs-label">
              {{ $t('images.lockReferences') }}
              <Tag v-if="shotLockPreview(shot).length" type="accent" size="sm">
                {{ shotLockPreview(shot).length }} {{ $t('common.imageCounter') }}
              </Tag>
            </span>
          </div>
          <div v-if="shotLockPreview(shot).length" class="refs-list">
            <div
              v-for="(item, i) in shotLockPreview(shot)"
              :key="`${shot.id}-lock-${i}`"
              class="ref-item inherited"
              :title="item.label"
            >
              <img
                v-if="item.url"
                class="zoomable"
                :src="item.url"
                alt=""
                :title="$t('common.clickFullImage')"
                @click="openLightbox(item.url)"
              />
            </div>
          </div>
          <div v-else class="refs-empty">{{ $t('images.noReferences') }}</div>
        </div>

        <div class="shot-refs">
          <div class="refs-head">
            <span class="refs-label">
              {{ $t('images.references') }}
              <Tag v-if="(shot.referenceAssetIds?.length ?? 0) > 0" type="info" size="sm">
                {{ shot.referenceAssetIds?.length }} {{ $t('common.imageCounter') }}
              </Tag>
            </span>
            <div class="refs-actions">
              <button class="upload-mini" @click="picker = { mode: 'ref', shotId: shot.id }">
                {{ $t('common.resourceLibrary') }}
              </button>
              <button class="upload-mini" @click="triggerRefUpload(shot.id)">
                {{ $t('images.upload') }}
              </button>
            </div>
          </div>
          <div
            v-if="(refUrls[shot.id]?.length ?? 0) > 0"
            class="refs-list"
          >
            <div
              v-for="(url, i) in (refUrls[shot.id] ?? [])"
              :key="`s-${i}`"
              class="ref-item"
            >
              <img
                class="zoomable"
                :src="url"
                alt=""
                :title="$t('common.clickFullImage')"
                @click="openLightbox(url)"
              />
              <button
                v-if="shot.referenceAssetIds?.[i]"
                class="ref-del"
                @click="removeRef(shot, shot.referenceAssetIds[i])"
                :title="$t('images.removeShotReference')"
              >×</button>
            </div>
          </div>
        </div>

        <div class="shot-actions">
          <GradientButton
            v-if="!shot.imageAssetId"
            size="sm"
            icon="✨"
            :loading="generating.has(shot.id)"
            @click="generateOne(shot)"
          >
            {{ $t('common.generateImage') }}
            <small>{{ generationEstimateLabel(imageBatchCosts([shot])) }}</small>
          </GradientButton>
          <template v-else>
            <GradientButton
              size="sm"
              type="ghost"
              icon="🔄"
              :loading="generating.has(shot.id)"
              @click="regenerate(shot)"
            >
              {{ $t('common.regenerate') }}
              <small>{{ generationEstimateLabel(imageBatchCosts([shot])) }}</small>
            </GradientButton>
            <GradientButton
              size="sm"
              type="secondary"
              :disabled="generating.has(shot.id)"
              @click="generateOne(shot)"
            >
              {{ $t('images.another') }}
            </GradientButton>
          </template>
          <GradientButton
            size="sm"
            type="ghost"
            @click="picker = { mode: 'main', shotId: shot.id }"
          >
            {{ $t('common.useFromLibrary') }}
          </GradientButton>
        </div>
      </GlassCard>
    </div>

    <AssetPicker
      :open="!!picker"
      kind="image"
      :multiple="picker?.mode === 'ref'"
      :title="picker?.mode === 'ref' ? $t('images.addReferenceFromLibrary') : $t('images.useImageFromLibrary')"
      show-library
      @close="picker = null"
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
  align-items: center;
}
.head-actions :deep(.img-model) {
  flex: 0 1 220px;
}

.project-refs {
  margin-bottom: var(--space-4);
}
.cast-board {
  margin-bottom: var(--space-4);
}
.scene-head {
  margin-top: var(--space-4);
}
.cast-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: var(--space-3);
}
.cast-card {
  background: var(--color-bg-2);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  overflow: hidden;
}
.cast-thumb {
  aspect-ratio: 16/9;
  background: #111;
}
.cast-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.cast-meta {
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.cast-name {
  font-size: 13px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 6px;
}
.cast-desc {
  width: 100%;
  resize: vertical;
  min-height: 48px;
  background: var(--color-bg-1);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  color: var(--color-text-2);
  font-size: 11px;
  line-height: 1.45;
  padding: 6px 8px;
  font-family: inherit;
}
.refs-empty {
  font-size: 11px;
  color: var(--color-text-4);
}
.pr-head {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  margin-bottom: var(--space-3);
}
.pr-head h3 {
  font-size: 13px;
  font-weight: 600;
  margin: 0;
}
.pr-head p {
  font-size: 11px;
  color: var(--color-text-3);
  margin: 0;
}
.pr-head > div {
  flex: 1;
}
.upload-btn {
  background: var(--grad-primary-soft);
  color: var(--color-text-1);
  padding: 6px 14px;
  border-radius: var(--radius-sm);
  font-size: 12px;
  font-weight: 500;
  border: 1px solid var(--color-accent);
  transition: all var(--duration-fast);
}
.upload-btn:hover {
  background: var(--grad-primary);
}
.pr-empty {
  font-size: 12px;
  color: var(--color-text-4);
  padding: var(--space-3);
  background: var(--color-bg-2);
  border-radius: var(--radius-sm);
  border: 1px dashed var(--color-border);
}
.pr-list {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.pr-item {
  position: relative;
  width: 80px;
  height: 80px;
  border-radius: var(--radius-sm);
  overflow: hidden;
  border: 1px solid var(--color-border);
}
.pr-item img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.pr-del {
  position: absolute;
  top: 2px;
  right: 2px;
  width: 20px;
  height: 20px;
  background: rgba(0, 0, 0, 0.6);
  color: white;
  border-radius: 50%;
  font-size: 14px;
  line-height: 1;
}
.pr-del:hover {
  background: var(--color-error);
}

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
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
.shot-image {
  position: relative;
  aspect-ratio: 16/9;
  background: var(--color-bg-2);
  border-radius: var(--radius-md);
  overflow: hidden;
  border: 1px solid var(--color-border);
}
.shot-image img {
  width: 100%;
  height: 100%;
  object-fit: cover;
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
}
.generating-placeholder {
  background: var(--grad-primary-soft);
}
.placeholder-icon {
  font-size: 32px;
  opacity: 0.5;
}
.placeholder-text {
  font-size: 12px;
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
.history-item:hover {
  border-color: var(--color-accent);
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
  margin-bottom: 4px;
}
.prompt-label {
  font-size: 10px;
  color: var(--color-text-4);
  text-transform: uppercase;
  letter-spacing: 0.5px;
  font-weight: 600;
}
.reset-btn {
  font-size: 11px;
  color: var(--color-accent-2);
  padding: 2px 6px;
  border-radius: var(--radius-sm);
}
.reset-btn:hover {
  background: var(--grad-primary-soft);
}
.prompt-edit {
  width: 100%;
  resize: vertical;
  min-height: 72px;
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

.shot-refs {
  background: var(--color-bg-2);
  border-radius: var(--radius-sm);
  padding: 8px 10px;
}
.refs-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 6px;
  gap: 8px;
}
.refs-label {
  font-size: 11px;
  color: var(--color-text-3);
  font-weight: 500;
  display: flex;
  align-items: center;
  gap: 6px;
}
.refs-actions {
  display: flex;
  gap: 4px;
}
.upload-mini {
  font-size: 11px;
  color: var(--color-accent-2);
  padding: 2px 8px;
  border-radius: var(--radius-sm);
}
.upload-mini:hover {
  background: var(--grad-primary-soft);
}
.refs-list {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}
.ref-item {
  position: relative;
  width: 40px;
  height: 40px;
  border-radius: 4px;
  overflow: hidden;
  border: 1px solid var(--color-border);
}
.ref-item.inherited {
  border-style: dashed;
  border-color: var(--color-text-4);
  opacity: 0.7;
}
.ref-item img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.ref-del {
  position: absolute;
  top: -2px;
  right: -2px;
  width: 14px;
  height: 14px;
  background: rgba(0, 0, 0, 0.7);
  color: white;
  border-radius: 50%;
  font-size: 10px;
  line-height: 1;
}
.ref-del:hover {
  background: var(--color-error);
}

.shot-cast-links {
  min-width: 0;
  padding: var(--space-2);
  border: 1px solid var(--color-border);
  border-radius: 6px;
  font-size: 13px;
}
.shot-subjects,
.shot-scene {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}
.shot-subjects + .shot-scene {
  margin-top: var(--space-2);
}
.shot-scene select {
  max-width: 100%;
  padding: 4px;
  color: var(--color-text-1);
  background: var(--color-bg-0);
  border: 1px solid var(--color-border);
  border-radius: 4px;
}

.shot-actions {
  display: flex;
  gap: var(--space-2);
  flex-wrap: wrap;
}
.shot-actions > * {
  flex: 1;
}
</style>
