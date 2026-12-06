import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { createPinia, setActivePinia } from 'pinia'

const vite = await createServer({ configFile: false, envDir: false,
  resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
  server: { middlewareMode: true, ws: false } })
after(() => vite.close())
globalThis.window = { addEventListener() {} }
const { adaptOpenAiChatBody, openAiChatPolicy } = await vite.ssrLoadModule('/src/services/ai/openAiChat.ts')
const { withoutSpeech, ltxShotPrompt } = await vite.ssrLoadModule('/src/services/ai/ltxShotPrompt.ts')
const { screenplayActions, castContract, missingActionIds, applyActionRepairs } = await vite.ssrLoadModule('/src/services/ai/scriptContract.ts')
const { speechActivity, speechOnTimeline } = await vite.ssrLoadModule('/src/services/ffmpeg/speechActivity.ts')
const { priceOpenAiText, priceOpenAiImageUsage } = await vite.ssrLoadModule('/src/services/ai/generationPricing.ts')
const { preserveCinemaFrame } = await vite.ssrLoadModule('/src/utils/cinemaCrop.ts')
const { ltxMotionFramesLimitedByLipSync, usesLtxMotionFrames } = await vite.ssrLoadModule('/src/utils/videoStill.ts')
const { buildVideoFilter } = await vite.ssrLoadModule('/src/services/ffmpeg/export.ts')
const { splitShotByCoverage } = await vite.ssrLoadModule('/src/services/ai/storyboardDuration.ts')
const { useSettingsStore } = await vite.ssrLoadModule('/src/stores/settings.ts')
const { useProjectStore } = await vite.ssrLoadModule('/src/stores/project.ts')
const { callLLM } = await vite.ssrLoadModule('/src/services/ai/client.ts')
const { generateStoryboard } = await vite.ssrLoadModule('/src/services/ai/storyboard.ts')
const { videoDurationCapability } = await vite.ssrLoadModule('/src/services/ai/capabilities/video.ts')
const { castAliasCandidates, applyCastAliases } = await vite.ssrLoadModule('/src/services/ai/castIdentity.ts')
const { translateMediaPrompt } = await vite.ssrLoadModule('/src/services/ai/mediaPrompt.ts')

test('GPT-6 extraction budgets disable optional reasoning and retain gateway contracts', () => {
  for (const model of ['gpt-6-luna', 'gpt-6.1-terra']) {
    const body = { model, max_tokens: 7700, temperature: 0.35 }
    const actual = adaptOpenAiChatBody('https://api.openai.com/v1', body)
    assert.equal(actual.reasoning_effort, 'none')
    assert.equal(actual.max_completion_tokens, 7700)
    assert.equal(openAiChatPolicy(model).minOutputTokens, 16384)
    assert.equal(actual.temperature, undefined)
    assert.ok(openAiChatPolicy(model).timeoutMs > 90_000)
    assert.deepEqual(adaptOpenAiChatBody('https://gateway.invalid/v1', body), body)
  }
  assert.equal(adaptOpenAiChatBody('https://api.openai.com/v1', { model: 'gpt-5.4-mini', max_tokens: 7700 }).max_completion_tokens, 7700)
})

test('speech clauses leave their simultaneous and following physical actions intact', () => {
  for (const source of [
    'The boy holds out the cucumber while speaking softly.',
    'The boy speaks softly and holds out the cucumber.',
    'The boy holds out the cucumber, speaks softly, and lowers his hand.'
  ]) {
    const text = withoutSpeech(source, [])
    assert.match(text, /holds out the cucumber/)
    assert.doesNotMatch(text, /speaks|speaking/)
  }
  assert.match(withoutSpeech('The boy holds out the cucumber, speaks softly, and lowers his hand.', []), /lowers his hand/)
  assert.match(withoutSpeech('Nagi wipes tears and shakes her head while speaking. <d>hello</d>', ['hello']), /wipes tears and shakes her head/)
  assert.doesNotMatch(withoutSpeech('Nagi wipes tears. Her mouth moves naturally.', []), /mouth moves/)
  assert.match(ltxShotPrompt({ duration: 5, motionDirection: 'The boy speaks softly and takes the bracelet.', audioMode: 'tts' }), /takes the bracelet/)
})

