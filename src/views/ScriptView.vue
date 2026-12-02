<script setup lang="ts">
import { confirmAction } from '@/utils/confirmAction'
import { t as translate } from '@/i18n'
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useProjectStore, useToastStore, useAssetsStore } from '@/stores'
import GlassCard from '@/components/common/GlassCard.vue'
import GradientButton from '@/components/common/GradientButton.vue'
import { openLightbox } from '@/composables/useLightbox'
import { desktop, isDesktop } from '@/services/desktop'
import { pickLocalFiles } from '@/utils/pickLocalFiles'
import {
  buildScriptMarkdown,
  inferMarkdownTitle,
  normalizeImportedMarkdown,
  scriptExportFilename
} from '@/utils/scriptMarkdown'
import type { Script, ScriptChapter, VisualStyle, AspectRatio } from '@/types'

const MAX_PRODUCT_IMAGES = 5

const router = useRouter()
const project = useProjectStore()
const toast = useToastStore()
const assets = useAssetsStore()

const topic = ref('')
const content = ref('')
const style = ref<VisualStyle>('cinematic')
const aspectRatio = ref<AspectRatio>('16:9')
const shotDuration = ref(5)
/** 완성 영상의 목표 길이(초). 0이면 제한을 두지 않는다. 대본과 샷 수에 적용한다. */
const targetDurationSec = ref(0)
const durationOptions = [30, 40, 60, 90, 120, 180]
const durationShots = (sec: number) => Math.max(1, Math.ceil(sec / 8))
const durationScenes = (sec: number) => Math.max(2, Math.min(6, Math.round(sec / 15)))
const keywords = ref('')
const productIds = ref<string[]>([])
const productUrls = ref<Record<string, string>>({})
const workflowMode = ref<Script['workflowMode']>()
const chapters = ref<ScriptChapter[]>([])
const activeChapterId = ref('')
const selectedChapterIds = ref<Set<string>>(new Set())
const dramaLoaded = ref(false)
let dramaSaveTimer: ReturnType<typeof setTimeout> | null = null

const isDrama = computed(() => project.current?.pipelineMode === 'drama')
const activeChapter = computed(() =>
  chapters.value.find((chapter) => chapter.id === activeChapterId.value) ?? chapters.value[0]
)
const dramaWordCount = computed(() =>
  chapters.value.reduce((sum, chapter) => sum + chapter.content.replace(/\s/g, '').length, 0)
)
const selectedReadyChapters = computed(() =>
  chapters.value.filter(
    (chapter) => selectedChapterIds.value.has(chapter.id) && chapter.content.trim()
  )
)

const presets = [
  {
    get name() { return translate('script.summerVlog') },
    get topic() { return translate('script.summerVlogTopic') },
    get content() { return translate('script.summerVlogContent') }
  },
  {
    get name() { return translate('script.productLaunch') },
    get topic() { return translate('script.productLaunchTopic') },
    get content() { return translate('script.productLaunchContent') }
  },
  {
    get name() { return translate('script.scienceExplainer') },
    get topic() { return translate('script.scienceExplainerTopic') },
    get content() { return translate('script.scienceExplainerContent') }
  }
]

const styleOptions: { value: VisualStyle; label: string; desc: string }[] = [
  { value: 'cinematic', get label() { return translate('script.cinematic') }, get desc() { return translate('script.styleCinematic') } },
  { value: 'anime', get label() { return translate('script.anime') }, get desc() { return translate('script.styleAnime') } },
  { value: 'photorealistic', get label() { return translate('script.photorealistic') }, get desc() { return translate('script.stylePhoto') } },
  { value: '3d-render', get label() { return translate('script.render3d') }, desc: 'C4D/Blender' },
  { value: 'oil-painting', get label() { return translate('script.oilPainting') }, get desc() { return translate('script.styleOil') } },
  { value: 'watercolor', get label() { return translate('script.watercolor') }, get desc() { return translate('script.styleWatercolor') } },
  { value: 'pixel-art', get label() { return translate('script.pixel') }, get desc() { return translate('script.stylePixel') } },
  { value: 'ink-wash', get label() { return translate('script.inkWash') }, get desc() { return translate('script.styleInkWash') } }
]

const aspectOptions: { value: AspectRatio; label: string }[] = [
  { value: '16:9', get label() { return translate('common.landscape') } },
  { value: '9:16', get label() { return translate('common.portrait') } },
  { value: '1:1', get label() { return translate('common.squareRatio') } },
  { value: '4:3', get label() { return translate('common.classicRatio') } },
  { value: '21:9', get label() { return translate('common.cinemaRatio') } }
]

