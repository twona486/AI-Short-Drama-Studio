import assert from "node:assert/strict"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"
import { createServer } from "vite"

const vite = await createServer({
  configFile: false, envDir: false,
  resolve: { alias: { "@": fileURLToPath(new URL("../src", import.meta.url)) } },
  server: { middlewareMode: true, ws: false }
})
after(() => vite.close())

const { ltxShotPrompt, ltxLipSyncPrompt } = await vite.ssrLoadModule("/src/services/ai/ltxShotPrompt.ts")
const { collectOpeningFrameRefs, collectShotKeyframeRefIds, missingOpeningIdentityRefs, resolveOpeningRoles } = await vite.ssrLoadModule("/src/utils/consistency.ts")
const { activeSceneMasterId, openingCastDirection, sceneMasterEditPrompt } = await vite.ssrLoadModule("/src/utils/sceneMaster.ts")
const { defaultShotFramePrompts, shotFrameSendPrompt, ltxMotionEndFramePrompt } = await vite.ssrLoadModule("/src/utils/nodePrompt.ts")

test("저장된 분할 샷에서 해당 구간의 동작만 LTX로 보냅니다", () => {
  const prompt = ltxShotPrompt({
    duration: 5, cameraMovement: "static", audioMode: "none",
    videoPrompt: [
      "Beat 1 (0–4s): Haru holds out the skewer.",
      "Beat 2 (4–8s): The camera moves closer. Nagi takes one bite. Haru raises an empty hand.",
      "Beat 3 (8–13s): Haru links pinkies with Nagi.",
      "Show only segment 2 of 3 of this continuous action.",
      "Match stable appearance to each reference."
    ].join("\n")
  })
  assert.match(prompt, /Lock the camera position/)
  assert.match(prompt, /In 5 seconds/)
  assert.match(prompt, /Nagi takes one bite/)
  assert.match(prompt, /props in their opening state/)
  assert.doesNotMatch(prompt, /Beat|holds out|pinkies|each reference|moves closer|raises an empty hand/)
})

test("새 커버리지 샷은 해당 샷의 편집 동작을 사용합니다", () => {
  const prompt = ltxShotPrompt({
    duration: 5, cameraMovement: "static", audioMode: "none",
    videoPrompt: "Beat 1 (0–5s): Nagi nods once.",
    compiledVideoPrompt: "Beat 1 (0–13s): Two people pass food then exchange a promise."
  })
  assert.match(prompt, /Nagi nods once/)
  assert.doesNotMatch(prompt, /exchange a promise/)
})

test("LTX 일반 영상은 구도 문장 대신 감정과 대사에 맞는 미세 동작을 보냅니다", () => {
  const shot = {
    duration: 8, shotSize: "close-up", audioMode: "tts",
    voiceover: "Haru: さよなら…",
    performanceDirection: "Haru fights back tears.",
    videoPrompt: "Beat 1 (0–5s): Close-up holds on Haru. Beat 2 (5–8s): Pan toward Nagi."
  }
  assert.equal(ltxShotPrompt(shot, undefined, 5), [
    "Lock the camera position, lens and framing for the entire take, including the ending. Preserve the opening headroom and all visible hands and feet. Do not push in, zoom, reframe or move closer to a face.",
    "In 5 seconds, show only this action: The featured character takes one small, visible breath. Toward the end, they briefly lower their gaze, then return it to its opening target.",
    "Keep the same faces, hair, clothing, lighting and background as in the opening frame. Keep each person and prop unique. Do not add anyone or anything absent from the opening frame.",
    "Keep prop ownership as in the opening frame. Any worn accessory stays on the same person and body position seen in the opening frame.",
    "Facial performance: Haru fights back tears. Preserve the intended emotion.",
    "Use natural environmental sound. Keep mouths at rest, with no speaking or lip-sync. Use no speech, ambient sound only."
  ].join(" "))
  assert.doesNotMatch(ltxShotPrompt(shot, undefined, 3), /Toward the end/)
  assert.match(ltxShotPrompt({ ...shot, performanceDirection: "", voiceover: "Haru: Are you coming?", cameraMovement: "push" }),
    /Lock the camera.*lifts their brows slightly/)
  assert.match(ltxShotPrompt({ ...shot, performanceDirection: "", voiceover: "Haru: さよなら。" }),
    /Lock the camera.*one small, visible breath/)
})

