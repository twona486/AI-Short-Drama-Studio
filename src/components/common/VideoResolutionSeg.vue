<script setup lang="ts">
import type { VideoResolution } from '@/types'

defineProps<{
  modelValue?: VideoResolution
  choices: VideoResolution[]
}>()

const emit = defineEmits<{ 'update:modelValue': [value: VideoResolution] }>()
</script>

<template>
  <div class="res-seg">
    <button v-for="item in choices" :key="item" type="button" :class="{ on: modelValue === item }"
      :aria-pressed="modelValue === item" @click="emit('update:modelValue', item)">
      {{ item === '720p' ? $t('videoQuality.draft') : item === '1080p' ? $t('videoQuality.final') : item }}
    </button>
  </div>
</template>

<style scoped>
.res-seg {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.res-seg button {
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  background: var(--color-bg-2);
  color: var(--color-text-3);
  font-size: 11px;
}
.res-seg button.on {
  border-color: var(--color-accent);
  color: var(--color-text-1);
}
</style>