onMounted(async () => {
  if (project.current?.script) {
    const s = project.current.script
    topic.value = s.topic
    content.value = s.content
    style.value = s.style
    aspectRatio.value = s.aspectRatio
    shotDuration.value = s.shotDuration
    targetDurationSec.value = Number(s.targetDurationSec) || 0
    keywords.value = Array.isArray(s.keywords) ? s.keywords.join(', ') : ''
    workflowMode.value = s.workflowMode
    productIds.value = [...(s.referenceAssetIds ?? [])].slice(0, MAX_PRODUCT_IMAGES)
    for (const id of productIds.value) {
      const url = await assets.getUrl(id)
      if (url) productUrls.value[id] = url
    }
  } else if (!topic.value && !content.value) {
    const p = presets[0]
    topic.value = p.topic
    content.value = p.content
  }

  if (isDrama.value && project.current) {
    const existing = [...(project.current.chapters ?? [])].sort((a, b) => a.order - b.order)
    if (existing.length) {
      chapters.value = existing
    } else {
      const now = Date.now()
      chapters.value = [{
        id: 'ch_' + now.toString(36),
        title: translate('script.firstChapter'),
        content: project.current.script?.content ?? '',
        order: 0,
        status: project.current.script?.content?.trim() ? 'ready' : 'draft',
        createdAt: now,
        updatedAt: now
      }]
    }
    activeChapterId.value = chapters.value[0].id
    const savedSelection = project.current.selectedChapterIds ?? []
    selectedChapterIds.value = new Set(
      savedSelection.length ? savedSelection : [chapters.value[0].id]
    )
    dramaLoaded.value = true
    await persistDrama(false)
  }
})

watch(
  chapters,
  () => {
    if (!dramaLoaded.value || !isDrama.value) return
    if (dramaSaveTimer) clearTimeout(dramaSaveTimer)
    dramaSaveTimer = setTimeout(() => persistDrama(false), 700)
  },
  { deep: true }
)

onBeforeUnmount(() => {
  if (dramaSaveTimer) clearTimeout(dramaSaveTimer)
  if (dramaLoaded.value && isDrama.value) persistDrama(false)
})

function updateActiveChapter(patch: Partial<Pick<ScriptChapter, 'title' | 'content'>>) {
  const index = chapters.value.findIndex((chapter) => chapter.id === activeChapterId.value)
  if (index < 0) return
  const current = chapters.value[index]
  const next = { ...current, ...patch, updatedAt: Date.now() }
  next.status = next.content.trim() ? 'ready' : 'draft'
  chapters.value[index] = next
}

function addChapter() {
  const now = Date.now()
  const chapter: ScriptChapter = {
    id: `ch_${now.toString(36)}_${chapters.value.length + 1}`,
    title: translate('script.chapterNumber', { p0: chapters.value.length + 1 }),
    content: '',
    order: chapters.value.length,
    status: 'draft',
    createdAt: now,
    updatedAt: now
  }
  chapters.value = [...chapters.value, chapter]
  activeChapterId.value = chapter.id
  selectedChapterIds.value = new Set([...selectedChapterIds.value, chapter.id])
  persistDrama(false)
}

async function removeChapter(id: string) {
  if (chapters.value.length <= 1) {
    toast.warn(translate('script.keepOne'))
    return
  }
  const target = chapters.value.find((chapter) => chapter.id === id)
  if (!target || !await confirmAction(translate('script.confirmDeleteChapter', { p0: target.title }))) return
  chapters.value = chapters.value.filter((chapter) => chapter.id !== id)
  const nextSelected = new Set(selectedChapterIds.value)
  nextSelected.delete(id)
  selectedChapterIds.value = nextSelected
  if (activeChapterId.value === id) activeChapterId.value = chapters.value[0].id
  persistDrama(false)
}

function moveChapter(id: string, offset: -1 | 1) {
  const index = chapters.value.findIndex((chapter) => chapter.id === id)
  const target = index + offset
  if (index < 0 || target < 0 || target >= chapters.value.length) return
  const next = [...chapters.value]
  ;[next[index], next[target]] = [next[target], next[index]]
  chapters.value = next.map((chapter, order) => ({ ...chapter, order }))
}