test('action ledger includes silent ending and separates literal dialogue from movement', () => {
  const actions = screenplayActions('#1 Bridge\nNagi removes the mask.\nNagi: Wait.\nHaru runs across the bridge.\nThe two spirits disappear.\n(끝)', ['Nagi', 'Haru'])
  assert.deepEqual(actions.map(action => action.text), ['Nagi removes the mask.', 'Haru runs across the bridge.', 'The two spirits disappear.'])
  assert.deepEqual(missingActionIds([{ sourceActionIds: [actions[0].id] }], actions), actions.slice(1).map(action => action.id))
  assert.match(castContract([{ name: '하루', description: '16세 남학생' }]), /exact source names.*never transliterate/)
  assert.match(castContract([{ name: '하루', description: '16세 남학생' }]), /남학생/)
  const source = [{ voiceover: 'Haru: Wait.', duration: 5, motionDirection: 'Haru waits.' }]
  const repaired = applyActionRepairs(source, [{ id: 'A1' }], [{ index: 0, sourceActionIds: ['A1'],
    motionDirection: 'Haru returns and ties the bracelet.', videoPrompt: 'Beat 1 (0–5s): Haru returns and ties the bracelet.' }])
  assert.equal(repaired[0].voiceover, source[0].voiceover)
  assert.equal(repaired[0].duration, 5)
  assert.deepEqual(missingActionIds(repaired, [{ id: 'A1' }]), [])
  assert.deepEqual(applyActionRepairs(source, [{ id: 'A1' }], [{ index: 0, sourceActionIds: ['A99'], motionDirection: 'wrong', videoPrompt: 'wrong' }]), source)
})

test('cast spelling resolution uses source identities and leaves dialogue, props and ambiguous mappings intact', () => {
  const shots = [{ visualPrompt: 'Hari stands beside Nagi. Hari’s hand holds the bracelet. Hard lighting.',
    videoPrompt: 'The camera stays behind Hari. Nagi looks toward Hari.', voiceover: '하루: 안녕.' }]
  const candidates = castAliasCandidates(shots, ['하루', '나기'])
  assert.deepEqual(new Set(candidates.map(row => row.alias)), new Set(['Hari', 'Nagi']))
  const result = applyCastAliases(shots, ['하루', '나기'], ['Hari', 'Nagi'], [
    { alias: 'Hari', sourceName: '하루' }, { alias: 'Nagi', sourceName: '나기' },
    { alias: 'bracelet', sourceName: '나기' }, { alias: 'Unknown', sourceName: 'invented' }
  ])
  assert.match(result[0].visualPrompt, /하루 stands beside 나기.*bracelet.*Hard lighting/)
  assert.equal(result[0].voiceover, shots[0].voiceover)
  assert.deepEqual(applyCastAliases(shots, ['하루', '나기'], ['Hari'], [
    { alias: 'Hari', sourceName: '하루' }, { alias: 'Hari', sourceName: '나기' }
  ]), shots)
})

test('dialogue activity preserves internal pauses and maps trim/speed onto the timeline', () => {
  const samples = new Float32Array(6000)
  samples.fill(0.2, 1000, 1800)
  samples.fill(0.2, 3500, 4100)
  const ranges = speechActivity(samples, 1000)
  assert.deepEqual(ranges, [{ start: 1, end: 1.8 }, { start: 3.5, end: 4.1 }])
  assert.deepEqual(speechOnTimeline(ranges, 10, 0.5, 2, 2), [{ start: 10.25, end: 10.65 }, { start: 11.5, end: 11.8 }])
  assert.deepEqual(speechActivity(new Float32Array(1000), 1000), [])
})

test('short mixed-speaker exchanges split and rebind focus to the actual speaker', () => {
  const shots = splitShotByCoverage({ title: '대화', duration: 5, voiceover: '하루: 응.\n나기: 그래.',
    visualPrompt: 'The two students face each other.', videoPrompt: 'Beat 1 (0–5s): The students exchange a short reply.',
    openingRoles: { focusId: 'nagi', foregroundId: 'haru' } },
    { max: 10, durations: [3, 5, 10] }, 'ko', [{ id: 'haru', name: '하루' }, { id: 'nagi', name: '나기' }])
  assert.equal(shots.length, 2)
  assert.deepEqual(shots.map(shot => shot.voiceover), ['하루: 응.', '나기: 그래.'])
  assert.deepEqual(shots.map(shot => shot.openingRoles.focusId), ['haru', 'nagi'])
  assert.equal(shots[0].openingRoles.foregroundId, 'nagi')
})

