<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useAssetsStore, useProjectStore, useToastStore } from '@/stores'
import type { Shot } from '@/types'

const props = defineProps<{ nodeId: string; shot: Shot; kind: 'image' | 'video' }>()
const emit = defineEmits<{ close: [] }>()
const { locale, t } = useI18n()
const assets = useAssetsStore()
const project = useProjectStore()
const toast = useToastStore()
const dialog = ref<HTMLDialogElement>()
const urls = ref<Record<string, string>>({})
const currentId = computed(() => props.kind === 'image' ? props.shot.imageAssetId : props.shot.videoAssetId)
const ids = computed(() => {
  const history = props.kind === 'image' ? props.shot.imageHistoryIds : props.shot.videoHistoryIds
  return [...new Set([currentId.value, ...(history ?? [])].filter((id): id is string => Boolean(id)))]
})
const loaded = computed(() => ids.value.every((id) => id in urls.value))
const dateFormat = computed(() => new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeStyle: 'short' }))
const candidates = computed(() => ids.value.map((id) => {
  const asset = assets.all.find((item) => item.id === id)
  const generation = asset?.generation
  const generatedAt = generation?.generatedAt
  const resolution = asset && asset.kind !== 'audio' && asset.width && asset.height ? `${asset.width} × ${asset.height}` : ''
  const fields = [
    ['prompt', generation?.prompt],
    ['model', generation?.model],
    ['connection', generation?.connection],
    ['resolution', resolution],
    ['seed', generation?.seed],
    ['generatedAt', generatedAt && Math.abs(generatedAt) <= 8.64e15 ? dateFormat.value.format(generatedAt) : '']
  ]
  return { id, fields, review: props.shot.candidateReviews?.[id] }
}))

watch(() => ids.value.join(','), (_, __, onCleanup) => {
  let stale = false
  onCleanup(() => { stale = true })
  for (const id of ids.value) {
    if (id in urls.value) continue
    void assets.getUrl(id).catch(() => undefined).then((url) => {
      if (!stale) urls.value[id] = url ?? ''
    })
  }
}, { immediate: true })

onMounted(() => dialog.value?.showModal())

function videos() {
  return Array.from(dialog.value?.querySelectorAll('video') ?? [])
}

async function playAll() {
  const players = videos()
  const playback = await Promise.allSettled(players.map((video) => {
    video.currentTime = 0
    return video.play()
  }))
  if (playback.some((result) => result.status === 'rejected') && dialog.value?.open) {
    toast.error(t('shotCandidates.playFailed'))
  }
}

function pauseAll() {
  for (const video of videos()) video.pause()
}

async function selectCandidate(id: string) {
  project.assignCanvasNodeAsset(props.nodeId, id)
  try {
    await project.save()
    toast.success(t('nodeInspector.restored'))
  } catch {
    toast.error(t('shotCandidates.saveFailed'))
  }
}

function review(id: string, patch: { rating?: number; note?: string }) {
  const shot = project.current?.shots.find((item) => item.id === props.shot.id)
  if (!shot) return
  project.updateShot(shot.id, {
    candidateReviews: {
      ...shot.candidateReviews,
      [id]: { ...shot.candidateReviews?.[id], ...patch }
    }
  })
}
</script>