function toggleChapterSelection(id: string) {
  const next = new Set(selectedChapterIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  selectedChapterIds.value = next
  persistDrama(false)
}

function selectAllReady() {
  selectedChapterIds.value = new Set(
    chapters.value.filter((chapter) => chapter.content.trim()).map((chapter) => chapter.id)
  )
  persistDrama(false)
}

async function persistDrama(showToast = false) {
  if (!project.current || !isDrama.value) return
  project.setChapters(chapters.value)
  project.setSelectedChapterIds([...selectedChapterIds.value])
  await project.save()
  if (showToast) toast.success(translate('script.savedChapters', { p0: chapters.value.length }))
}

async function produceSelectedChapters() {
  if (!project.current) return
  if (!selectedReadyChapters.value.length) {
    toast.warn(translate('script.needChapter'))
    return
  }
  await persistDrama(false)
  const prev = project.current.script
  const selected = selectedReadyChapters.value
  const assembled = selected
    .map((chapter, index) =>
      `## ${translate('script.chapterHeading', { number: index + 1, title: chapter.title })}\n\n${chapter.content.trim()}`
    )
    .join('\n\n---\n\n')
  project.setScript({
    id: prev?.id ?? 's_' + Date.now().toString(36),
    topic: selected.length === 1
      ? selected[0].title
      : translate('script.selectedChapterTitle', { project: project.current.name, count: selected.length }),
    content: assembled,
    keywords: prev?.keywords ?? [],
    style: style.value,
    aspectRatio: aspectRatio.value,
    shotDuration: shotDuration.value,
    targetDurationSec: targetDurationSec.value || undefined,
    workflowMode: 'film-chapter',
    aesthetic: prev?.aesthetic,
    h3Aesthetic: prev?.h3Aesthetic,
    styleBrief: prev?.styleBrief,
    colorPalette: prev?.colorPalette,
    lightingNote: prev?.lightingNote,
    playReady: true,
    referenceAssetIds: prev?.referenceAssetIds ?? [],
    createdAt: prev?.createdAt ?? Date.now()
  })
  project.setProductionChapterIds(selected.map((chapter) => chapter.id))
  project.setPlayApproved(false)
  project.setAspectRatio(aspectRatio.value)
  await project.save()
  toast.success(translate('script.chaptersQueued', { p0: selected.length }))
  router.push('/storyboard')
}

const wordCount = computed(() => content.value.replace(/\s/g, '').length)
const estimatedShots = computed(() => {
  const sentences = content.value.split(/[。！？!?\n]+/).filter((s) => s.trim().length > 4)
  return Math.max(1, Math.min(12, sentences.length))
})
const estimatedDuration = computed(() => estimatedShots.value * shotDuration.value)

function applyPreset(p: typeof presets[0]) {
  topic.value = p.topic
  content.value = p.content
  toast.info(translate('script.exampleApplied', { p0: p.name }))
}

const savingStoryboard = ref(false)

async function generateAndNext() {
  if (savingStoryboard.value) return
  if (!content.value.trim() && productIds.value.length === 0) {
    toast.warn(translate('script.needScriptOrImageHint'))
    return
  }
  if (!project.current) {
    project.create(topic.value || translate('common.untitledProject'))
  }

  const prev = project.current?.script
  const script: Script = {
    id: prev?.id ?? 's_' + Date.now().toString(36),
    topic: topic.value,
    content: content.value,
    keywords: keywords.value.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
    style: style.value,
    aspectRatio: aspectRatio.value,
    shotDuration: shotDuration.value,
    targetDurationSec: targetDurationSec.value || undefined,
    workflowMode: workflowMode.value,
    aesthetic: prev?.aesthetic,
    h3Aesthetic: prev?.h3Aesthetic,
    styleBrief: prev?.styleBrief,
    colorPalette: prev?.colorPalette,
    lightingNote: prev?.lightingNote,
    playReady: workflowMode.value === 'film-chapter' ? true : prev?.playReady,
    referenceAssetIds: productIds.value,
    createdAt: prev?.createdAt ?? Date.now()
  }

  const projectId = project.current?.id
  savingStoryboard.value = true
  try {
    project.setScript(script)
    project.setAspectRatio(aspectRatio.value)
    await project.save()
    if (project.current?.id !== projectId || router.currentRoute.value.name !== 'script') return
    toast.success(translate('script.saved'))
    await router.push({ name: 'storyboard', state: { generateStoryboardFor: projectId } })
  } finally {
    savingStoryboard.value = false
  }
}

function applyImportedMarkdown(text: string, filename: string) {
  const normalized = normalizeImportedMarkdown(text)
  if (!normalized) {
    toast.warn(translate('common.emptyScript'))
    return
  }
  content.value = normalized
  topic.value = inferMarkdownTitle(normalized, filename)
  workflowMode.value = 'film-chapter'
  style.value = 'cinematic'
  aspectRatio.value = '16:9'
  toast.success(translate('script.imported'))
}

async function importMarkdown() {
  if (project.current?.pipelineMode === 'remake') {
    toast.warn(translate('script.noImportInRemake'))
    return
  }
  if (isDesktop()) {
    const paths = await desktop().pickFiles([
      { get name() { return translate('common.scripts') }, extensions: ['md', 'markdown', 'txt'] }
    ])
    const path = paths[0]
    if (!path) return
    applyImportedMarkdown(await desktop().readText(path), path.split(/[\\/]/).pop() || '')
    return
  }
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = '.md,.markdown,.txt,text/markdown,text/plain'
  input.onchange = async () => {
    const file = input.files?.[0]
    if (!file) return
    applyImportedMarkdown(await file.text(), file.name)
  }
  input.click()
}

async function exportMarkdown() {
  const markdown = buildScriptMarkdown(topic.value, content.value)
  const filename = scriptExportFilename(topic.value)
  if (isDesktop()) {
    const path = await desktop().saveTextFile({
      defaultName: filename,
      text: markdown,
      filters: [{ get name() { return translate('script.markdownScript') }, extensions: ['md'] }]
    })
    if (path) toast.success(translate('script.exportedTo', { p0: path }))
    return
  }
  const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
  toast.success(translate('script.exported'))
}

async function pickProductImages() {
  const room = MAX_PRODUCT_IMAGES - productIds.value.length
  if (room <= 0) {
    toast.warn(translate('script.maxProductImages', { p0: MAX_PRODUCT_IMAGES }))
    return
  }
  let files: File[]
  try {
    files = (await pickLocalFiles({ kind: 'image', multiple: true })).filter((f) =>
      f.type.startsWith('image/')
    )
  } catch (err: any) {
    toast.error(err?.message || translate('script.imageReadFailed'))
    return
  }
  if (!files.length) return
  let added = 0
  for (const file of files.slice(0, room)) {
    const asset = await assets.add(file, 'image', 'uploaded', {
      filename: file.name,
      projectId: project.current?.id
    })
    productIds.value = [...productIds.value, asset.id]
    const url = await assets.getUrl(asset.id)
    if (url) productUrls.value[asset.id] = url
    added++
  }
  await persistProductIds()
  toast.success(translate('script.addedImages', { p0: added }))
}

async function persistProductIds() {
  if (!project.current?.script) return
  project.setScript({
    ...project.current.script,
    referenceAssetIds: productIds.value
  })
  await project.save()
}

async function removeProductImage(id: string) {
  productIds.value = productIds.value.filter((x) => x !== id)
  await persistProductIds()
}
</script>

<template>
  <div class="page">
    <header v-if="isDrama" class="page-head drama-head">
      <div>
        <div class="drama-eyebrow">{{ $t('script.mode') }}</div>
        <h1>{{ $t('script.chapterWorkflowHint') }}</h1>
        <p>{{ $t('script.chapterSaveHint') }}</p>
      </div>
      <div class="head-actions">
        <GradientButton type="ghost" @click="router.push('/')">{{ $t('script.backToProjects') }}</GradientButton>
        <GradientButton type="ghost" @click="persistDrama(true)">{{ $t('script.saveOnly') }}</GradientButton>
        <GradientButton
          icon="🎬"
          :disabled="selectedReadyChapters.length === 0"
          @click="produceSelectedChapters"
        >
          {{ $t('script.applySelected') }} {{ selectedReadyChapters.length }} {{ $t('script.designChaptersSuffix') }}
        </GradientButton>
      </div>
    </header>

    <header v-else class="page-head">
      <div>
        <span class="kicker">{{ $t('script.step') }}</span>
        <h1>{{ $t('script.prepare') }}</h1>
        <p>{{ $t('script.intro') }}</p>
      </div>
      <div class="head-actions">
        <GradientButton type="ghost" @click="router.push('/')">{{ $t('script.back') }}</GradientButton>
        <GradientButton
          v-if="project.current?.pipelineMode !== 'remake'"
          type="ghost"
          @click="importMarkdown"
        >{{ $t('common.importMarkdown') }}</GradientButton>
        <GradientButton type="ghost" @click="exportMarkdown">{{ $t('script.export') }}</GradientButton>
        <GradientButton icon="✨" :loading="savingStoryboard" @click="generateAndNext">{{ $t('script.saveGenerate') }}</GradientButton>
      </div>
    </header>

    <div v-if="isDrama" class="drama-layout">
      <aside class="chapter-panel">
        <div class="chapter-panel-head">
          <div>
            <b>{{ $t('common.chapter') }}</b>
            <span>{{ chapters.length }} {{ $t('script.chapterSeparator') }} {{ dramaWordCount }} {{ $t('common.characters') }}</span>
          </div>
          <button type="button" class="chapter-add" @click="addChapter">{{ $t('script.newChapter') }}</button>
        </div>

        <div class="chapter-select-bar">
          <span>{{ $t('common.selectionCount') }} {{ selectedChapterIds.size }} {{ $t('common.chapterCount') }}</span>
          <button type="button" @click="selectAllReady">{{ $t('script.selectWritten') }}</button>
        </div>

        <div class="chapter-list">
          <article
            v-for="(chapter, index) in chapters"
            :key="chapter.id"
            class="chapter-item"
            :class="{ active: chapter.id === activeChapterId, selected: selectedChapterIds.has(chapter.id) }"
            @click="activeChapterId = chapter.id"
          >
            <label class="chapter-check" :title="$t('script.selectChapter')" @click.stop>
              <input
                type="checkbox"
                :checked="selectedChapterIds.has(chapter.id)"
                @change="toggleChapterSelection(chapter.id)"
              />
            </label>
            <div class="chapter-item-main">
              <b>{{ chapter.title || $t('script.chapterNumber', { p0: index + 1 }) }}</b>
              <span>{{ chapter.content.replace(/\s/g, '').length }} {{ $t('common.charactersSeparator') }} {{ chapter.status === 'ready' ? $t('script.written') : $t('script.draft') }}</span>
              <p>{{ chapter.content.trim().slice(0, 46) || $t('script.emptyChapter') }}</p>
            </div>
            <div class="chapter-actions" @click.stop>
              <button type="button" :title="$t('common.moveUp')" :disabled="index === 0" @click="moveChapter(chapter.id, -1)">↑</button>
              <button type="button" :title="$t('common.moveDown')" :disabled="index === chapters.length - 1" @click="moveChapter(chapter.id, 1)">↓</button>
              <button type="button" class="danger" :title="$t('script.deleteChapter')" @click="removeChapter(chapter.id)">×</button>
            </div>
          </article>
        </div>
      </aside>

      <main v-if="activeChapter" class="chapter-editor">
        <div class="chapter-editor-top">
          <div class="chapter-order">{{ $t('common.chapter') }} {{ activeChapter.order + 1 }}</div>
          <div class="save-state">{{ $t('script.autoSaved') }} {{ activeChapter.status === 'ready' ? $t('script.ready') : $t('script.draft') }}</div>
        </div>
        <input
          class="chapter-title-input"
          :value="activeChapter.title"
          maxlength="80"
          :placeholder="$t('script.chapterTitle')"
          @input="updateActiveChapter({ title: ($event.target as HTMLInputElement).value })"
        />
        <textarea
          class="chapter-content-input"
          :value="activeChapter.content"
          :placeholder="$t('script.chapterPlaceholder')"
          @input="updateActiveChapter({ content: ($event.target as HTMLTextAreaElement).value })"
        />
        <footer class="chapter-editor-foot">
          <span>{{ $t('script.thisChapter') }} {{ activeChapter.content.replace(/\s/g, '').length }} {{ $t('common.characters') }}</span>
          <label>
            <input
              type="checkbox"
              :checked="selectedChapterIds.has(activeChapter.id)"
              @change="toggleChapterSelection(activeChapter.id)"
            />
            {{ $t('script.includeChapter') }}
          </label>
        </footer>
      </main>

      <aside class="production-panel">
        <h3>{{ $t('script.productionScope') }}</h3>
        <p>{{ $t('script.chapterOrderHint') }}</p>
        <ol v-if="selectedReadyChapters.length">
          <li v-for="chapter in selectedReadyChapters" :key="chapter.id">
            <span>{{ chapter.title }}</span>
            <em>{{ chapter.content.replace(/\s/g, '').length }} {{ $t('common.characters') }}</em>
          </li>
        </ol>
        <div v-else class="production-empty">{{ $t('script.needWritten') }}</div>
        <div class="production-settings">
          <label>
            <span>{{ $t('common.visualStyle') }}</span>
            <select v-model="style">
              <option v-for="item in styleOptions" :key="item.value" :value="item.value">{{ item.label }}</option>
            </select>
          </label>
          <label>
            <span>{{ $t('script.videoRatio') }}</span>
            <select v-model="aspectRatio">
              <option v-for="item in aspectOptions" :key="item.value" :value="item.value">{{ item.label }}</option>
            </select>
          </label>
          <label>
            <span>{{ $t('script.shotDuration') }} {{ shotDuration }}s</span>
            <input v-model.number="shotDuration" type="range" min="5" max="10" step="1" />
          </label>
        </div>
        <GradientButton
          icon="🎬"
          :disabled="selectedReadyChapters.length === 0"
          @click="produceSelectedChapters"
        >
          {{ $t('script.openStoryboard') }}
        </GradientButton>
      </aside>
    </div>

    <div v-else class="layout">
      <div class="main">
        <GlassCard padding="lg">
          <label class="field">
            <span class="label">{{ $t('script.topic') }}</span>
            <input v-model="topic" class="input" :placeholder="$t('script.topicExample')" />
          </label>

          <div class="field">
            <div class="label">
              <span>{{ $t('script.optionalImageLimit') }} {{ MAX_PRODUCT_IMAGES }} {{ $t('common.imageCount') }}</span>
              <span class="counter">{{ productIds.length }}/{{ MAX_PRODUCT_IMAGES }} {{ $t('script.multimodal') }}</span>
            </div>
            <p class="hint" style="margin-bottom: 8px;">
              {{ $t('script.productImageHint') }}
            </p>
            <div class="product-row">
              <div v-for="id in productIds" :key="id" class="product-thumb">
                <img
                  v-if="productUrls[id]"
                  class="zoomable"
                  :src="productUrls[id]"
                  :alt="$t('script.productImage')"
                  :title="$t('common.clickFullImage')"
                  @click="openLightbox(productUrls[id])"
                />
                <button class="product-del" :title="$t('common.remove')" @click="removeProductImage(id)">×</button>
              </div>
              <button
                v-if="productIds.length < MAX_PRODUCT_IMAGES"
                class="product-add"
                @click="pickProductImages"
              >
                {{ $t('script.uploadProductImage') }}
              </button>
            </div>
          </div>

          <label class="field">
            <span class="label">
              {{ $t('script.content') }}
              <span v-if="!targetDurationSec" class="counter">
                {{ wordCount }} {{ $t('script.charactersEstimated') }} {{ estimatedShots }} {{ $t('script.shotCountDuration') }} {{ estimatedDuration }}s
              </span>
              <span class="counter-hint" style="margin-left: 8px; color: var(--color-text-4); font-size: 10px;">
                {{ $t('script.durationLimit') }}
              </span>
            </span>
            <textarea
              v-model="content"
              class="textarea"
              rows="12"
              :placeholder="$t('script.placeholder')"
            />
          </label>

          <label
            v-if="project.current?.pipelineMode !== 'remake'"
            class="workflow-option"
          >
            <input
              v-model="workflowMode"
              type="checkbox"
              true-value="film-chapter"
              :false-value="undefined"
            />
            <span>
              <b>{{ $t('script.originalFilm') }}</b>
              <small>{{ $t('script.productionSequence') }}</small>
            </span>
          </label>

          <label class="field">
            <span class="label">{{ $t('script.keywords') }}</span>
            <input v-model="keywords" class="input" :placeholder="$t('script.keywordsExample')" />
          </label>
        </GlassCard>

        <GlassCard padding="md" class="presets">
          <div class="presets-head">
            <span>{{ $t('script.applyExample') }}</span>
          </div>
          <div class="preset-grid">
            <button
              v-for="p in presets"
              :key="p.name"
              class="preset"
              @click="applyPreset(p)"
            >
              <div class="preset-name">{{ p.name }}</div>
              <div class="preset-topic">{{ p.topic }}</div>
            </button>
          </div>
        </GlassCard>
      </div>

      <aside class="side">
        <GlassCard padding="md">
          <h3>{{ $t('common.visualStyle') }}</h3>
          <div class="style-grid">
            <button
              v-for="s in styleOptions"
              :key="s.value"
              class="style"
              :class="{ active: style === s.value }"
              @click="style = s.value"
            >
              <div class="style-label">{{ s.label }}</div>
              <div class="style-desc">{{ s.desc }}</div>
            </button>
          </div>
        </GlassCard>

        <GlassCard padding="md">
          <h3>{{ $t('script.videoRatio') }}</h3>
          <div class="aspect-list">
            <button
              v-for="a in aspectOptions"
              :key="a.value"
              class="aspect"
              :class="{ active: aspectRatio === a.value }"
              @click="aspectRatio = a.value"
            >
              <div class="aspect-visual" :data-ar="a.value">
                <div class="aspect-box" />
              </div>
              <div class="aspect-label">{{ a.label }}</div>
            </button>
          </div>
        </GlassCard>

        <GlassCard padding="md">
          <h3>{{ $t('script.targetDuration') }}</h3>
          <select v-model.number="targetDurationSec" class="target-select">
            <option :value="0">{{ $t('script.unlimited') }}</option>
            <option v-for="s in durationOptions" :key="s" :value="s">{{ s }} {{ $t('common.seconds') }}</option>
          </select>
          <p class="hint">
            {{
              targetDurationSec
                ? $t('script.hardBudget', { p0: targetDurationSec, p1: durationScenes(targetDurationSec), p2: durationShots(targetDurationSec) })
                : $t('script.unlimitedHint')
            }}
          </p>
        </GlassCard>

        <GlassCard padding="md">
          <h3>{{ $t('script.shotDurationHint') }}</h3>
          <div class="slider-row">
            <input
              v-model.number="shotDuration"
              type="range"
              min="5"
              max="10"
              step="1"
              class="slider"
            />
            <div class="slider-value gradient-text">{{ shotDuration }}s</div>
          </div>
          <p class="hint">{{ $t('script.pacing') }}</p>
        </GlassCard>

        <GlassCard padding="md" class="summary">
          <h3>{{ $t('script.overview') }}</h3>
          <div class="kv">
            <span>{{ $t('script.wordCount') }}</span><b>{{ wordCount }}</b>
          </div>
          <div v-if="!targetDurationSec" class="kv">
            <span>{{ $t('script.estimatedShots') }}</span><b>{{ estimatedShots }}</b>
          </div>
          <div v-if="!targetDurationSec" class="kv">
            <span>{{ $t('script.estimatedDuration') }}</span><b>{{ estimatedDuration }}s</b>
          </div>
          <div v-if="targetDurationSec" class="kv">
            <span>{{ $t('script.durationBudget') }}</span>
            <b>
              {{ targetDurationSec }}s / {{ durationShots(targetDurationSec) }} {{ $t('script.shotCounter') }}
            </b>
          </div>
        </GlassCard>
      </aside>
    </div>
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
  margin-bottom: var(--space-6);
  gap: var(--space-4);
}
.page-head h1 {
  font-size: 22px;
  font-weight: 650;
  letter-spacing: -0.02em;
  margin: 0 0 6px;
}
.page-head p {
  font-size: 12.5px;
  color: var(--color-text-3);
  margin: 0;
  line-height: 1.6;
}
.head-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-shrink: 0;
}
.kicker {
  display: inline-block;
  margin-bottom: 7px;
  padding: 2px 9px;
  border: 1px solid rgba(126, 180, 255, 0.3);
  border-radius: 99px;
  background: rgba(126, 180, 255, 0.1);
  color: #a8c0ff;
  font-size: 10.5px;
  font-weight: 650;
  letter-spacing: 0.06em;
}
.drama-eyebrow {
  margin-bottom: 6px;
  color: var(--color-accent);
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.drama-layout {
  display: grid;
  grid-template-columns: 280px minmax(420px, 1fr) 280px;
  min-height: calc(100vh - 170px);
  overflow: hidden;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-bg-1);
}
.chapter-panel,
.production-panel {
  min-width: 0;
  background: color-mix(in srgb, var(--color-bg-2) 82%, transparent);
}
.chapter-panel {
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--color-border);
}
.chapter-panel-head,
.chapter-select-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 14px;
  border-bottom: 1px solid var(--color-border);
}
.chapter-panel-head > div {
  display: grid;
  gap: 2px;
}
.chapter-panel-head b {
  font-size: 15px;
}
.chapter-panel-head span,
.chapter-select-bar span {
  color: var(--color-text-3);
  font-size: 11px;
}
.chapter-add,
.chapter-select-bar button {
  color: var(--color-accent);
  font-size: 12px;
}
.chapter-list {
  flex: 1;
  overflow-y: auto;
  padding: 8px;
}
.chapter-item {
  display: grid;
  grid-template-columns: 20px minmax(0, 1fr) auto;
  gap: 8px;
  align-items: start;
  margin-bottom: 6px;
  padding: 11px 8px;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: all var(--duration-fast);
}
.chapter-item:hover {
  background: var(--color-fill);
}
.chapter-item.active {
  border-color: var(--color-accent);
  background: var(--grad-primary-soft);
}
.chapter-item.selected:not(.active) {
  border-color: color-mix(in srgb, var(--color-accent) 34%, transparent);
}
.chapter-check {
  padding-top: 2px;
}
.chapter-item-main {
  min-width: 0;
}
.chapter-item-main b,
.chapter-item-main span,
.chapter-item-main p {
  display: block;
}
.chapter-item-main b {
  overflow: hidden;
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chapter-item-main span {
  margin-top: 3px;
  color: var(--color-text-3);
  font-size: 10px;
}
.chapter-item-main p {
  display: -webkit-box;
  overflow: hidden;
  margin: 7px 0 0;
  color: var(--color-text-4);
  font-size: 11px;
  line-height: 1.45;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}
.chapter-actions {
  display: grid;
  gap: 2px;
  opacity: 0;
  transition: opacity var(--duration-fast);
}
.chapter-item:hover .chapter-actions,
.chapter-item.active .chapter-actions {
  opacity: 1;
}
.chapter-actions button {
  width: 22px;
  height: 20px;
  color: var(--color-text-3);
  font-size: 12px;
}
.chapter-actions button:disabled {
  opacity: 0.25;
}
.chapter-actions .danger:hover {
  color: var(--color-error);
}
.chapter-editor {
  display: flex;
  min-width: 0;
  flex-direction: column;
  padding: 24px 30px 18px;
}
.chapter-editor-top,
.chapter-editor-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  color: var(--color-text-3);
  font-size: 11px;
}
.chapter-order {
  color: var(--color-accent);
  font-weight: 700;
}
.chapter-title-input {
  width: 100%;
  margin: 18px 0 12px;
  border: 0;
  border-bottom: 1px solid var(--color-border);
  outline: none;
  background: transparent;
  color: var(--color-text-1);
  font-size: 28px;
  font-weight: 750;
  line-height: 1.4;
}
.chapter-title-input:focus {
  border-color: var(--color-accent);
}
.chapter-content-input {
  width: 100%;
  min-height: 480px;
  flex: 1;
  resize: none;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--color-text-1);
  font-family: inherit;
  font-size: 15px;
  line-height: 2;
}
.chapter-editor-foot {
  padding-top: 12px;
  border-top: 1px solid var(--color-border);
}
.chapter-editor-foot label {
  display: flex;
  align-items: center;
  gap: 7px;
  cursor: pointer;
}
.production-panel {
  padding: 18px;
  border-left: 1px solid var(--color-border);
}
.production-panel h3 {
  margin: 0 0 7px;
  font-size: 15px;
}
.production-panel > p {
  margin: 0 0 14px;
  color: var(--color-text-3);
  font-size: 11px;
  line-height: 1.6;
}
.production-panel ol {
  display: grid;
  max-height: 230px;
  gap: 6px;
  overflow-y: auto;
  margin: 0 0 16px;
  padding: 0;
  list-style: none;
  counter-reset: chapter;
}
.production-panel li {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 10px;
  border-radius: var(--radius-sm);
  background: var(--color-bg-1);
  font-size: 12px;
  counter-increment: chapter;
}
.production-panel li span::before {
  content: counter(chapter) '. ';
  color: var(--color-accent);
}
.production-panel li em {
  flex: none;
  color: var(--color-text-4);
  font-style: normal;
  font-size: 10px;
}
.production-empty {
  margin-bottom: 16px;
  padding: 20px 12px;
  border: 1px dashed var(--color-border-strong);
  border-radius: var(--radius-md);
  color: var(--color-text-4);
  font-size: 11px;
  line-height: 1.5;
  text-align: center;
}
.production-settings {
  display: grid;
  gap: 12px;
  margin: 18px 0;
  padding-top: 16px;
  border-top: 1px solid var(--color-border);
}
.production-settings label {
  display: grid;
  gap: 6px;
  color: var(--color-text-3);
  font-size: 11px;
}
.production-settings select {
  width: 100%;
  padding: 8px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  outline: none;
  background: var(--color-bg-1);
  color: var(--color-text-1);
}
.production-panel :deep(.gradient-btn) {
  width: 100%;
}
@media (max-width: 1100px) {
  .drama-layout {
    grid-template-columns: 240px minmax(380px, 1fr);
  }
  .production-panel {
    display: none;
  }
}
.workflow-option {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin-top: var(--space-3);
  padding: 12px 14px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: color-mix(in srgb, var(--color-primary) 6%, transparent);
  cursor: pointer;
}
.workflow-option input {
  margin-top: 3px;
}
.workflow-option span {
  display: grid;
  gap: 3px;
}
.workflow-option small {
  color: var(--color-text-3);
  line-height: 1.5;
}