test('a received storyboard draft resumes validation without rebilling the primary extraction', async context => {
  setActivePinia(createPinia())
  useSettingsStore().addLlm({ name: 'Fixture', model: 'gpt-5.4-mini', baseUrl: 'https://fixture.invalid/v1', apiKey: 'fixture' })
  const primary = []
  context.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(init.body)
    if (body.messages[0].content.includes('cutting editor for this excerpt')) primary.push(body)
    return Response.json({ choices: [{ message: { content: '{"shots":[]}' } }] })
  })
  const drafts = []
  const raw = { title: '대답해요', duration: 5, shotSize: 'medium', visualPrompt: '하루 and 나기 face each other on the bridge.',
    videoPrompt: 'Beat 1 (0–2s): Medium framing on 하루 as 하루 nods. Beat 2 (2–5s): The same framing holds as 나기 answers.',
    lines: ['D1', 'D2'], voiceover: '', subjectNames: ['하루', '나기'], sceneName: '다리' }
  const { result } = await generateStoryboard({ topic: '대화', content: '#1 다리\n하루: 응.\n나기: 그래.', mode: 'extract',
    extractStartAt: 'shots', extractStopAfter: 'shots', style: 'cinematic', aspectRatio: '21:9', shotDuration: 5,
    cutProfile: videoDurationCapability({ profile: { provider: 'ltx-desktop' }, resolution: '720p' }).cutProfile,
    existingSubjects: [{ id: 'haru', name: '하루', kind: 'person' }, { id: 'nagi', name: '나기', kind: 'person' }],
    existingScenes: [{ id: 'bridge', name: '다리', description: 'An empty wooden bridge at night.' }],
    resumeBatchDrafts: [[raw]], onBatchDraft: (index, rows) => drafts.push({ index, count: rows.length }) })
  assert.equal(primary.length, 0)
  assert.deepEqual(drafts, [{ index: 0, count: 1 }])
  assert.equal(result.shots.map(shot => shot.voiceover).join('\n'), '하루: 응.\n나기: 그래.')
})

test('full-body and risky framing use an uncropped foreground over a filled background', () => {
  assert.equal(preserveCinemaFrame({ shotSize: 'wide' }), true)
  assert.equal(preserveCinemaFrame({ shotSize: 'full-body' }), true)
  assert.equal(preserveCinemaFrame({ shotSize: 'close-up' }, true), true)
  const filter = buildVideoFilter(1920, 822, 30, 1, true, 0.5, true)
  assert.match(filter, /\[fg\]scale=1920:822:force_original_aspect_ratio=decrease/)
  assert.match(filter, /overlay=\(W-w\)\/2:\(H-h\)\/2/)
})

test('Desktop end-frame limitation is explicit for lip-sync instead of sending an unsupported input', () => {
  const shot = { audioMode: 'ltx-lip-sync', ltxMotionFrames: true, lastFrameAssetId: 'end' }
  assert.equal(usesLtxMotionFrames(shot), false)
  assert.equal(ltxMotionFramesLimitedByLipSync(shot), true)
  assert.equal(ltxMotionFramesLimitedByLipSync({ ...shot, audioMode: 'tts' }), false)
})

test('token pricing includes reasoning output, image input and unknown usage without inventing zero', () => {
  const text = priceOpenAiText('gpt-6-luna', { prompt_tokens: 1000, completion_tokens: 7700, prompt_tokens_details: { cached_tokens: 100, cache_write_tokens: 200 } })
  assert.ok(Math.abs(text.usd - 0.003946) < 1e-10)
  const image = priceOpenAiImageUsage('gpt-image-2.6-sunburst', { input_tokens: 1100, output_tokens: 900, input_tokens_details: { text_tokens: 100, image_tokens: 1000 } })
  assert.equal(image.inputUsd, 0.0085)
  assert.ok(Math.abs(image.usd - 0.0355) < 1e-10)
  assert.equal(priceOpenAiText('gpt-6-luna').usd, null)
  assert.equal(priceOpenAiImageUsage('gpt-image-2.6-sunburst', { output_tokens: 900 }).usd, null)
})

test('text calls record received usage and ambiguous transport failures but exclude local preflight refusals', async context => {
  setActivePinia(createPinia())
  useSettingsStore().addLlm({ name: 'Fixture', model: 'gpt-6-luna', baseUrl: 'https://api.openai.com/v1', apiKey: 'fixture' })
  const project = useProjectStore()
  project.current = { id: 'cost-fixture', shots: [] }
  const entries = []
  context.mock.method(project, 'recordGenerationCost', async (_project, entry) => entries.push(entry))
  let mode = 'response'
  context.mock.method(globalThis, 'fetch', async () => {
    if (mode === 'local') throw new Error('80 percent budget pause before submission')
    if (mode === 'timeout') throw new DOMException('timeout', 'TimeoutError')
    return Response.json({ usage: { prompt_tokens: 1000, completion_tokens: 100 },
      choices: [{ message: { content: 'done' }, finish_reason: 'stop' }] })
  })
  const request = { messages: [{ role: 'user', content: 'Fixture' }] }
  await callLLM(request)
  assert.equal(entries.length, 1)
  assert.ok(entries[0].usd > 0)
  mode = 'local'
  await assert.rejects(callLLM(request), /budget pause/)
  assert.equal(entries.length, 1)
  mode = 'timeout'
  await assert.rejects(callLLM(request))
  assert.equal(entries.length, 2)
  assert.equal(entries[1].usd, null)
})

