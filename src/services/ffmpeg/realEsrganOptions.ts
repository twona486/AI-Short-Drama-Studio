export const ESRGAN_BATCH_SIZE = 4

export type EsrganError = 'unsupported' | 'busy' | 'downloadFailed' | 'processingFailed' | 'cancelled'

export type EsrganReply =
  | { frames: Uint8Array[] }
  | { error: EsrganError }

export type EsrganBatch = {
  id: string
  frames: Uint8Array[]
  width: number
  height: number
}

export function supportsEsrgan(platform?: string) {
  return platform === 'darwin' || platform === 'win32'
}

export function isBelow720p(width: number, height: number) {
  const shortSide = Math.min(width, height)
  const longSide = Math.max(width, height)
  // LTX Desktop의 720p 파일은 모델 정렬 단위 때문에 1280×704로 저장되기도 한다.
  if (shortSide === 704 && longSide === 1280) return false
  return shortSide < 720
}
