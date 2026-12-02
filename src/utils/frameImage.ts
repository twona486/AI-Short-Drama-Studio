import type { Asset, ID, Project } from '@/types'

// Old assets also retain the positive layout instruction used to generate them.
const panelLayout = /Create exactly four keyframe panels|Generate a color keyframe in a 2[×x]2 grid|Generate one color film storyboard panel in a|Four-view character sheet for|Four-panel anchor image for|Generate (?:one|a) .{0,50} in a (?:2|3|4)[×x]2 grid/i

export function isPanelFrameImage(id: ID | undefined, project?: Project | null, asset?: Asset): boolean {
  if (!id) return false
  if (project?.shots.some((shot) => shot.boardAssetId === id || shot.boardHistoryIds?.includes(id))) return true
  return asset?.kind === 'image' && asset.source === 'ai-generated' &&
    [asset.prompt, asset.generation?.prompt].some((prompt) => Boolean(prompt && panelLayout.test(prompt)))
}
