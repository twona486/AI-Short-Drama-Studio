<script setup lang="ts">
import { computed, ref } from 'vue'
import type { Project } from '@/types'
import { formatGenerationUsd, isLocalGeneration, summarizeGenerationCosts } from '@/services/ai/generationPricing'

const props = defineProps<{ project: Project }>()
const dialog = ref<HTMLDialogElement>()
const entries = computed(() => [...(props.project.generationCosts ?? [])].reverse())
const total = computed(() => summarizeGenerationCosts(entries.value))
</script>

<template>
  <button type="button" class="cost-button" @click="dialog?.showModal()">
    {{ $t('generationCost.title') }} · {{ total.unknown && total.count === total.unknown + total.local
      ? $t('generationCost.unavailable') : formatGenerationUsd(total.usd) }}
  </button>
  <Teleport to="body">
    <dialog ref="dialog" class="cost-dialog" aria-labelledby="generation-cost-heading">
      <header>
        <h2 id="generation-cost-heading">{{ $t('generationCost.title') }}</h2>
        <form method="dialog"><button type="submit" class="cost-button">{{ $t('common.close') }}</button></form>
      </header>
      <p><strong>{{ total.unknown && total.count === total.unknown + total.local ? $t('generationCost.unavailable')
        : $t('generationCost.total', { amount: formatGenerationUsd(total.usd) }) }}</strong></p>
      <p v-if="total.unknown">{{ $t('generationCost.unknown', { count: total.unknown }) }}</p>
      <p>{{ $t('generationCost.scope') }}</p>
      <p v-if="!entries.length">{{ $t('generationCost.empty') }}</p>
      <table v-else>
        <thead>
          <tr>
            <th scope="col">{{ $t('generationCost.date') }}</th>
            <th scope="col">{{ $t('generationCost.shotColumn') }}</th>
            <th scope="col">{{ $t('generationCost.service') }}</th>
            <th scope="col">{{ $t('generationCost.amount') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="entry in entries" :key="entry.id">
            <td>{{ new Date(entry.timestamp).toLocaleString($i18n.locale) }}</td>
            <td>{{ entry.shotNumber ? $t('generationCost.shot', { number: entry.shotNumber }) : $t('generationCost.shared') }}</td>
            <td>{{ [entry.service, entry.model].filter(Boolean).join(' · ') }}</td>
            <td>{{ isLocalGeneration(entry) ? $t('generationCost.local') : entry.usd === null ? $t('generationCost.unavailable') : formatGenerationUsd(entry.usd, 4) }}
              <small v-if="entry.inputUsd !== undefined"><br>{{ $t('generationCost.inputAmount', { amount: entry.inputUsd === null ? $t('generationCost.unavailable') : formatGenerationUsd(entry.inputUsd, 4) }) }}</small>
              <small v-if="entry.service === 'ElevenLabs'"><br>{{ $t(entry.creditsSource === 'balance' ? 'generationCost.balanceCredits' : 'generationCost.reportedCredits', { credits: entry.credits ?? $t('generationCost.unverified') }) }}
                <br>{{ $t('generationCost.creditBalance', { before: entry.creditsBefore ?? $t('generationCost.unverified'), after: entry.creditsAfter ?? $t('generationCost.unverified') }) }}</small>
            </td>
          </tr>
        </tbody>
      </table>
    </dialog>
  </Teleport>
</template>

<style scoped>
.cost-button {
  padding: 6px 9px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  color: var(--color-text-1);
  white-space: nowrap;
}
.cost-dialog {
  position: fixed;
  inset: 0;
  margin: auto;
  width: min(760px, calc(100% - 32px));
  max-height: 80vh;
  overflow: auto;
  padding: 24px;
  border: 1px solid var(--color-border);
  border-radius: 12px;
  background: var(--color-bg-1);
  color: var(--color-text-1);
}
.cost-dialog::backdrop { background: rgb(0 0 0 / 60%); }
header { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
p { margin: 10px 0; }
table { width: 100%; border-collapse: collapse; margin-top: 16px; }
th, td { text-align: left; padding: 10px 8px; border-bottom: 1px solid var(--color-border); }
td:last-child, th:last-child { white-space: nowrap; }
</style>