.layout {
  display: grid;
  grid-template-columns: 1fr 320px;
  gap: var(--space-5);
}
.main {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  min-width: 0;
}
.side {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
.field {
  display: block;
  margin-bottom: var(--space-4);
}
.field:last-child {
  margin-bottom: 0;
}
.label {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 12px;
  color: var(--color-text-3);
  margin-bottom: 6px;
  font-weight: 500;
}
.counter {
  font-size: 11px;
  color: var(--color-text-4);
}
.input,
.textarea {
  width: 100%;
  background: var(--color-bg-2);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  padding: 10px 14px;
  font-size: 13px;
  color: var(--color-text-1);
  outline: none;
  transition: all var(--duration-fast);
  font-family: inherit;
  resize: vertical;
}
.textarea {
  line-height: 1.7;
  min-height: 200px;
}
.input:focus,
.textarea:focus {
  border-color: var(--color-accent);
  box-shadow: 0 0 0 3px rgba(124, 58, 237, 0.15);
}

.presets-head {
  font-size: 13px;
  color: var(--color-text-2);
  font-weight: 600;
  margin-bottom: var(--space-3);
}
.preset-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: var(--space-2);
}
.preset {
  text-align: left;
  background: var(--color-bg-2);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  padding: 10px 12px;
  transition: all var(--duration-fast);
}
.preset:hover {
  border-color: var(--color-accent);
  background: var(--grad-primary-soft);
}
.preset-name {
  font-size: 13px;
  font-weight: 600;
  margin-bottom: 2px;
}
.preset-topic {
  font-size: 11px;
  color: var(--color-text-3);
}

