import type { Shot } from '@/types'

export type CinemaCropShot = Pick<Shot, 'shotSize' | 'visualPrompt' | 'propFocus'>
export type FaceBounds = [top: number, bottom: number, kind?: "body"]

export const CINEMA_RATIO = 21 / 9
export const CINEMA_SAFE_FRAMING = 'Compose for the final 21:9 crop. In a taller source, reserve the upper and lower 12.5% for expendable background. Keep the crown, hair, mask, chin, visible hands and key props inside the retained area with visible margins. For full-body and wide shots, keep the entire legs, shoes and feet inside throughout the movement. For close-ups, use head-and-shoulders framing with headroom if needed. Preserve the opening shot size and camera distance in the ending frame; do not widen a medium or close shot into full-body merely to show feet. Lock the framing and margins through the ending; do not zoom or push in.'

/** Face detection cannot prove that a full body, hands or feet fit a crop. */
export function preserveCinemaFrame(shot?: CinemaCropShot, risk = false) {
  const framing = `${shot?.shotSize || ''} ${shot?.visualPrompt?.split(/[.!?\n]/, 1)[0] || ''}`
  return risk || !/\binsert\b|인서트|插入镜头/i.test(framing)
}

export function cropPosition(value: number | undefined, fallback = 0.5): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : fallback
}

export function cinemaCrop(sourceRatio: number, shot?: CinemaCropShot, faces: FaceBounds[] = []) {
  const height = sourceRatio / CINEMA_RATIO
  if (height >= 0.995) return { position: 0.5, risk: false, adjustable: false }

  const shotSize = shot?.shotSize ?? ''
  const opening = shot?.visualPrompt?.split(/[.!?\n]/, 1)[0] ?? ''
  if (/\binsert\b|인서트|插入镜头/i.test(`${shotSize} ${opening}`)) {
    return { position: 0.5, risk: false, adjustable: true }
  }
  const closeUp = /close[\s_-]*up|클로즈[\s_-]*업|特写|特寫|アップ/i.test(shotSize)
  const fallback = closeUp ? 0 : 0.5
  if (!faces.length) return { position: fallback, risk: preserveCinemaFrame(shot), adjustable: true }

  const fullBody = /wide|full[ -]?body|long shot|와이드|전신|원경|全景|远景/i.test(shotSize)
  if (fullBody && !faces.some(([, , kind]) => kind === "body")) {
    return { position: fallback, risk: true, adjustable: true }
  }

  // 얼굴 상자 위로 머리카락과 가면 높이, 아래로 턱 여백을 확보한다.
  const maskFocus = /\bmask\b|가면|面具|仮面/i.test(shot?.propFocus ?? '')
  const topMargin = maskFocus ? 0.075 : 0.025
  const hairHeight = closeUp ? 0.48 : 0.38
  const top = Math.min(...faces.map(([a, b, kind]) => kind === "body" ? Math.max(0, a - 0.01) : Math.max(0, a - (b - a) * hairHeight - topMargin)))
  // In a medium or close shot a torso already cut by the source has no visible feet to protect.
  const bottom = Math.max(...faces.map(([a, b, kind]) =>
    kind === "body" && !fullBody && b >= 0.97 ? a : Math.min(1, b + (kind === "body" ? 0.01 : 0.025))))
  const overflow = 1 - height
  const first = Math.max(0, bottom - height)
  const last = Math.min(overflow, top)
  // 모든 샘플에 머리가 들어오는 범위에서 기존 중앙 구도를 최대한 유지한다.
  const offset = first <= last ? Math.max(first, Math.min(last, overflow / 2)) : Math.max(0, top)
  return {
    position: cropPosition(offset / overflow),
    risk: first > last,
    adjustable: true,
    top,
    bottom,
    height
  }
}

export function cinemaCropRisk(result: ReturnType<typeof cinemaCrop>, position: number) {
  if (result.top === undefined || result.bottom === undefined || result.height === undefined) return result.risk
  const offset = (1 - result.height) * position
  return result.top < offset - 0.001 || result.bottom > offset + result.height + 0.001
}
