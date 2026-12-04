import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { transform } from 'esbuild'
import { createServer } from 'vite'
import { fileURLToPath } from 'node:url'

const source = await readFile(new URL('../electron/native-ffmpeg.ts', import.meta.url), 'utf8')
const { code } = await transform(source, { loader: 'ts', format: 'esm' })
const { nativeArgs } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)

test('네이티브 FFmpeg는 내보내기 작업 폴더에서 허용한 파일과 프로토콜을 사용합니다', () => {
  const args = nativeArgs(['-f', 'concat', '-safe', '0', '-i', 'list.txt', '-c', 'copy', 'final.mp4'])
  const input = args.indexOf('-i')
  assert.deepEqual(args.slice(input - 6, input + 2), [
    '-f', 'concat', '-safe', '1', '-threads', '2', '-i', 'list.txt'
  ])
  assert.equal(args[args.indexOf('-protocol_whitelist') + 1], 'file')
  assert.equal(args.at(-1), 'final.mp4')
  assert.ok(args.includes('-nostdin'))
})

test('네이티브 FFmpeg는 자막에 PNG 입력과 시간 범위 오버레이를 적용합니다', () => {
  const graph = "[0:v][1:v]overlay=0:0:enable='between(t,1.000,2.500)'[vcap];[vcap]format=yuv420p[vout]"
  const args = nativeArgs([
    '-i', 'concated.mp4', '-i', 'cap_0.png', '-filter_complex', graph,
    '-map', '[vout]', '-c:v', 'libx264', '-c:a', 'copy', 'with_caption.mp4'
  ])
  assert.ok(args.includes('png_pipe'))
  assert.ok(args.includes(graph))
})

test('네이티브 FFmpeg는 경로와 필터 및 출력 옵션을 검사합니다', () => {
  for (const input of ['../clip_0_in.mp4', 'https://example.invalid/video.mp4', 'list.txt']) {
    assert.throws(() => nativeArgs(['-i', input, 'final.mp4']), /Invalid export input/)
  }
  assert.throws(() => nativeArgs(['-i', 'clip_0_in.mp4', '../final.mp4']), /Invalid export output/)
  assert.throws(() => nativeArgs(['-i', 'clip_0_in.mp4', '-report', '1', 'final.mp4']), /Unsupported export option/)
  assert.throws(() => nativeArgs([
    '-i', 'clip_0_in.mp4', '-filter_complex', 'movie=clip_1.mp4', 'final.mp4'
  ]), /Unsupported export option/)
})

test('네이티브 FFmpeg는 고정된 21:9 크롭 식을 적용합니다', () => {
  const crop = 'crop=1680:720:(iw-ow)/2:(ih-oh)*0.250000'
  assert.ok(nativeArgs(['-i', 'clip_0_in.mp4', '-vf', crop + ',setsar=1', 'clip_0.mp4']).includes(crop + ',setsar=1'))
  assert.throws(() => nativeArgs(['-i', 'clip_0_in.mp4', '-vf', crop.replace('0.250000', 't'), 'clip_0.mp4']), /Unsupported export option/)
})

test('실제 내보내기의 인물 보존 필터가 메인 프로세스 검사도 통과합니다', async () => {
  const vite = await createServer({
    configFile: false, envDir: false,
    resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
    server: { middlewareMode: true, ws: false }
  })
  try {
    const { buildVideoFilter } = await vite.ssrLoadModule('/src/services/ffmpeg/export.ts')
    for (const speed of [1, 2, 0.5]) {
      const graph = buildVideoFilter(1920, 822, 30, speed, true, undefined, true)
      const command = value => ['-i', 'clip_0_in.mp4', '-vf', value, 'clip_0.mp4']
      assert.ok(nativeArgs(command(graph)).includes(graph))
      assert.throws(() => nativeArgs(command(graph.replace('boxblur=20:2', 'movie=clip_1.mp4'))), /Unsupported/)
      assert.throws(() => nativeArgs(command(graph.replace('crop=1920:822', 'crop=1918:822'))), /Unsupported/)
    }
  } finally { await vite.close() }
})

