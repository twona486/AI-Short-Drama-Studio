import { LTX_DESKTOP_MIN_AUDIO_SECONDS } from './capabilities/index'

export class LipSyncWavError extends Error {
  constructor(readonly kind: 'invalidWav' | 'noDialogue') {
    super(kind)
  }
}

const SAMPLE_RATE = 24_000
const HEADER_BYTES = 44
const BYTES_PER_SAMPLE = 2
const LTX_FPS = 24
const LTX_FRAME_STEP = 8
const SHORT_CUT_SECONDS = 5
const MAX_LEAD_SECONDS = 0.8
const REACTION_SECONDS = 0.5


/** 더빙에서 저장하는 24 kHz, 16비트 모노 PCM WAV를 읽는다. */
export function lipSyncPcm(wav: ArrayBuffer): Uint8Array {
  const data = new DataView(wav)
  if (data.byteLength <= HEADER_BYTES || data.byteLength % 2 ||
    data.getUint32(0) !== 0x52494646 || data.getUint32(4, true) !== wav.byteLength - 8 ||
    data.getUint32(8) !== 0x57415645 || data.getUint32(12) !== 0x666d7420 ||
    data.getUint32(16, true) !== 16 || data.getUint16(20, true) !== 1 ||
    data.getUint16(22, true) !== 1 || data.getUint32(24, true) !== SAMPLE_RATE ||
    data.getUint32(28, true) !== SAMPLE_RATE * BYTES_PER_SAMPLE ||
    data.getUint16(32, true) !== BYTES_PER_SAMPLE || data.getUint16(34, true) !== 16 ||
    data.getUint32(36) !== 0x64617461 || data.getUint32(40, true) !== wav.byteLength - HEADER_BYTES) {
    throw new LipSyncWavError('invalidWav')
  }
  return new Uint8Array(wav, HEADER_BYTES)
}

export function lipSyncDuration(pcm: Uint8Array) {
  return pcm.byteLength / (SAMPLE_RATE * BYTES_PER_SAMPLE)
}

export function joinLipSyncWavs(wavs: ArrayBuffer[], pacing?: { maxUploadDuration: number }) {
  if (!wavs.length) throw new LipSyncWavError('noDialogue')
  const samples = wavs.map(lipSyncPcm)
  const gap = SAMPLE_RATE * BYTES_PER_SAMPLE * 0.15
  const speechBytes = samples.reduce((sum, pcm) => sum + pcm.byteLength, 0) + gap * (samples.length - 1)
  const bytesPerFrame = SAMPLE_RATE / LTX_FPS * BYTES_PER_SAMPLE
  const minBytes = LTX_DESKTOP_MIN_AUDIO_SECONDS * SAMPLE_RATE * BYTES_PER_SAMPLE
  // LTX Desktop A2V는 8k+1 프레임으로 내린다. 다음 경계에 한 프레임 여유를 둔다.
  const speechDuration = speechBytes / (SAMPLE_RATE * BYTES_PER_SAMPLE)
  const maxBoundary = pacing
    ? Math.floor((Math.floor(pacing.maxUploadDuration * LTX_FPS) - 2) / LTX_FRAME_STEP) * LTX_FRAME_STEP + 1
    : 0
  const plannedDuration = pacing ? Math.max(SHORT_CUT_SECONDS, speechDuration + REACTION_SECONDS) : 0
  // 짧은 대사에만 앞 무음을 둔다. 업로드 상한 근처에서는 원래 대사를 우선한다.
  const leadBudget = Math.min(SHORT_CUT_SECONDS, maxBoundary / LTX_FPS) - speechDuration - REACTION_SECONDS
  const speechStart = pacing ? Math.min(MAX_LEAD_SECONDS, Math.max(0, leadBudget)) : 0
  const leadBytes = Math.floor(speechStart * SAMPLE_RATE) * BYTES_PER_SAMPLE
  const pacedFrames = Math.min(plannedDuration * LTX_FPS, maxBoundary)
  const frames = Math.max(minBytes / bytesPerFrame, (speechBytes + leadBytes) / bytesPerFrame, pacedFrames)
  const boundary = Math.ceil((frames - 1) / LTX_FRAME_STEP) * LTX_FRAME_STEP + 1
  const totalBytes = (boundary + 1) * bytesPerFrame
  const wav = new Uint8Array(HEADER_BYTES + totalBytes)
  wav.set(new Uint8Array(wavs[0], 0, HEADER_BYTES))
  const header = new DataView(wav.buffer)
  header.setUint32(4, wav.length - 8, true)
  header.setUint32(40, totalBytes, true)
  let offset = HEADER_BYTES + leadBytes
  for (const pcm of samples) {
    wav.set(pcm, offset)
    offset += pcm.byteLength + gap
  }
  return {
    wav: wav.buffer,
    duration: speechDuration,
    speechStart: leadBytes / (SAMPLE_RATE * BYTES_PER_SAMPLE),
    playbackDuration: Math.min(Math.max(plannedDuration, speechDuration), boundary / LTX_FPS),
    uploadDuration: totalBytes / (SAMPLE_RATE * BYTES_PER_SAMPLE)
  }
}
