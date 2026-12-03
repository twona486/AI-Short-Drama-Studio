import { notIntroducedProps } from '@/utils/sceneMaster'
import type { Shot, Subject } from '@/types'
import { effectiveShotAudioMode, isVideoVoiceMode } from '@/utils/shot'
import { baseAppearance } from '@/utils/baseAppearance'
import { spokenTextOnly } from './dialogue'


function oneLine(text?: string) {
  return (text || '').replace(/\s+/g, ' ').trim()
}

function spokenLines(text: string) {
  return text.split(/\r?\n/).flatMap((line) => {
    const labeled = line.trim().match(/^([^:：\n]{1,20})[:：]\s*(.+)$/)
    const words = (labeled?.[2] ?? line).trim().replace(/^["“「『](.*)["”」』]$/u, '$1')
    return spokenTextOnly(words) ? [{ speaker: labeled?.[1].trim(), words }] : []
  })
}

export function withoutSpeech(text: string | undefined, spoken: string[]) {
  let cleaned = (text || '').replace(/<d(?:\s[^>]*)?>[\s\S]*?<\/d\s*>/gi, '')
  for (const words of spoken) cleaned = cleaned.replaceAll(words, '')
  return cleaned
    .replace(/(?:^|(?<=[.!?])\s+)(?:[\p{L}]+\s+)?(?:keeps?|holds?)\s+(?:(?:his|her|their|the)\s+)?(?:mouth|lips?)\s+(?:closed|at rest)[.!?]?(?=\s*(?:$|[A-Z]))/giu, '')
    .replace(/\b(?:while|when|as)\s+(?:(?:he|she|they)\s+)?(?:speaks?|speaking|talks?|talking|whispers?|whispering)(?:\s+(?:softly|quietly|naturally|gently|slowly|clearly|aloud))*/gi, '')
    .replace(/\b(?:and\s+)?(?:then\s+)?(?:says?|speaks?|speaking|talks?|talking|asks?|replies|whispers?|shouts?|utters?)\b(?:\s+(?!(?:and|while|then|as|when)\b)[^\s,;.!?]+)*(?:[,;]\s*)?(?:\s*and\s+)?/gi, '')
    .replace(/\b(?:mouth|lips?)\s+(?:moves?|moving|stays? closed|remains? closed|at rest)(?:\s+(?:naturally|in sync with (?:the )?(?:input )?audio))?/gi, '')
    .replace(/(?:말하며|말하면서|말한다|말해요|말하기)/g, '')
    .split(/\r?\n|(?<=[.!?。！？])\s+/u)
    .filter(sentence => sentence.replace(/[\s.,:;!?]/g, '') && !/^(?:no |use no |keep .*no )?(?:speech|dialogue|narration|voice[- ]?over|lip[- ]?sync)\b/i.test(sentence.trim()))
    .join(' ').replace(/\s+([.,;!?])/g, '$1').replace(/\s+/g, ' ').trim()
}

export function ltxShotSpeechTooFast(shot: Shot | undefined, seconds: number) {
  if (!shot || seconds <= 0 || !isVideoVoiceMode(effectiveShotAudioMode(shot))) return false
  const syllables = spokenLines(shot.voiceover || '').reduce((count, line) =>
    count + (line.words.match(/[\p{L}\p{N}]/gu)?.length || 0), 0)
  return syllables > seconds * 5
}

const BEAT = /(?:\bBeat\s+\d+\s*\()?\b(\d+(?:\.\d+)?)\s*s?\s*[-–—~]\s*(\d+(?:\.\d+)?)s\)?\s*:/gi

const FRAMING = /^(?:(?:the |a )?(?:camera|locked-off camera|pan(?:s|ning)?|tilt(?:s|ing)?|same (?:wide |medium )?framing|start with|focus (?:begins|shifts)|close[- ]?up|medium|wide|long shot|over[- ]the[- ]shoulder|insert|still in|without changing angle|composition)\b|.*\bcamera framing\b)/i
const EMOTIONAL_PEAK = /\b(?:fights? back tears|tearful|grief|devastated|anguished|desperate|emotion(?:al)? (?:peaks?|builds?|climax)|(?:eyes|expression|jaw) tightens?)\b|울먹|오열|절박|감정.{0,8}고조/i
const TENSION = /\b(?:nervous|tense|anxious|hesitat\w*|afraid|fearful|anger|angry)\b|긴장|불안|망설|분노/i
const WARMTH = /\b(?:relieved|relief|warmth|gentle smile|fond|affection\w*)\b|안도|다정|따뜻/i
const WIDE = /\b(?:wide|long shot|establishing shot|ews|ws)\b|와이드|롱샷|원경/i
const REFLECTIVE_DIALOGUE = /\b(?:goodbye|farewell|sorry)\b|미안|잘 가|さようなら|さよなら|ごめん/iu


