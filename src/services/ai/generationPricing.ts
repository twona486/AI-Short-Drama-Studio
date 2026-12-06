export interface GenerationEstimate {
  service: string
  model: string
  usd: number | null
  /** Provider-reported usage, separate from a currency estimate. Missing never means zero. */
  credits?: number
  creditsSource?: 'balance'
  creditsBefore?: number
  creditsAfter?: number
  usageBasis?: 'tokens' | 'output-estimate'
  inputUsd?: number | null
}

type OpenAiUsage = {
  prompt_tokens?: number; completion_tokens?: number; input_tokens?: number; output_tokens?: number
  prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number }
  input_tokens_details?: { text_tokens?: number; image_tokens?: number; cached_tokens?: number }
}

// Standard USD per million tokens (input, output, cached input).
// Verified 2026-12-06: https://developers.openai.com/api/docs/pricing
const TEXT_RATES: Record<string, [number, number, number]> = {
  'gpt-5.4-mini': [0.75, 4.5, 0.075],
  'gpt-5.4': [2.5, 15, 0.25],
  'gpt-6-luna': [0.1, 0.5, 0.01],
  'gpt-6.1-terra': [1, 5, 0.05],
  'gpt-6-astra': [10, 50, 1],
  'gpt-6.1-sol': [2, 10, 0.1],
  'gpt-6.2-sol': [2, 10, 0.1],
  'gpt-6.2-astra': [8, 40, 0.4]
}

export function priceOpenAiText(model: string, usage?: OpenAiUsage): GenerationEstimate {
  const baseModel = model.replace(/-\d{4}-\d{2}-\d{2}$/, '')
  const rate = TEXT_RATES[baseModel]
  const input = usage?.prompt_tokens
  const output = usage?.completion_tokens
  const cached = usage?.prompt_tokens_details?.cached_tokens ?? 0
  const written = usage?.prompt_tokens_details?.cache_write_tokens ?? 0
  const known = rate && [input, output, cached, written].every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0) && cached + written <= input!
  if (!known) return { service: 'OpenAI · 글', model, usageBasis: 'tokens', usd: null }
  const longContext = input! > 272_000 && baseModel !== 'gpt-5.4-mini'
  const inputCost = (input! - cached - written) * rate[0] + cached * rate[2] + written * rate[0] * 1.25
  const usd = (inputCost * (longContext ? 2 : 1) + output! * rate[1] * (longContext ? 1.5 : 1)) / 1_000_000
  return { service: 'OpenAI · 글', model, usageBasis: 'tokens', usd }
}

export function priceOpenAiImageUsage(model: string, usage?: OpenAiUsage): GenerationEstimate {
  const supported = /^gpt-image-(2|2\.[56]-(sunburst|flare))$/.test(model)
  const detail = usage?.input_tokens_details
  const text = detail?.text_tokens
  const image = detail?.image_tokens
  const output = usage?.output_tokens
  // Missing breakdown cannot safely be interpreted as text-only input.
  const known = supported && [text, image, output].every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0) && !detail?.cached_tokens
  const inputUsd = known ? (text! * 5 + image! * 8) / 1_000_000 : null
  return { service: 'OpenAI', model, usageBasis: 'tokens', inputUsd,
    usd: known ? inputUsd! + output! * 30 / 1_000_000 : null }
}

export interface GenerationCost extends GenerationEstimate {
  id: string
  timestamp: string
  shotId?: string
  shotNumber?: number
}

// USD per second, image-to-video. Verified 2026-12-02.
// https://docs.ltx.io/pricing#image-to-video
const LTX_RATES: Record<string, Record<string, number>> = {
  'ltx-2-3-fast': { '720p': 0.03, '1080p': 0.06 },
  'ltx-2-3-pro': { '720p': 0.04, '1080p': 0.08 },
  'ltx-2-5-fast': { '720p': 0.09, '1080p': 0.13 },
  'ltx-2-5-pro': { '720p': 0.12, '1080p': 0.17 }
}

