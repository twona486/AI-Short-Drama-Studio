import assert from 'node:assert/strict'
import { test } from 'node:test'
import { transform } from 'esbuild'
import { readFile } from 'node:fs/promises'

const source = await readFile(new URL('../src/services/ai/generationPricing.ts', import.meta.url), 'utf8')
const { code } = await transform(source, { loader: 'ts', format: 'esm' })
const { estimateElevenLabs, estimateLtx, estimateOpenAiImage, summarizeGenerationCosts } =
  await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))

test('generation pricing uses model, output dimensions, duration and Unicode character count', () => {
  assert.equal(estimateOpenAiImage('gpt-image-2.6-sunburst', '1536x864', 2).usd, 0.05544)
  assert.equal(estimateOpenAiImage('gpt-image-2.6-flare', '864x1536', 1).usd, 0.02772)
  assert.equal(estimateLtx('ltx-2-5-pro', '1080p', 6).usd, 1.02)
  assert.ok(Math.abs(estimateElevenLabs('eleven_v3', '안녕😀').usd - 0.00024) < 1e-12)
})

test('unsupported pricing stays unknown and never counts as zero-priced usage', () => {
  const missing = [
    estimateLtx('unlisted', '1080p', 6),
    estimateLtx('ltx-2-3-fast', 'unsupported', 6),
    estimateElevenLabs('unlisted', '안녕'),
    estimateOpenAiImage('unlisted', '1536x864', 1)
  ]
  assert.ok(missing.every((entry) => entry.usd === null))
  assert.deepEqual(summarizeGenerationCosts([...missing, estimateLtx('ltx-2-3-fast', '1080p', 6)]), {
    usd: 0.36, unknown: 4, local: 0, count: 5
  })
})

test('Eleven v4 estimates use the published v4 and Turbo rates', () => {
  const text = '안'.repeat(1000)
  assert.equal(estimateElevenLabs('eleven_v4', text).usd, 0.08)
  assert.equal(estimateElevenLabs('eleven_v4_turbo', text).usd, 0.04)
})

test('new and historical LTX Desktop entries are local generation', () => {
  const desktop = { service: 'LTX Desktop', model: 'ltx-2-5-fast', usd: 0 }
  assert.deepEqual(summarizeGenerationCosts([desktop, { ...desktop, usd: null }, estimateLtx('unlisted', '720p', 5)]), {
    usd: 0, unknown: 1, local: 2, count: 3
  })
})
