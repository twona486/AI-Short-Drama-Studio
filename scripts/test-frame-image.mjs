import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'

const { outputFiles: [output] } = await build({
  entryPoints: ['src/utils/frameImage.ts'],
  bundle: true,
  format: 'esm',
  write: false
})
const { isPanelFrameImage } = await import('data:text/javascript;base64,' + Buffer.from(output.text).toString('base64'))

test('저장된 키프레임과 개요판을 시작 프레임에서 거부합니다', () => {
  const project = { shots: [{ boardAssetId: 'board', boardHistoryIds: ['old-board'] }] }
  const asset = { kind: 'image', source: 'ai-generated' }
  assert.equal(isPanelFrameImage('board', project), true)
  assert.equal(isPanelFrameImage('old-board', project), true)
  assert.equal(isPanelFrameImage('grid', project, { ...asset, prompt: 'Create exactly four keyframe panels in a 2×2 grid.' }), true)
  assert.equal(isPanelFrameImage('grid', project, { ...asset, generation: { prompt: 'Generate a color keyframe in a 2×2 grid.' } }), true)
})

test('분할 참조를 복제하지 말라는 단일 프레임 프롬프트는 허용합니다', () => {
  const prompt = 'Image 1: Scene reference. Do not reproduce the reference grid. Output a single complete still. Avoid panels.'
  assert.equal(isPanelFrameImage('frame', null, { kind: 'image', source: 'ai-generated', prompt }), false)
  assert.equal(isPanelFrameImage('upload', null, { kind: 'image', source: 'uploaded' }), false)
})
