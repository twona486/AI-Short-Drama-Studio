import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { transform } from 'esbuild'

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
