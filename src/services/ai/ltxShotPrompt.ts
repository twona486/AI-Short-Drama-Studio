import type { Shot, Subject } from '@/types'
import { effectiveShotAudioMode, isVideoVoiceMode } from '@/utils/shot'
import { baseAppearance } from '@/utils/baseAppearance'
import { spokenTextOnly } from './dialogue'

const SPEECH_DIRECTION = /\b(?:says?|speaks?|speaking|spoken|talks?|talking|asks?|replies|whispers?|shouts?|utters?|dialogue|narrat\w*|voice[- ]?over|lip[- ]?sync)\b|말한다|말해요|말하며|대사|내레이션/i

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

function withoutSpeech(text: string | undefined, spoken: string[]) {
  let cleaned = (text || '').replace(/<d(?:\s[^>]*)?>[\s\S]*?<\/d\s*>/gi, '')
  for (const words of spoken) cleaned = cleaned.replaceAll(words, '')
  return cleaned
    .split(/\r?\n|(?<=[.!?。！？])\s+(?=[A-Z가-힣])/u)
    .filter((sentence) => !SPEECH_DIRECTION.test(sentence))
    .join(' ')
}

export function ltxShotSpeechTooFast(shot: Shot | undefined, seconds: number) {
  if (!shot || seconds <= 0 || !isVideoVoiceMode(effectiveShotAudioMode(shot))) return false
  const syllables = spokenLines(shot.voiceover || '').reduce((count, line) =>
    count + (line.words.match(/[\p{L}\p{N}]/gu)?.length || 0), 0)
  return syllables > seconds * 5
}

const BEAT = /(?:\bBeat\s+\d+\s*\()?\b(\d+(?:\.\d+)?)\s*s?\s*[-–—~]\s*(\d+(?:\.\d+)?)s\)?\s*:/gi

function firstAction(text: string) {
  return oneLine(text.split(/\r?\n|(?<=[.!?。！？])\s+/u).find(sentence =>
    sentence.trim() && !/^(?:the camera\b|camera\b|locked-off camera\b|.*\bcamera framing\b)/i.test(sentence.trim())))
}

function shotAction(prompt: string | undefined, duration: number, spoken: string[]) {
  const source = prompt || ""
  const segment = source.match(/Show only segment (\d+) of (\d+)/i)
  const clean = source.split(/(?:^|\n)\s*(?:Cast|Transition|등장|장면 전환|出场|转场)\s*[:：]|Show only segment|Match stable appearance to each reference/i)[0]
  const beats = [...clean.matchAll(BEAT)]
  if (!beats.length) return segment ? "" : firstAction(withoutSpeech(clean, spoken))
  const end = Number(beats.at(-1)?.[2])
  const start = segment ? end * (Number(segment[1]) - 1) / Number(segment[2]) : 0
  const stop = segment ? end * Number(segment[1]) / Number(segment[2]) : duration
  const index = beats.findIndex(beat => Number(beat[1]) < stop && Number(beat[2]) > start)
  if (index < 0) return ""
  const beat = beats[index]
  return firstAction(withoutSpeech(clean.slice(beat.index! + beat[0].length, beats[index + 1]?.index), spoken))
}

function ltxCameraDirection(movement: Shot['cameraMovement']) {
  if (!movement || movement === "static") return "Keep the camera nearly still, with only subtle natural drift."
  if (movement === "push") return "Use one very slow, subtle push-in across the shot."
  return `Use one continuous camera move (${movement}) within this shot.`
}

export function ltxShotPrompt(shot: Shot, speakerVoice?: string, duration = shot.duration) {
  const mode = effectiveShotAudioMode(shot)
  const lines = spokenLines(shot.voiceover || '')
  const spoken = lines.map(({ words }) => words)
  const action = shotAction(shot.videoPrompt, duration, spoken) ||
    shotAction(shot.compiledVideoPrompt, duration, spoken) || "Hold the opening pose with subtle natural motion."
  const camera = ltxCameraDirection(shot.cameraMovement)
  const props = shot.propState
    ? `Prop continuity: ${oneLine(shot.propState)}. Retain the opening ownership and placement until the indicated action transfers the prop.`
    : "Keep prop ownership as in the opening frame. Any worn accessory stays on the same person and body position seen in the opening frame."
  const gaze = shot.eyeline && (shot.cameraSide || shot.screenSide || shot.foreground)
    ? `Keep eyes away from the lens and follow these eyelines: ${oneLine(shot.eyeline)}.`
    : ""
  const performance = ltxFacialPerformance(shot)
  const motion = [`${camera} In ${duration} seconds, show only this action: ${action} Keep the same faces, hair, clothing, lighting and background as in the opening frame. Keep each person and prop unique.`, props, gaze, performance].filter(Boolean).join(' ')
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
  return performance ? `Facial performance: ${performance}. Preserve the intended emotion while animating the mouth.` : ""
}

export function ltxLipSyncPrompt(speaker: string, focusedFrame: boolean, shot?: Shot) {
  const performance = ltxFacialPerformance(shot)
  const reaction = 'After the last word, hold the expression briefly with natural breathing and a small reaction.'
  if (shot && (shot.cameraSide || shot.screenSide || shot.foreground)) {
    const gaze = shot.eyeline ? `Follow the shot eyelines: ${oneLine(shot.eyeline)}.` : 'Keep the gaze established by the opening frame.'
    return `${speaker} speaks naturally with eyes away from the lens. ${gaze} Keep the mouth clearly visible in one continuous take. ${ltxCameraDirection(shot.cameraMovement)} ${reaction}${performance ? ` ${performance}` : ''}`
  }
  // A2V uses the input audio for timing and the first frame for appearance.
  const target = focusedFrame ? `${speaker}, centered in a medium close-up,` : speaker
  return `${target} looks at the camera and speaks naturally. Keep the mouth clearly visible in a steady, continuous take. ${reaction}${performance ? ` ${performance}` : ''}`
}

export function ltxLipSyncFramePrompt(speaker: string, scene?: string) {
  const location = oneLine(scene).slice(0, 100)
  return [`A cinematic close-up to upper-body portrait of one person. ${speaker} is centered at eye level, facing the camera straight on or at a three-quarter angle. Keep the face large, sharp and evenly lit, with the entire mouth visible.`,
    location && `Set the portrait in ${location}, with the background softly out of focus.`,
    'Preserve the character’s appearance and wardrobe from the character reference. Keep other people outside the frame.']
    .filter(Boolean).join(' ')
}