function shotAction(prompt: string | undefined, duration: number, spoken: string[]) {
  const source = prompt || ""
  const segment = source.match(/Show only segment (\d+) of (\d+)/i)
  const clean = source.split(/(?:^|\n)\s*(?:Cast|Transition|등장|장면 전환|出场|转场)\s*[:：]|Show only segment|Match stable appearance to each reference/i)[0]
  const beats = [...clean.matchAll(BEAT)]
  const end = Number(beats.at(-1)?.[2])
  const start = segment ? end * (Number(segment[1]) - 1) / Number(segment[2]) : 0
  const stop = segment ? end * Number(segment[1]) / Number(segment[2]) : duration
  const visible = beats.length
    ? beats.flatMap((beat, index) => Number(beat[1]) < stop && Number(beat[2]) > start
      ? [clean.slice(beat.index! + beat[0].length, beats[index + 1]?.index)]
      : []).join("\n")
    : segment ? "" : clean
  return oneLine(withoutSpeech(visible, spoken).split(/\r?\n|(?<=[.!?。！？])\s+/u)
    .find(sentence => sentence.trim() && !FRAMING.test(sentence.trim())))
}

function ltxMotion(shot: Shot | undefined, duration: number, spoken: string[]) {
  const performance = oneLine(shot?.performanceDirection)
  const ending = spoken.at(-1) || ""
  const peak = EMOTIONAL_PEAK.test(performance)
  const opening = (shot?.videoPrompt || shot?.compiledVideoPrompt || "").split(/[.!?\r\n]/u, 1)[0]
  const wide = WIDE.test(shot?.shotSize || opening)
  const ensemble = wide && ((shot?.subjectIds?.length ?? 0) !== 1 || Boolean(shot?.foreground))
  const camera = 'Lock the camera position, lens and framing for the entire take, including the ending. Preserve the opening headroom and all visible hands and feet. Do not push in, zoom, reframe or move closer to a face.'
  const directedAction = /Show only segment/i.test(shot?.videoPrompt || "") ? undefined : shot?.motionDirection
  const physical = directedAction !== undefined
    ? oneLine(withoutSpeech(directedAction, spoken))
    : shotAction(shot?.videoPrompt, duration, spoken) || shotAction(shot?.compiledVideoPrompt, duration, spoken)
  if (ensemble && !physical) return {
    physical,
    camera,
    ensemble,
    action: "The featured character takes one small breath. Background participants keep their opening positions and react with small changes in gaze or expression as directed by the shot."
  }

  const hesitant = TENSION.test(performance) || /(?:…|\.{3})/u.test(ending) || REFLECTIVE_DIALOGUE.test(ending)
  const questioning = /[?？]$/u.test(ending)
  const wristDetail = /\b(?:bracelet|wristband|wristwatch)\b|팔찌|손목시계/i.test(shot?.propFocus || "")
  const motion = peak || hesitant ? "The featured character takes one small, visible breath."
    : wristDetail ? "The featured character makes a small finger movement at the wrist already in view."
    : questioning ? "The featured character lifts their brows slightly."
    : WARMTH.test(performance) ? "The featured character lets their eyes soften."
    : "The featured character blinks once and holds their gaze."
  const settle = peak || hesitant ? "Toward the end, they briefly lower their gaze, then return it to its opening target."
    : wristDetail ? "Toward the end, they lift their eyes slightly."
    : "Toward the end, their shoulders relax slightly."
  const backgroundReaction = (shot?.subjectIds?.length ?? 0) > 2
    ? 'People uninvolved in the action stay at their opening positions and react subtly.'
    : ''
  const action = [physical || motion, backgroundReaction, duration >= 5 && !physical ? settle : ""].filter(Boolean).join(" ")
  return { camera, ensemble, physical, action }
}

function futurePropDirection(shot?: Shot) {
  const props = notIntroducedProps(shot)
  return props.length ? `Keep these props absent until an explicit first appearance in this shot: ${props.join(', ')}. If no first appearance is specified in the action, keep them out for the whole shot.` : ''
}

const FRAME_CONTINUITY = "Keep the same faces, hair, clothing, lighting and background as in the opening frame. Keep each person and prop unique. Do not add anyone or anything absent from the opening frame."