test("와이드 대사 샷과 립싱크는 배우와 소품의 큰 동작을 유지합니다", () => {
  const shot = {
    duration: 8, shotSize: "wide", cameraMovement: "static", subjectIds: ["haru", "nagi", "fox"],
    voiceover: "Nagi: 잠깐만요.", audioMode: "h3-dialogue",
    motionDirection: "The boy in the blue kimono at screen left lifts the fox mask off the girl at screen right, ending with the mask in his own right hand at chest height.",
    videoPrompt: "Beat 1 (0–8s): Nagi takes the fox mask from Haru."
  }
  const motion = [
    "Lock the camera position, lens and framing for the entire take, including the ending. Preserve the opening headroom and all visible hands and feet. Do not push in, zoom, reframe or move closer to a face.",
    `In 8 seconds, show only this action: ${shot.motionDirection} People uninvolved in the action stay at their opening positions and react subtly.`,
    "Keep the same faces, hair, clothing, lighting and background as in the opening frame. Keep each person and prop unique. Do not add anyone or anything absent from the opening frame.",
    "Keep all props in their opening state except for changes specified in the action or prop continuity."
  ]
  assert.equal(ltxShotPrompt(shot), [...motion,
    'Nagi says in Korean: "잠깐만요.". Synchronize only the speaking character’s mouth to each line.',
    "Voice direction: Use a natural, clear conversational tone. Use natural environmental sound. Keep any background music subtle and below the dialogue."
  ].join(" "))
  assert.ok(ltxLipSyncPrompt("Nagi", false, shot).includes(shot.motionDirection))
  assert.match(ltxShotPrompt({ ...shot, motionDirection: undefined }), /show only this action: Nagi takes the fox mask/)
  assert.match(ltxShotPrompt({ ...shot, motionDirection: undefined, videoPrompt: "" }), /one small breath/)
})

test("시작 프레임은 생략된 장면 참조와 세 인물 참조를 고정 순서로 보냅니다", () => {
  const project = {
    pipelineMode: "original",
    subjects: ["Nagi", "Haru", "Kitsune"].map(name => ({ id: name, name, designSheetAssetId: name + "-sheet" })),
    scenes: [{ id: "bridge", name: "Bridge", plateAssetId: "bridge-plate" }]
  }
  const shot = {
    sceneId: "bridge", subjectIds: ["Kitsune", "Nagi", "Haru"],
    voiceover: "Haru: Look.", omittedRefAssetIds: ["bridge-plate"]
  }
  assert.deepEqual(collectOpeningFrameRefs(shot, project).ids, ["bridge-plate", "Nagi-sheet", "Haru-sheet", "Kitsune-sheet"])
  assert.deepEqual(collectOpeningFrameRefs({ ...shot, voiceover: "Nagi: Look." }, project).ids, ["bridge-plate", "Nagi-sheet", "Haru-sheet", "Kitsune-sheet"])
  const insert = { ...shot, subjectIds: ["Nagi"], visualPrompt: "Nagi hears Haru and Kitsune off screen." }
  assert.deepEqual(collectOpeningFrameRefs(insert, project).ids, ["bridge-plate", "Nagi-sheet"])
  assert.deepEqual(collectShotKeyframeRefIds(shot, project).ids, ["Haru-sheet", "Kitsune-sheet"])
})

test("장면 마스터는 직접 켠 장면의 저장된 이미지에만 적용합니다", () => {
  const saved = { masterFrameAssetId: "scene-master" }
  assert.equal(activeSceneMasterId(saved), undefined)
  assert.equal(activeSceneMasterId({ ...saved, useMasterFrame: false }), undefined)
  assert.equal(activeSceneMasterId({ useMasterFrame: true }), undefined)
  assert.equal(activeSceneMasterId({ ...saved, useMasterFrame: true }), "scene-master")
})

test("마스터 편집은 기존 참조 번호 대신 샷의 클로즈업과 앵글을 적용합니다", () => {
  const prompt = sceneMasterEditPrompt({
    shotSize: "close-up", angle: "reverse angle", visualPrompt: "Nagi watches the skewer.",
    startFramePrompt: "Reference image guide\nImage 1: old character reference\nOpening state: Nagi holds the skewer.\nSingle still."
  }, [], undefined, ["Nagi"])
  assert.match(prompt, /On-screen cast \(1\): Nagi/)
  assert.match(prompt, /^Edit Image 1/)
  assert.match(prompt, /close-up, reverse angle/)
  assert.match(prompt, /Nagi holds the skewer/)
  assert.match(prompt, /same location, spatial layout, lighting/)
  assert.match(prompt, /Use the shot description to determine the opening pose/)
  assert.match(prompt, /Remove masks, held items and other temporary details inherited from Image 1/)
  assert.doesNotMatch(prompt, /old character reference/)
})