test('배경음 두 곡의 페이드와 덕킹을 합성하고 구간 사이를 비워 둡니다', async () => {
  const vite = await createServer({
    configFile: false, envDir: false,
    resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
    server: { middlewareMode: true, ws: false }
  })
  try {
    const { musicMixFilter } = await vite.ssrLoadModule('/src/services/ffmpeg/musicMix.ts')
    const { DEFAULT_MUSIC_VOLUME, measureMusicGain, musicLoudnessGain } =
      await vite.ssrLoadModule('/src/services/ffmpeg/musicLoudness.ts')
    const loudnessArgs = ['-nostats', '-i', 'music_0.mp3', '-map', '0:a:0', '-af', 'ebur128=framelog=verbose', '-f', 'null', '-']
    assert.ok(nativeArgs(loudnessArgs).includes('ebur128=framelog=verbose'))
    assert.throws(() => nativeArgs(loudnessArgs.map(arg => arg === 'music_0.mp3' ? '../music_0.mp3' : arg)), /Invalid export output/)
    assert.equal(DEFAULT_MUSIC_VOLUME, 0.5)
    assert.equal(musicLoudnessGain('Integrated loudness:\n I: -70.0 LUFS'), 1)
    assert.equal(musicLoudnessGain('Integrated loudness:\n I: -40.0 LUFS'), 10 ** (6 / 20))
    let listener
    const measuredGain = await measureMusicGain({
      watchLog(callback) {
        listener = callback
        return () => { listener = undefined }
      },
      async exec(args) {
        assert.deepEqual(args, loudnessArgs)
        listener('Integrated loudness:')
        listener(' I: -16.0 LUFS')
        return 0
      }
    }, 'music_0.mp3')
    assert.equal(measuredGain, 10 ** (-7 / 20))
    assert.equal(listener, undefined)

    const song = { sourceIn: 0, duration: 2, volume: DEFAULT_MUSIC_VOLUME, fadeIn: 0.3, fadeOut: 0.3, duck: true }
    const graph = musicMixFilter([{ ...song, startTime: 0 }, { ...song, startTime: 3 }], 6,
      [{ start: 0, end: 0.7 }, { start: 4, end: 4.4 }])
    const normalized = musicMixFilter([{ ...song, assetId: 'song', normalizeLoudness: true, startTime: 0 }], 6,
      [], new Map([['song', 0.5]]))
    assert.match(normalized, /volume='0\.25'/)
    const args = nativeArgs([
      '-i', 'concated.mp4', '-stream_loop', '-1', '-i', 'music_0.mp3', '-stream_loop', '-1', '-i', 'music_1.mp3',
      '-filter_complex', graph, '-map', '[a]', '-c:a', 'aac', 'with_music.mp4'
    ])
    assert.ok(args.includes(graph))
    assert.throws(() => nativeArgs([
      '-i', 'concated.mp4', '-filter_complex', "[0:a]volume='random(1)':eval=frame[a]", 'with_music.mp4'
    ]), /Unsupported export option/)

    const mixed = spawnSync('ffmpeg', [
      '-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo:d=6',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=2',
      '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=44100:duration=2',
      '-filter_complex', graph, '-map', '[a]', '-f', 'f32le', 'pipe:1'
    ], { maxBuffer: 4 * 1024 * 1024 })
    if (mixed.error?.code === 'ENOENT') return
    assert.equal(mixed.status, 0, mixed.stderr?.toString())
    function rms(start, end) {
      const first = Math.floor(start * 44100) * 8
      const last = Math.floor(end * 44100) * 8
      let sum = 0
      for (let offset = first; offset < last; offset += 8) sum += mixed.stdout.readFloatLE(offset) ** 2
      return Math.sqrt(sum / ((last - first) / 8))
    }
    const duckRatio = rms(0.4, 0.6) / rms(1.2, 1.5)
    assert.ok(duckRatio > 0.52 && duckRatio < 0.58)
    assert.ok(rms(1.85, 1.95) < rms(1.2, 1.5) / 2)
    assert.equal(rms(2.2, 2.7), 0)
    assert.ok(rms(3.5, 3.7) > 0.02)
  } finally {
    await vite.close()
  }
})