export function ltxShotPrompt(shot: Shot, speakerVoice?: string, duration = shot.duration) {
  const mode = effectiveShotAudioMode(shot)
  const lines = spokenLines(shot.voiceover || '')
  const spoken = lines.map(({ words }) => words)
  const { action, camera, ensemble, physical } = ltxMotion(shot, duration, spoken)
  const props = physical
    ? "Keep all props in their opening state except for changes specified in the action or prop continuity."
    : ensemble
    ? "Keep existing props in their opening positions and with their opening owners."
    : shot.propState
      ? `Prop continuity: ${oneLine(shot.propState)}. Retain the opening ownership and placement until the indicated action transfers the prop.`
      : "Keep prop ownership as in the opening frame. Any worn accessory stays on the same person and body position seen in the opening frame."
  const gaze = shot.eyeline && (shot.cameraSide || shot.screenSide || shot.foreground)
    ? `Keep eyes away from the lens and follow these eyelines: ${oneLine(shot.eyeline)}.`
    : ""
  const performance = ltxFacialPerformance(shot)
  const motion = [`${camera} In ${duration} seconds, show only this action: ${action} ${FRAME_CONTINUITY}`, props, physical && shot.propState && `Prop continuity: ${oneLine(shot.propState)}.`, futurePropDirection(shot), gaze, performance].filter(Boolean).join(' ')
  const environmentalSound = oneLine(withoutSpeech(shot.audioDescription, spoken))
  const ambience = environmentalSound
    ? `Environmental sound: ${environmentalSound}`
    : 'Use natural environmental sound.'
  if (!isVideoVoiceMode(mode) || !lines.length) {
    return `${motion} ${ambience} Keep mouths at rest, with no speaking or lip-sync. Use no speech, ambient sound only.`
  }
  const delivery = oneLine(speakerVoice || shot.speakerHint) || 'Use a natural, clear conversational tone.'
  const dialogue = lines.map(({ speaker, words }) => {
    const language = /[가-힣]/u.test(words) ? ' in Korean' : ' in the original language'
    if (mode === 'h3-voiceover') return `An off-screen narrator says${language}: "${words}".`
    return `${speaker || 'The character'} says${language}: "${words}".`
  }).join(' ')
  const mouth = mode === 'h3-voiceover' ? 'The visible characters keep their mouths at rest.'
    : 'Synchronize only the speaking character’s mouth to each line.'
  return `${motion} ${dialogue} ${mouth} Voice direction: ${delivery} ${ambience} Keep any background music subtle and below the dialogue.`
}


export function ltxLipSyncSpeaker(subject?: Subject, name?: string, propNames?: string[]) {
  const appearance = oneLine(subject && baseAppearance(subject, propNames).description).split(/[.!?。！？](?:\s|$)|[;；]/u)
    .map((detail) => detail.trim())
    .filter((detail) => detail && !/(?:\b(?:beat|silent|silence|speech|speaks?|speaking|dialogue|mouth|lips?|talks?|talking|quiet|mute|still|motionless|camera|shot)\b|침묵|말없이|입을|대사|카메라|샷)/i.test(detail))
    .join(', ').trim().slice(0, 160)
  const identity = oneLine(subject?.name ?? name).replace(/[^\p{L}\p{N} .'-]/gu, '').trim().slice(0, 32)
  return identity ? `The speaker named ${identity}${appearance ? ` (${appearance})` : ''}` : 'The featured speaker'
}

function ltxFacialPerformance(shot?: Shot) {
  const performance = oneLine(shot?.performanceDirection)
  return performance ? `Facial performance: ${performance.replace(/[.。]+$/u, "")}. Preserve the intended emotion.` : ""
}

export function ltxLipSyncPrompt(speaker: string, focusedFrame: boolean, shot?: Shot, duration = shot?.duration ?? 5) {
  const spoken = spokenLines(shot?.voiceover || "").map(({ words }) => words)
  const { action, camera, ensemble, physical } = ltxMotion(shot, duration, spoken)
  const performance = ltxFacialPerformance(shot)
  const directed = shot && (shot.cameraSide || shot.screenSide || shot.foreground || ensemble)
  const target = !directed && focusedFrame ? `${speaker}, centered in a medium close-up,` : speaker
  const gaze = directed
    ? `Keep eyes away from the lens. ${shot.eyeline ? `Follow the shot eyelines: ${oneLine(shot.eyeline)}.` : "Keep the gaze established by the opening frame."}`
    : "Keep the gaze established by the opening frame."
  return [`${target} speaks naturally in sync with the input audio. Keep the mouth clearly visible in one continuous take.`,
    gaze, camera, `In ${duration} seconds, show only this action: ${action}`,
    "Keep the mouth at rest during silence.", FRAME_CONTINUITY,
    physical && shot?.propState && `Prop continuity: ${oneLine(shot.propState)}.`,
    ensemble && !physical && "Keep existing props in their opening positions and with their opening owners.", futurePropDirection(shot), performance].filter(Boolean).join(" ")
}

export function ltxLipSyncFramePrompt(speaker: string, scene?: string) {
  const location = oneLine(scene).slice(0, 100)
  return [`A cinematic close-up to upper-body portrait of one person. ${speaker} is centered at eye level, facing the camera straight on or at a three-quarter angle. Keep the face large, sharp and evenly lit, with the entire mouth visible.`,
    location && `Set the portrait in ${location}, with the background softly out of focus.`,
    'Preserve the character’s appearance and wardrobe from the character reference. Keep other people outside the frame.']
    .filter(Boolean).join(' ')
}