export function estimateLtx(model: string, resolution: string, seconds: number): GenerationEstimate {
  const rate = LTX_RATES[model]?.[resolution]
  return { service: 'LTX', model, usd: rate === undefined ? null : rate * seconds }
}

// OpenAI image generation calculator, medium quality, output only. Verified 2026-12-02.
// https://developers.openai.com/api/docs/guides/image-generation#calculating-costs
// https://developers.openai.com/api/docs/pricing
export function estimateOpenAiImage(model: string, size: string, count: number): GenerationEstimate {
  let usd: number | null = null
  if (/^gpt-image-(2|2\.[56]-(sunburst|flare))$/.test(model)) {
    const [width, height] = size.split('x').map(Number)
    const longEdgeTokens = model === 'gpt-image-2' ? 48 : 24
    const shortEdge = longEdgeTokens * Math.min(width, height) / Math.max(width, height)
    const floor = Math.floor(shortEdge)
    const shortEdgeTokens = shortEdge - floor === 0.5 ? floor + floor % 2 : Math.round(shortEdge)
    const baseTokens = Math.ceil(longEdgeTokens * shortEdgeTokens * (2_000_000 + width * height) / 4_000_000)
    const tokens = model.startsWith('gpt-image-2.6-') ? Math.ceil(baseTokens * 3.3) : baseTokens
    usd = tokens * 30 / 1_000_000 * count
  }
  return { service: 'OpenAI', model, usd }
}

// Published API rates per thousand characters. Account credits and plan rates can vary.
// https://elevenlabs.io/pricing/api (verified 2026-12-02)
const ELEVEN_RATES: Record<string, number> = {
  eleven_v4: 0.08,
  eleven_v4_turbo: 0.04,
  eleven_v3: 0.08,
  eleven_multilingual_v2: 0.08,
  eleven_flash_v2: 0.04,
  eleven_flash_v2_5: 0.04,
  eleven_turbo_v2: 0.04,
  eleven_turbo_v2_5: 0.04
}

export function estimateElevenLabs(model: string, text: string): GenerationEstimate {
  const rate = ELEVEN_RATES[model]
  return { service: 'ElevenLabs', model, usd: rate === undefined ? null : rate * [...text].length / 1000 }
}

// APIMart Gold list price per image for models with a single published tier.
// https://apimart.ai/pricing (verified 2026-12-02)
const APIMART_IMAGE_RATES: Record<string, number> = {
  'seedream-4-0': 0.0195,
  'seedream-4-5': 0.026,
  'seedream-5-0-flash': 0.0144,
  'seedream-5-0-lite': 0.028,
  'seedream-5-0-pro': 0.018,
  'seedream-5-5': 0.016,
  'grok-imagine-1.5-ext': 0.015,
  'grok-imagine-1.5-edit-ext': 0.015,
  'nano-banana-ext': 0.008
}

export function estimateApimartImage(model: string, count: number): GenerationEstimate {
  const rate = APIMART_IMAGE_RATES[model]
  return { service: 'APIMart', model, usd: rate === undefined ? null : rate * count }
}

export const LTX_DESKTOP_COST_SERVICE = "LTX Desktop"

export function isLocalGeneration(cost: GenerationEstimate) {
  // Older projects stored Desktop requests with a null estimate.
  return cost.service === LTX_DESKTOP_COST_SERVICE
}

export function summarizeGenerationCosts(costs: readonly GenerationEstimate[]) {
  let usd = 0
  let unknown = 0
  let local = 0
  for (const cost of costs) {
    if (isLocalGeneration(cost)) local++
    else if (cost.usd === null) unknown++
    else usd += cost.usd
  }
  return { usd, unknown, local, count: costs.length }
}

export function formatGenerationUsd(usd: number, digits = usd >= 0.01 || usd === 0 ? 2 : 4) {
  return usd > 0 && usd < 0.0001 ? '< $0.0001' : `$${usd.toFixed(digits)}`
}
