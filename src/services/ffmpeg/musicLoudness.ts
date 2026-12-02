import type { ExportFFmpeg } from './nativeExport'

// 40% is about -8 dB. A track normalized to -23 LUFS plays at about -31 LUFS.
export const DEFAULT_MUSIC_VOLUME = 0.4
export const MUSIC_TARGET_LUFS = -23

export function musicLoudnessGain(summary: string) {
  const value = summary.match(/Integrated loudness:\s*I:\s*(-?\d+(?:\.\d+)?) LUFS/)?.[1]
  const lufs = value === undefined ? NaN : Number(value)
  // EBU R128 reports its -70 LUFS floor when all blocks are gated out.
  if (!Number.isFinite(lufs) || lufs <= -70) return 1
  return 10 ** (Math.min(6, MUSIC_TARGET_LUFS - lufs) / 20)
}

export async function measureMusicGain(ffmpeg: ExportFFmpeg, input: string) {
  let log = ''
  const stop = ffmpeg.watchLog(message => { log = (log + '\n' + message).slice(-4096) })
  try {
    const code = await ffmpeg.exec([
      '-nostats', '-i', input, '-map', '0:a:0', '-af', 'ebur128=framelog=verbose', '-f', 'null', '-'
    ])
    if (code !== 0) throw new Error(`FFmpeg exit ${code}`)
    return musicLoudnessGain(log)
  } finally {
    stop()
  }
}