test('untranslated props and ambient sounds are corrected once while spoken literals survive', async context => {
  setActivePinia(createPinia())
  const settings = useSettingsStore()
  settings.addLlm({ name: 'Fixture', model: 'fixture', baseUrl: 'https://fixture.invalid/v1', apiKey: 'fixture' })
  const responses = ['A boy holds 오이. Environmental sound: 방울 소리. He says: DFS_MEDIA_LITERAL_0_END',
    'A boy holds a cucumber. Environmental sound: a bell rings. He says: DFS_MEDIA_LITERAL_0_END']
  const calls = context.mock.method(globalThis, 'fetch', async () => Response.json({ choices: [{ message: { content: responses.shift() } }] }))
  assert.equal(await translateMediaPrompt('소년이 오이를 든다. 방울 소리. He says: "안녕"', undefined, true),
    'A boy holds a cucumber. Environmental sound: a bell rings. He says: "안녕"')
  assert.equal(calls.mock.callCount(), 2)
})

test('cast names stay canonical across translation and names-only English prompts need no paid call', async context => {
  setActivePinia(createPinia())
  useSettingsStore().addLlm({ name: 'Fixture', model: 'fixture', baseUrl: 'https://fixture.invalid/v1', apiKey: 'fixture' })
  const calls = context.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(init.body)
    assert.match(body.messages[1].content, /DFS_MEDIA_CAST_0_END/)
    assert.doesNotMatch(body.messages[1].content, /나기/)
    return Response.json({ choices: [{ message: { content: 'DFS_MEDIA_CAST_0_END holds the fox mask. A bell rings.' } }] })
  })
  assert.equal(await translateMediaPrompt('나기는 여우 가면을 든다. 방울 소리.', undefined, true, ['나기']),
    '나기 holds the fox mask. A bell rings.')
  assert.equal(calls.mock.callCount(), 1)
  assert.equal(await translateMediaPrompt('나기 holds the fox mask.', undefined, true, ['나기']), '나기 holds the fox mask.')
  assert.equal(calls.mock.callCount(), 1)
})

test('Astra extracts one batch at a time and prices standard tokens including cache hits', () => {
  const model = 'gpt-6.2-astra-2026-12-01'
  assert.equal(openAiChatPolicy(model).batchConcurrency, 1)
  assert.ok(openAiChatPolicy(model).timeoutMs > 120_000)
  assert.equal(priceOpenAiText(model, {prompt_tokens: 1000, completion_tokens: 100,
    prompt_tokens_details: {cached_tokens: 500}}).usd, 0.0082)
})

test('crop protects visible shoes and can trim an already-cropped torso', async () => {
  const { cinemaCrop } = await vite.ssrLoadModule('/src/utils/cinemaCrop.ts')
  const bounds = [[0.08, 0.34], [0.04, 1, 'body']]
  assert.equal(cinemaCrop(16 / 9, { shotSize: 'medium' }, bounds).risk, false)
  assert.equal(cinemaCrop(16 / 9, { shotSize: 'wide' }, bounds).risk, true)
  assert.equal(cinemaCrop(16 / 9, { shotSize: 'wide' }, [[0.2, 0.3]]).risk, true)
})

test('TXT metadata does not become cast and previous shot endings follow scene boundaries', async () => {
  const { extractSubjectsFromPlay } = await vite.ssrLoadModule('/src/utils/scriptMarkdown.ts')
  const { precedingShotState } = await vite.ssrLoadModule('/src/utils/sceneMaster.ts')
  assert.deepEqual(extractSubjectsFromPlay('제목: 약속\n시대·톤: 저녁\n하루: 안녕.\n음악: 피아노').map(x => x.name), ['하루'])
  const prev = { index: 3, sceneId: 'bridge', largeMotionEndState: 'Haru wears the bracelet' }
  assert.match(precedingShotState({index: 4, sceneId: 'bridge'}, {shots: [prev]}), /Haru wears/)
  assert.equal(precedingShotState({index: 4, sceneId: 'garden'}, {shots: [prev]}), '')
})

test('shot extraction retains saved cast IDs after metadata rows have been removed', async () => {
  const { normalizeStoryboard } = await vite.ssrLoadModule('/src/services/ai/storyboard.ts')
  const existingSubjects = [{id: 'sub_3', name: 'Haru'}, {id: 'sub_4', name: 'Nagi'}]
  const result = normalizeStoryboard({subjects: existingSubjects, shots: [{
    title: 'Bridge', subjectNames: ['Haru', 'Nagi'], openingProps: [
      {name: 'bracelet', owner: 'Haru', placement: 'right wrist', visible: true}
    ]
  }]}, {existingSubjects, cutProfile: {strategy: 'coverage', min: 2, max: 10, durations: [4]}})
  assert.equal(result.shots[0].openingProps[0].ownerId, 'sub_3')
})
