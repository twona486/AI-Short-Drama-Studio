import { confirmAction } from '@/utils/confirmAction'
import { t } from '@/i18n'
import { useProjectStore } from '@/stores/project'
import { useSettingsStore } from '@/stores/settings'
import type { AspectRatio } from '@/types'
import { isApimartEndpoint } from './apimart'
import { resolveImageAdapter } from './adapters'
import { estimateApimartImage, estimateElevenLabs, estimateLtx, estimateOpenAiImage, formatGenerationUsd, LTX_DESKTOP_COST_SERVICE, summarizeGenerationCosts, type GenerationEstimate } from './generationPricing'
import { isLtxDesktop, isLtxTask, ltxDesktopModel } from './ltxDesktopOptions'
import { LTX_DEFAULT_MODEL, LTX_MODELS, ltxDuration } from './ltxOptions'
import { isOfficialOpenAi } from './openAiChat'
import { isOpenAiImageModel, openAiImageSize } from './openAiImage'
import { getImageConfig, getTtsConfig, getVideoConfig } from './runtime'

export function estimateImage(input: { model?: string; aspectRatio?: AspectRatio; width: number; height: number; n?: number }) {
  const cfg = getImageConfig()
  const model = input.model?.trim() || cfg.model
  const adapter = resolveImageAdapter(cfg)
  if (adapter === 'openai-images' && isOfficialOpenAi(cfg.baseUrl) && isOpenAiImageModel(model)) {
    return estimateOpenAiImage(model, openAiImageSize(model, input.aspectRatio, input.width, input.height), input.n ?? 1)
  }
  if (adapter === 'http-custom' && isApimartEndpoint(cfg.baseUrl, cfg.provider)) {
    return estimateApimartImage(model, Math.max(1, Math.round(input.n || 1)))
  }
  return { service: cfg.provider || 'Image API', model, usd: null }
}

export function estimateVideo(input: {
  videoProfileId?: string
  videoModel?: string
  videoResolution?: string
  duration: number
  resumeTaskId?: string
}) {
  try {
    const cfg = getVideoConfig(input.videoProfileId)
    const resumeLtx = isLtxTask(input.resumeTaskId)
    const useLtx = resumeLtx || !['h3-v5', 'wan-prime'].includes(input.videoModel ?? '')
    if (cfg.provider === 'ltx' && useLtx && (!resumeLtx || input.resumeTaskId?.startsWith('ltx:'))) {
      const model = LTX_MODELS.includes(cfg.workflowId) ? cfg.workflowId : LTX_DEFAULT_MODEL
      const resolution = input.videoResolution === '1080p' ? '1080p' : '720p'
      const estimate = estimateLtx(model, resolution, ltxDuration(input.duration, model, input.videoResolution))
      // A resumed job may have been submitted with different settings.
      return input.resumeTaskId
        ? useProjectStore().current?.pendingGenerationCosts?.[input.resumeTaskId] ?? { ...estimate, usd: null }
        : estimate
    }
    if (isLtxDesktop(cfg) && useLtx && (!resumeLtx || input.resumeTaskId?.startsWith('ltx-desktop:'))) {
      return { service: LTX_DESKTOP_COST_SERVICE, model: ltxDesktopModel(cfg.workflowId), usd: 0 }
    }
    return {
      service: cfg.provider || 'Video API',
      model: input.videoModel === 'wan-prime' || input.videoModel === 'h3-v5' ? input.videoModel : cfg.workflowId,
      usd: null
    }
  } catch {
    return { service: 'Video API', model: input.videoModel || '', usd: null }
  }
}

export function estimateSpeech(input: { text: string; model?: string }, cfg = getTtsConfig()) {
  const model = input.model?.trim() || cfg.model
  if (cfg.elevenLabs) return estimateElevenLabs(model, input.text)
  // Realtime TTS output is token-billed. Audio token counts are unknown before synthesis.
  // https://developers.openai.com/api/docs/pricing (verified 2026-12-02)
  return { service: cfg.openAi ? 'OpenAI' : 'TTS API', model, usd: null }
}

export function captureGenerationCost(estimate: GenerationEstimate, shotId?: string) {
  const store = useProjectStore()
  const project = store.current
  if (!project) return () => {}
  const shot = project.shots.find((item) => item.id === shotId)
  return (completed = estimate, requestId?: string) => {
    const id = requestId ?? crypto.randomUUID()
    const saved = requestId ? project.pendingGenerationCosts?.[requestId] : undefined
    const entry = {
      ...(saved ?? completed), id, shotId, shotNumber: shot ? shot.index + 1 : undefined,
      timestamp: new Date().toISOString()
    }
    return store.recordGenerationCost(project, entry).catch(console.error)
  }
}

export function generationEstimateLabel(costs: readonly GenerationEstimate[]) {
  const { usd, unknown, local, count } = summarizeGenerationCosts(costs)
  if (!count) return ''
  const labels: string[] = []
  if (local) labels.push(t('generationCost.local'))
  if (count > local) {
    const estimate = t('generationCost.estimate', { amount: formatGenerationUsd(usd) })
    labels.push(unknown === count - local
      ? t('generationCost.unavailable')
      : unknown ? t('generationCost.partial', { estimate, count: unknown }) : estimate)
  }
  return labels.join(' · ')
}

export function confirmGenerationBatch(message: string, costs: readonly GenerationEstimate[]) {
  const { usd, count, unknown, local } = summarizeGenerationCosts(costs)
  const threshold = useSettingsStore().config.batchCostThresholdUsd
  const overThreshold = count > unknown + local && usd + Number.EPSILON >= threshold
  if (!unknown && !overThreshold) return Promise.resolve(true)
  const estimate = generationEstimateLabel(costs)
  const costMessage = overThreshold
    ? t('generationCost.overThreshold', { estimate, limit: formatGenerationUsd(threshold) })
    : estimate
  return confirmAction([message, costMessage, t('batch.providerUsage')].join('\n'))
}
