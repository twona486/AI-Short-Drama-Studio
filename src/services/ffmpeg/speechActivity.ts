export interface SpeechInterval { start: number; end: number }

/** joinLipSyncWavs has already validated the canonical 24 kHz mono PCM header. */
export function speechActivityFromWav(wav: ArrayBuffer) {
  const view = new DataView(wav)
  const samples = new Float32Array((wav.byteLength - 44) / 2)
  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(44 + i * 2, true) / 32768
  return speechActivity(samples, 24_000)
}

/** Activity from the isolated dialogue track, preserving internal pauses. Never use ambient audio. */
export function speechActivity(samples: Float32Array, sampleRate: number): SpeechInterval[] {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0 || !samples.length) return []
  const frame = Math.max(1, Math.round(sampleRate * 0.02))
  const energy: number[] = []
  for (let i = 0; i < samples.length; i += frame) {
    let sum = 0
    const stop = Math.min(samples.length, i + frame)
    for (let j = i; j < stop; j++) sum += samples[j] * samples[j]
    energy.push(Math.sqrt(sum / (stop - i)))
  }
  const peak = energy.reduce((peak, value) => Math.max(peak, value), 0)
  const threshold = Math.max(0.008, peak * 0.08)
  const ranges: SpeechInterval[] = []
  energy.forEach((value, i) => {
    if (value < threshold) return
    const start = i * frame / sampleRate
    const end = Math.min(samples.length / sampleRate, (i + 1) * frame / sampleRate)
    const prior = ranges.at(-1)
    if (prior && start - prior.end <= 0.16) prior.end = end
    else ranges.push({ start, end })
  })
  return ranges
}

export function speechOnTimeline(ranges: SpeechInterval[], cursor: number, sourceIn: number, speed: number, duration: number, offset = 0) {
  return ranges.flatMap(range => {
    const start = Math.max(0, (range.start + offset - sourceIn) / speed)
    const end = Math.min(duration, (range.end + offset - sourceIn) / speed)
    return end > start ? [{ start: cursor + start, end: cursor + end }] : []
  })
}
