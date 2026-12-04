import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'

const bundled = await build({
  stdin: {
    contents: "export * from './src/services/canvas/scriptPermission'; export * from './src/utils/scriptMarkdown'; export * from './src/utils/storyBrief'; export { extractStageFromText } from './src/services/canvas/pipeline'",
    resolveDir: process.cwd()
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm'
})
const {
  permittedScriptEdit, requestsScriptExtraction, looksLikeUserPlay, isProtectedScript,
  extractSubjectsFromPlay, extractLocationsFromPlay, scriptFromImportedPlay, isNewStoryBrief, extractStageFromText
} = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'))

test('사용자의 한국어 대본 편집 지시만 허가한다', () => {
  for (const request of ['대본 다시 써 줘', '대본을 새로 써 줘', '원본 대본을 고쳐 써 주세요', '다시 작성해 줘', 'rewrite the script']) {
    assert.equal(permittedScriptEdit(request), 'write', request)
  }
  for (const request of ['이어 써 줘', '계속 써 줘', '대본 이어 쓰기', '대본을 이어서 작성해 주세요', 'continue writing']) {
    assert.equal(permittedScriptEdit(request), 'continue', request)
  }
  for (const request of ['계속', '다시 쓰지 마', '대본을 고치지 말고 원문을 읽어 줘', '다시 써 주지 마', '계속 쓰지 말아 줘', '다시 써도 돼?', '다시 써야 할까', '이어 써도 되는지 알려 줘', '대본 다시 써 줘\nS#1 실내 회의실 밤\n수아: 여기야.\n지우: 알겠어.', '스토리보드 나눠 줘\n대본 다시 써 줘', 'continue']) {
    assert.equal(permittedScriptEdit(request), null, request)
  }
})

test('한국어 스토리보드 분할과 인물·장소 추출 요청을 구분한다', () => {
  for (const request of ['스토리보드 나눠 줘', '콘티 짜 줘', '분할해 줘', '인물·장소 뽑아 줘', '인물과 장소를 추출해 주세요', '스토리보드 다시 추출해 줘', '다시 쓰지 말고 스토리보드 나눠 줘', '추출']) {
    assert.equal(requestsScriptExtraction(request), true, request)
  }
  assert.equal(extractStageFromText('인물·장소 뽑아 줘'), undefined)
  assert.equal(extractStageFromText('장소 뽑아 줘'), 'scenes')
  assert.equal(extractStageFromText('인물 뽑아 줘'), 'subjects')
  assert.equal(extractStageFromText('스토리 보드 나눠 줘'), 'shots')
  for (const request of ['계속', '장면 이미지 다시 그려 줘', '대본 다시 써 줘', '스토리보드 나누지 마', '스토리보드 나눠 주지 마', '장소 추출하지 마']) {
    assert.equal(requestsScriptExtraction(request), false, request)
  }
})

const dialogue = '**서윤:** 불이 켜졌어.\n고 민재 (낮게): 내가 볼게.'

test('한국어 장면 표기에서 원문의 장소명과 시간대를 추출한다', () => {
  for (const heading of ['S#1 | 북쪽 정류장 | 새벽', '#1 북쪽 정류장 새벽', '씬 1. 북쪽 정류장 (새벽)', '장면 1: 북쪽 정류장 - 새벽', '1장 북쪽 정류장 새벽',
    '실내｜북쪽 정류장｜새벽', '실외 북쪽 정류장 새벽', 'INT. 북쪽 정류장 - 새벽', 'EXT. 북쪽 정류장 새벽', '## S#1 실내 북쪽 정류장 새벽']) {
    const play = heading + '\n' + dialogue
    assert.equal(looksLikeUserPlay(play), true, heading)
    assert.deepEqual(extractLocationsFromPlay(play).map(({ name, lighting }) => [name, lighting]), [['북쪽 정류장', '새벽']], heading)
    assert.deepEqual(extractSubjectsFromPlay(play).map(({ name }) => name), ['서윤', '고 민재'], heading)
  }
})

test('가져온 대본의 실제 장소를 사건 제목보다 우선하고 대본을 그대로 저장한다', () => {
  const original = '# 첫차\n\n## 장면 1 | 늦은 만남\n\n실외｜북쪽 정류장｜밤\n' + dialogue
  const project = {}
  project.script = scriptFromImportedPlay(project, original)
  assert.equal(project.script.content, original)
  assert.equal(isProtectedScript(project.script), true)
  assert.equal(isProtectedScript({ ...project.script, origin: 'generated' }), false)
  assert.deepEqual(extractLocationsFromPlay(original).map(({ name, lighting }) => [name, lighting]), [['북쪽 정류장', '밤']])
  assert.equal(isNewStoryBrief(original, project), false)
  assert.equal(isNewStoryBrief('인물·장소를 뽑고 스토리보드 나눠 줘', project), false)
  assert.equal(looksLikeUserPlay('서윤과 민재가 나오는 30초 대본을 써 줘.'), false)
})
