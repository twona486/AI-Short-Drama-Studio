import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const vite = await createServer({
  configFile: false,
  envDir: false,
  resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
  server: { middlewareMode: true, ws: false }
})
after(() => vite.close())

const { pickDocVideoResolution, videoResolutionChoices } = await vite.ssrLoadModule('/src/services/ai/modelOptions.ts')
const { ltxDesktopAudioResolution, ltxDesktopResolution } = await vite.ssrLoadModule('/src/services/ai/ltxDesktopOptions.ts')
const { normalizeVideoResolution } = await vite.ssrLoadModule('/src/types/canvas.ts')
const { finalExportSize } = await vite.ssrLoadModule('/src/utils/exportSize.ts')
const { isBelow720p, supportsEsrgan } = await vite.ssrLoadModule('/src/services/ffmpeg/realEsrganOptions.ts')
const { finishClip } = await vite.ssrLoadModule('/src/services/ffmpeg/realEsrgan.ts')

test('지원 해상도, 720p 기본값과 저장된 해상도를 사용합니다', () => {
  const desktop = videoResolutionChoices({ profile: { provider: 'ltx-desktop' } })
  const cloud = videoResolutionChoices({ profile: { provider: 'ltx' } })
  const h3 = videoResolutionChoices({ model: 'h3-v5' })
  assert.equal(pickDocVideoResolution(undefined, desktop), '720p')
  assert.equal(pickDocVideoResolution(undefined, cloud), '720p')
  assert.equal(pickDocVideoResolution('540p', desktop), '540p')
  assert.equal(pickDocVideoResolution('1080p', cloud), '1080p')
  assert.equal(pickDocVideoResolution('720p', h3), '768p')
  assert.equal(normalizeVideoResolution(undefined, 'h3-v5'), '768p')
  assert.equal(ltxDesktopResolution(undefined), '720p')
  assert.equal(ltxDesktopAudioResolution(undefined), '720p')
  assert.equal(ltxDesktopAudioResolution('540p'), '540p')
})

test('프로젝트 비율에 맞는 FHD 출력 크기를 선택합니다', () => {
  assert.deepEqual(finalExportSize('16:9'), { width: 1920, height: 1080 })
  assert.deepEqual(finalExportSize('9:16'), { width: 1080, height: 1920 })
  assert.deepEqual(finalExportSize('21:9'), { width: 1920, height: 822 })
  assert.deepEqual(finalExportSize('1:1'), { width: 1080, height: 1080 })
  assert.deepEqual(finalExportSize('16:9', 1), { width: 1280, height: 720 })
})

test('720p 경고는 일반 저해상도와 LTX Desktop의 정렬된 720p 출력을 구분합니다', () => {
  assert.equal(isBelow720p(1280, 704), false)
  assert.equal(isBelow720p(704, 1280), false)
  assert.equal(isBelow720p(1280, 720), false)
  assert.equal(isBelow720p(1024, 576), true)
  assert.equal(isBelow720p(0, 0), true)
  assert.equal(supportsEsrgan('darwin'), true)
  assert.equal(supportsEsrgan('win32'), true)
  assert.equal(supportsEsrgan('linux'), false)
})

function fakeVideo() {
  const names = Array.from({ length: 5 }, (_, i) => `esrgan-frame-000000${i + 1}.png`)
  const ffmpegCalls = []
  const deleted = []
  return {
    names, deleted, ffmpegCalls,
    ffmpeg: {
      exec: async (args) => { ffmpegCalls.push(args); return 0 },
      listDir: async () => [...names, 'source.mp4'].map((name) => ({ name })),
      readFile: async () => new Uint8Array([1, 2, 3]),
      writeFile: async () => {},
      deleteFile: async (name) => { deleted.push(name) }
    }
  }
}

const clip = {
  input: 'source.mp4', normalizedAudio: 'audio.mp4', output: 'final.mp4',
  sourceIn: 0.25, duration: 0.5, speed: 2, fps: 24,
  width: 1920, height: 1080, videoFilter: 'format=yuv420p'
}

test('트리밍과 속도를 적용한 프레임을 묶음 처리하고 원래 오디오를 연결합니다', async () => {
  const { ffmpeg, names, deleted, ffmpegCalls } = fakeVideo()
  const sizes = []
  const progress = []
  const previousWindow = globalThis.window
  globalThis.window = { desktop: { esrganBatch: async ({ frames }) => {
    sizes.push(frames.length)
    return { frames }
  } } }
  try {
    await finishClip(ffmpeg, clip, {
      signal: new AbortController().signal,
      onProgress: (percent) => progress.push(percent)
    })
    assert.deepEqual(sizes, [4, 1])
    assert.deepEqual(progress, [80, 100])
    assert.deepEqual(new Set(deleted), new Set([...names, ...names.map(n => n.replace(/png$/g, "jpg"))]))
    assert.ok(ffmpegCalls[0].includes('0.25'))
    assert.ok(ffmpegCalls[0].includes('setpts=PTS/2,fps=24'))
    assert.ok(ffmpegCalls[1].includes('audio.mp4'))
    assert.ok(ffmpegCalls[1].includes('1:a:0?'))
  } finally {
    globalThis.window = previousWindow
  }
})

test('취소 시 실행 중인 묶음을 중단하고 임시 프레임을 지웁니다', async () => {
  const controller = new AbortController()
  const { ffmpeg, names, deleted, ffmpegCalls } = fakeVideo()
  let cancelledId
  let batchId
  const previousWindow = globalThis.window
  globalThis.window = { desktop: {
    esrganBatch: async ({ id }) => {
      batchId = id
      controller.abort()
      return { error: 'cancelled' }
    },
    cancelEsrgan: (id) => { cancelledId = id }
  } }
  try {
    await assert.rejects(finishClip(ffmpeg, clip, {
      signal: controller.signal,
      onProgress: () => assert.fail('취소 이후 진행률이 바뀌었습니다.')
    }), { name: 'AbortError' })
    assert.equal(cancelledId, batchId)
    assert.equal(ffmpegCalls.length, 1)
    assert.deepEqual(new Set(deleted), new Set([...names, ...names.map(n => n.replace(/png$/g, "jpg"))]))
  } finally {
    globalThis.window = previousWindow
  }
})