.side h3 {
  font-size: 13px;
  margin: 0 0 var(--space-3);
  font-weight: 600;
  color: var(--color-text-2);
}
.style-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: var(--space-2);
}
.style {
  text-align: left;
  background: var(--color-bg-2);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  padding: 8px 10px;
  transition: all var(--duration-fast);
}
.style:hover {
  border-color: var(--color-border-strong);
}
.style.active {
  background: var(--grad-primary-soft);
  border-color: var(--color-accent);
}
.style-label {
  font-size: 12px;
  font-weight: 600;
  margin-bottom: 2px;
}
.style-desc {
  font-size: 10px;
  color: var(--color-text-4);
}

.aspect-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.aspect {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: 6px 10px;
  background: var(--color-bg-2);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  transition: all var(--duration-fast);
}
.aspect:hover {
  border-color: var(--color-border-strong);
}
.aspect.active {
  background: var(--grad-primary-soft);
  border-color: var(--color-accent);
}
.aspect-visual {
  width: 36px;
  height: 24px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--color-fill);
  border-radius: 2px;
}
.aspect-box {
  background: currentColor;
  color: var(--color-text-3);
}
.aspect-visual[data-ar='16:9'] .aspect-box { width: 32px; height: 18px; }
.aspect-visual[data-ar='9:16'] .aspect-box { width: 14px; height: 24px; }
.aspect-visual[data-ar='1:1'] .aspect-box { width: 22px; height: 22px; }
.aspect-visual[data-ar='4:3'] .aspect-box { width: 28px; height: 21px; }
.aspect-visual[data-ar='21:9'] .aspect-box { width: 36px; height: 16px; }
.aspect-label {
  font-size: 12px;
}