test("역방향 어깨너머 샷에는 역방향 배경과 전경 인물 참조를 보냅니다", () => {
  const project = {
    pipelineMode: "original",
    subjects: ["Nagi", "Haru", "Kitsune"].map(name => ({ id: name, name, designSheetAssetId: name + "-sheet" })),
    scenes: [{ id: "bridge", name: "Bridge", plateAssetId: "forward", reversePlateAssetId: "reverse" }]
  }
  const shot = { sceneId: "bridge", subjectIds: ["Nagi"], cameraSide: "reverse", foreground: "Haru at the left edge" }
  const refs = collectOpeningFrameRefs(shot, project)
  assert.deepEqual(refs.ids, ["reverse", "Nagi-sheet", "Haru-sheet"])
  assert.match(refs.labels[0], /reverse scene anchor/)
  assert.deepEqual(collectOpeningFrameRefs({ ...shot, cameraSide: "forward" }, project).ids,
    ["forward", "Nagi-sheet", "Haru-sheet"])
})

test("대화 시작 프레임에 시선과 좌우, 전경 제한, 시작 소품 소유를 함께 전달합니다", () => {
  const shot = {
    shotSize: "over-the-shoulder",
    cameraSide: "forward",
    blocking: "Nagi faces Haru at arm's length",
    eyeline: "Nagi looks at Haru",
    screenSide: "Haru left, Nagi right",
    foreground: "Haru's shoulder at the left edge",
    propState: "Haru holds the mask, then gives it to Nagi",
    visualPrompt: "Nagi waits."
  }
  const prompt = sceneMasterEditPrompt(shot, [], undefined, ["Nagi", "Haru"])
  assert.match(prompt, /Nagi looks at Haru/)
  assert.match(prompt, /forward scene reference/)
  assert.match(prompt, /Haru left, Nagi right/)
  assert.match(prompt, /softly blurred, cropped shoulder/)
  assert.match(prompt, /Haru's shoulder at the left edge/)
  assert.match(prompt, /opening owner.*Haru holds the mask/)
  assert.doesNotMatch(prompt, /Show only this cast/)
})

test("LTX의 푸시인과 립싱크가 대화 시선을 유지하고 소품 전달을 허용합니다", () => {
  const shot = {
    duration: 5, cameraMovement: "push", audioMode: "none", cameraSide: "reverse",
    eyeline: "Nagi looks at Haru",
    performanceDirection: "Nagi fights back tears.",
    propState: "Haru holds the mask until Nagi takes it",
    videoPrompt: "Beat 1 (0–5s): Nagi takes the mask from Haru."
  }
  const prompt = ltxShotPrompt(shot)
  assert.match(prompt, /Do not push in, zoom/)
  assert.match(prompt, /show only this action: Nagi takes the mask/)
  assert.match(prompt, /Haru holds the mask until Nagi takes it/)
  assert.doesNotMatch(prompt, /Any worn accessory stays/)
  const lipSync = ltxLipSyncPrompt("Nagi", false, shot)
  assert.match(lipSync, /eyes away from the lens/)
  assert.match(lipSync, /Nagi looks at Haru/)
  assert.match(lipSync, /Do not push in/)
})

test("시작 소품 상태가 있으면 인물 참조의 소품 설명을 시작 지시에서 빼 줍니다", () => {
  const project = {
    pipelineMode: "original",
    settings: { aspectRatio: "16:9" },
    subjects: [{ id: "haru", name: "Haru", description: "White shirt with a fox mask.", designSheetAssetId: "haru-sheet" }],
    shots: []
  }
  const shot = {
    id: "shot", index: 0, title: "대화", subjectIds: ["haru"], visualPrompt: "Haru turns toward Nagi.",
    cameraSide: "reverse", propFocus: "fox mask", propState: "The mask is out of frame"
  }
  const { start, end } = defaultShotFramePrompts(shot, project)
  assert.match(start, /Cast in frame: Haru\./)
  assert.doesNotMatch(start, /fox mask/)
  assert.match(end, /White shirt with a fox mask/)
})

test("잘못 지정된 초점과 전경을 대사의 화자 및 상대 참조에 맞춰 시작 프롬프트로 보냅니다", () => {
  const subjects = [
    { id: "nagi", name: "Nagi", wardrobe: "white kimono", designSheetAssetId: "nagi-sheet" },
    { id: "haru", name: "Haru", wardrobe: "white open-collar shirt and black trousers", designSheetAssetId: "haru-sheet" }
  ]
  const project = {
    pipelineMode: "original", subjects, shots: [], settings: { aspectRatio: "16:9" },
    scenes: [{ id: "bridge", name: "Bridge", reversePlateAssetId: "water" }]
  }
  const shot = {
    id: "shot", index: 0, sceneId: "bridge", shotSize: "close-up", cameraSide: "reverse",
    subjectIds: ["nagi", "haru"], voiceover: "Haru: Wait.", visualPrompt: "Put Nagi in sharp focus.",
    openingRoles: { focusId: "nagi", foregroundId: "haru", leftId: "haru", rightId: "nagi" },
    openingProps: [{ name: "fox mask", ownerId: "nagi", placement: "held out of frame" }],
    propState: "Haru holds the mask."
  }
  const roles = resolveOpeningRoles(shot, subjects)
  assert.equal(roles.conflict, true)
  assert.equal(roles.focus.id, "haru")
  assert.equal(roles.foreground.id, "nagi")
  const { ids } = collectOpeningFrameRefs(shot, project)
  assert.deepEqual(ids, ["water", "haru-sheet", "nagi-sheet"])
  const prompt = shotFrameSendPrompt(shot, project, "start", { referenceIds: ids, aspectRatio: "16:9" })
  assert.match(prompt, /Character A is Haru.*Image 2.*screen left.*sharp focus.*white open-collar shirt/)
  assert.match(prompt, /Character B is Nagi.*Image 3.*screen right.*blurred foreground.*white kimono/)
  assert.match(prompt, /fox mask: Character B, held out of frame/)
  assert.match(prompt, /exactly 2 specified characters/)
  assert.doesNotMatch(prompt, /Put Nagi in sharp focus|Haru holds the mask/)
  const reaction = resolveOpeningRoles({
    ...shot, openingRoles: { ...shot.openingRoles, reaction: true }
  }, subjects)
  assert.equal(reaction.conflict, false)
  assert.equal(reaction.focus.id, "nagi")
  const hidden = shotFrameSendPrompt({
    ...shot, openingProps: [{ ...shot.openingProps[0], visible: false }]
  }, project, "start", { referenceIds: ids, aspectRatio: "16:9" })
  assert.match(hidden, /empty hands and no visible story props/)
  assert.doesNotMatch(hidden, /fox mask/)
  const wide = shotFrameSendPrompt({
    ...shot, shotSize: "wide", voiceover: "", foreground: "", visualPrompt: "The bridge at dusk. A procession forms behind them.",
    openingRoles: { leftId: "haru", rightId: "nagi" }
  }, project, "start", { referenceIds: ids, aspectRatio: "16:9" })
  assert.match(wide, /exactly 2 specified characters/)
  assert.match(wide, /The bridge at dusk/)
  assert.doesNotMatch(wide, /A procession forms/)
})


test("초점과 전경이 지정된 3인 샷도 세 사람의 지시와 참조를 보내고 참조 누락을 찾습니다", () => {
  const subjects = [
    { id: "haru", name: "Haru", wardrobe: "white shirt, fox mask", designSheetAssetId: "haru-sheet" },
    { id: "nagi", name: "Nagi", wardrobe: "white kimono, bell bracelet", designSheetAssetId: "nagi-sheet" },
    { id: "foxgirl", name: "Kitsune Girl", wardrobe: "red hakama", designSheetAssetId: "foxgirl-sheet" }
  ]
  const project = { subjects, shots: [], settings: { aspectRatio: "16:9" }, pipelineMode: "original" }
  const shot = {
    index: 0, duration: 4, title: "작별", subjectIds: subjects.map(person => person.id),
    shotSize: "wide", cameraSide: "reverse", blocking: "Kitsune Girl stands behind Haru and Nagi.",
    openingRoles: { focusId: "haru", foregroundId: "nagi", leftId: "haru", rightId: "nagi" },
    openingProps: [{ name: "fox mask", ownerId: "nagi", placement: "in her right hand", visible: true }],
    performanceDirection: "Haru fights back tears, with tense lips and no smile."
  }
  const { ids } = collectOpeningFrameRefs(shot, project)
  assert.deepEqual(ids, ["haru-sheet", "nagi-sheet", "foxgirl-sheet"])
  const prompt = shotFrameSendPrompt(shot, project, "start", { referenceIds: ids, aspectRatio: "16:9" })
  assert.match(prompt, /exactly 3 specified characters/)
  assert.match(prompt, /Character C is Kitsune Girl.*Image 3/)
  assert.doesNotMatch(prompt, /Only Character A has a clearly visible face/)
  assert.match(prompt, /fixed outfit: white shirt\./)
  assert.match(prompt, /fixed outfit: white kimono\./)
  assert.match(prompt, /fox mask: Character B, in her right hand/)
  assert.match(prompt, /fights back tears/)
  assert.match(prompt, /references only for identity/)
  assert.match(ltxShotPrompt(shot), /fights back tears/)
  assert.match(ltxLipSyncPrompt("Haru", false, shot), /fights back tears/)
  assert.deepEqual(missingOpeningIdentityRefs(shot, project, ids.slice(0, 2)), ["Kitsune Girl"])
  assert.deepEqual(missingOpeningIdentityRefs(shot, project, ids), [])
  const master = sceneMasterEditPrompt(
    { ...shot, visualPrompt: "Kitsune Girl blocks a yokai procession. Red lanterns light the bridge." },
    [], undefined, subjects.map(person => person.name), openingCastDirection(shot, project, ids)
  )
  assert.match(master, /Red lanterns light the bridge/)
  assert.match(master, /exactly 3 specified characters/)
  assert.doesNotMatch(master, /yokai procession/)
})

test("미등장 소품은 시작과 영상에서 배제하고 의상이 있어도 고정 신체 특징을 전달합니다", () => {
  const fox = {
    id: 'fox', name: 'Fox Girl', wardrobe: 'red hakama',
    description: 'A festival mask and a large white fox tail.'
  }
  const project = { subjects: [fox], shots: [], pipelineMode: 'original', settings: { aspectRatio: '21:9' } }
  const shot = {
    id: 'scene', index: 0, subjectIds: ['fox'], duration: 4, visualPrompt: 'Fox Girl watches.',
    openingProps: [{ name: 'cucumber skewer', placement: 'not yet introduced', visible: false, notIntroduced: true }]
  }
  const start = shotFrameSendPrompt(shot, project, 'start')
  assert.match(start, /fixed outfit: red hakama/)
  assert.match(start, /fixed appearance: a large white fox tail/i)
  assert.doesNotMatch(start, /festival mask/)
  assert.doesNotMatch(start, /cucumber skewer/i)
  assert.doesNotMatch(ltxShotPrompt(shot), /cucumber skewer/i)
  assert.doesNotMatch(ltxLipSyncPrompt('Fox Girl', false, shot), /cucumber skewer/i)
})


test("LTX 끝 프레임 편집은 원래 위치의 이동 소품을 제거하도록 지시합니다", () => {
  const shot = { largeMotionEndState: "The man at screen left is bare-faced. The girl at screen right holds the only mask." }
  const project = { settings: { aspectRatio: "16:9" } }
  const prompt = ltxMotionEndFramePrompt(shot, project)
  assert.match(prompt, /screen left is bare-faced.*girl at screen right holds the only mask/)
  assert.match(prompt, /erase it from its opening location first.*ending location exactly once/)
  assert.doesNotMatch(prompt, /opening ownership/)
})

test('same-scene openings can reference the reviewed prior ending for ownership and orientation', () => {
  const previous = { id: 'first', index: 0, sceneId: 'bridge', firstFrameAssetId: 'a',
    lastFrameAssetId: 'b', ltxFrameReview: { first: 'a', last: 'b' } }
  const shot = { id: 'next', index: 1, sceneId: 'bridge', subjectIds: [] }
  const project = { shots: [previous, shot], subjects: [], scenes: [], props: [] }
  assert.ok(collectOpeningFrameRefs(shot, project).ids.includes('b'))
  assert.ok(!collectOpeningFrameRefs({ ...shot, sceneId: 'forest' }, project).ids.includes('b'))
  assert.ok(!collectOpeningFrameRefs({ ...shot, omittedRefAssetIds: ['b'] }, project).ids.includes('b'))
  previous.lastFrameAssetId = 'unreviewed'
  assert.ok(!collectOpeningFrameRefs(shot, project).ids.includes('unreviewed'))
})
