import { isOfficialOpenAi } from './networkAddress'
export { isOfficialOpenAi } from './networkAddress'
export const OPENAI_BASE_URL = 'https://api.openai.com/v1'
export const OPENAI_DEFAULT_CHAT_MODEL = 'gpt-5.4-mini'
export const OPENAI_CHAT_MODELS = [OPENAI_DEFAULT_CHAT_MODEL, 'gpt-5.4', 'gpt-6-luna', 'gpt-6.1-terra']

/** Budgets cover visible output; disable optional reasoning on these extraction models. */
export function openAiChatPolicy(model: string) {
  if (/^gpt-6\.2-astra(?:-\d{4}-\d{2}-\d{2})?$/i.test(model)) {
    return { reasoningEffort: undefined, minOutputTokens: 0, timeoutMs: 300_000, batchConcurrency: 1 }
  }
  if (/^gpt-6(?:\.1)?-(?:luna|terra)(?:-\d{4}-\d{2}-\d{2})?$/i.test(model)) {
    return { reasoningEffort: 'none', minOutputTokens: 16_384, timeoutMs: 240_000, batchConcurrency: 1 }
  }
  return { reasoningEffort: undefined, minOutputTokens: 0, timeoutMs: 120_000, batchConcurrency: 3 }
}



/** Apply the official API's model-specific fields without changing gateway requests. */
export function adaptOpenAiChatBody(baseUrl: string, body: Record<string, unknown>) {
  if (!isOfficialOpenAi(baseUrl)) return body
  const model = String(body.model ?? '')
  const modern = /^(gpt-[56](?:[.-]|$)|o[1-9](?:-|$))/i.test(model)
  const payload = { ...body }
  if (payload.max_tokens !== undefined) {
    payload.max_completion_tokens = payload.max_tokens
  }
  delete payload.max_tokens
  const policy = openAiChatPolicy(model)
  if (policy.reasoningEffort) {
    payload.reasoning_effort = policy.reasoningEffort
    delete payload.temperature
  } else if (/^gpt-5\.(?:2(?:-|$)|4(?:-mini|-nano)?(?:-\d{4}-\d{2}-\d{2})?$)/i.test(model)) {
    payload.reasoning_effort = 'none'
  } else if (modern) {
    delete payload.temperature
  }
  return payload
}
