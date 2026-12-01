import type { AspectRatio } from '@/types'

export function finalExportSize(aspect: AspectRatio, scale = 1.5) {
  const sizes = {
    '16:9': [1280, 720],
    '9:16': [720, 1280],
    '1:1': [720, 720],
    '4:3': [960, 720],
    '21:9': [1280, 1280 * 9 / 21]
  }
  const [width, height] = sizes[aspect]
  return { width: Math.round(width * scale / 2) * 2, height: Math.round(height * scale / 2) * 2 }
}