.slider-row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}
.slider {
  flex: 1;
  -webkit-appearance: none;
  appearance: none;
  height: 4px;
  background: var(--color-bg-2);
  border-radius: var(--radius-full);
  outline: none;
}
.slider::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--grad-primary);
  cursor: pointer;
  border: 2px solid white;
  box-shadow: 0 0 8px rgba(124, 58, 237, 0.4);
}
.slider::-moz-range-thumb {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--grad-primary);
  cursor: pointer;
  border: 2px solid white;
}
.slider-value {
  font-size: 16px;
  font-weight: 700;
  min-width: 50px;
  text-align: right;
}
.hint {
  font-size: 11px;
  color: var(--color-text-4);
  margin: 6px 0 0;
}
.target-select {
  width: 100%;
  height: 32px;
  border-radius: 8px;
  border: 1px solid var(--color-border);
  background: var(--color-fill);
  color: var(--color-text-1);
  font-size: 12px;
  padding: 0 8px;
}
.product-row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.product-thumb {
  position: relative;
  width: 88px;
  height: 88px;
  border-radius: var(--radius-sm);
  overflow: hidden;
  border: 1px solid var(--color-border);
  background: var(--color-bg-2);
}
.product-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.product-del {
  position: absolute;
  top: 2px;
  right: 2px;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.65);
  color: #fff;
  font-size: 14px;
  line-height: 1;
}
.product-del:hover {
  background: var(--color-error);
}
.product-add {
  width: 88px;
  height: 88px;
  border: 1px dashed var(--color-border-strong);
  border-radius: var(--radius-sm);
  background: var(--color-bg-2);
  color: var(--color-text-3);
  font-size: 12px;
  line-height: 1.3;
  padding: 8px;
}
.product-add:hover {
  border-color: var(--color-accent);
  color: var(--color-text-1);
  background: var(--grad-primary-soft);
}

.summary .kv {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  margin-bottom: 6px;
  color: var(--color-text-3);
}
.summary .kv b {
  color: var(--color-text-1);
  font-weight: 600;
}
</style>