<template>
  <dialog
    ref="dialog"
    class="candidate-dialog"
    aria-labelledby="candidate-dialog-title"
    @cancel.prevent="emit('close')"
  >
    <header class="compare-header">
      <h2 id="candidate-dialog-title">{{ $t('shotCandidates.title') }}</h2>
      <div class="compare-actions">
        <template v-if="kind === 'video'">
          <button type="button" :disabled="!loaded || !Object.values(urls).some(Boolean)" @click="playAll">{{ $t('shotCandidates.playAll') }}</button>
          <button type="button" :disabled="!loaded || !Object.values(urls).some(Boolean)" @click="pauseAll">{{ $t('shotCandidates.pauseAll') }}</button>
        </template>
        <button type="button" autofocus @click="emit('close')">{{ $t('shotCandidates.close') }}</button>
      </div>
    </header>
    <div class="candidate-grid">
      <article v-for="candidate in candidates" :key="candidate.id">
        <div class="candidate-media">
          <template v-if="urls[candidate.id]">
            <video v-if="kind === 'video'" :src="urls[candidate.id]" controls muted playsinline preload="metadata" />
            <img v-else :src="urls[candidate.id]" alt="" />
          </template>
          <span v-else>{{ $t(candidate.id in urls ? 'shotCandidates.missingMedia' : 'shotCandidates.loadingMedia') }}</span>
        </div>
        <div class="candidate-details">
          <button
            type="button"
            class="use-candidate"
            :disabled="candidate.id === currentId || !urls[candidate.id]"
            @click="selectCandidate(candidate.id)"
          >{{ $t(candidate.id === currentId ? 'shotCandidates.current' : 'shotCandidates.use') }}</button>
          <dl>
            <template v-for="[key, value] in candidate.fields" :key="key">
              <dt>{{ $t(`shotCandidates.${key}`) }}</dt>
              <dd :class="{ 'candidate-prompt': key === 'prompt' }" :tabindex="key === 'prompt' && value ? 0 : undefined">{{ value }}</dd>
            </template>
          </dl>
          <label class="review-field">
            {{ $t('shotCandidates.rating') }}
            <select
              :value="candidate.review?.rating ?? ''"
              @change="review(candidate.id, { rating: Number(($event.target as HTMLSelectElement).value) || undefined })"
            >
              <option value=""></option>
              <option v-for="rating in 5" :key="rating" :value="rating">{{ '★'.repeat(rating) }}</option>
            </select>
          </label>
          <label class="review-field">
            {{ $t('shotCandidates.note') }}
            <textarea
              rows="2"
              maxlength="240"
              :value="candidate.review?.note"
              @input="review(candidate.id, { note: ($event.target as HTMLTextAreaElement).value })"
            />
          </label>
        </div>
      </article>
    </div>
  </dialog>
</template>

<style scoped>
.candidate-dialog {
  box-sizing: border-box;
  width: min(1120px, calc(100vw - 32px));
  max-height: calc(100vh - 32px);
  padding: 0;
  background: var(--color-bg-2, #191b24);
  color: var(--color-text-1, #f2f3f7);
  border: 1px solid var(--color-border, #414658);
  border-radius: 14px;
}
.candidate-dialog::backdrop { background: #080a11bb; }
.compare-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  position: sticky;
  top: 0;
  z-index: 1;
  padding: 14px 20px;
  background: var(--color-bg-2, #191b24);
  border-bottom: 1px solid var(--color-border, #414658);
}
.compare-header h2 { margin: 0; font-size: 17px; }
.compare-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.candidate-dialog button, .review-field select, .review-field textarea {
  padding: 6px 9px;
  border: 1px solid var(--color-border, #414658);
  border-radius: 6px;
  background: var(--color-bg-3, #141620);
  color: inherit;
  font: inherit;
}
.candidate-dialog button { cursor: pointer; }
.candidate-dialog button:disabled { cursor: default; opacity: .6; }
.candidate-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr));
  gap: 14px;
  padding: 16px 20px 20px;
}
.candidate-grid article {
  min-width: 0;
  border: 1px solid var(--color-border, #414658);
  border-radius: 10px;
  overflow: hidden;
}
.candidate-media {
  display: grid;
  place-items: center;
  width: 100%;
  aspect-ratio: 16 / 10;
  max-height: 300px;
  background: #0e1017;
  color: #c2c7d6;
}
.candidate-media img, .candidate-media video {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  min-height: 0;
}
.candidate-details { display: grid; gap: 10px; padding: 12px; font-size: 12px; }
.use-candidate { justify-self: start; }
.candidate-details dl {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 6px 10px;
  margin: 0;
}
.candidate-details dt { color: var(--color-text-3, #a9aec0); }
.candidate-details dd { margin: 0; overflow-wrap: anywhere; }
.candidate-prompt { height: 5.25em; overflow: auto; white-space: pre-wrap; }
.review-field { display: grid; gap: 4px; }
.review-field select { justify-self: start; min-width: 100px; }
.review-field textarea { resize: vertical; }
</style>
