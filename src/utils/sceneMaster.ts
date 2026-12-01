import type { Scene, Shot } from "@/types"

export function activeSceneMasterId(scene?: Scene) {
  return scene?.useMasterFrame === true ? scene.masterFrameAssetId : undefined
}

export function openingDirection(shot: Shot): string {
  if (!shot.cameraSide && !shot.screenSide && !shot.foreground && !shot.propState) return ''
  return [
    shot.blocking && `Opening positions: ${shot.blocking}.`,
    shot.propState && `Opening props: use only the opening owner and placement from these notes. Apply later handoffs only after the opening frame: ${shot.propState}.`,
    shot.eyeline && `Eyelines: ${shot.eyeline}.`,
    shot.screenSide && `Screen positions: ${shot.screenSide}. Keep the established left and right.`,
    'Direct each visible face toward the specified partner or object within the scene, with eyes away from the lens.',
    shot.foreground && `Keep the foreground partner visible only as a softly blurred, cropped shoulder or back of head at the indicated edge: ${shot.foreground}. Keep the main subject sharp with shallow depth of field.`,
    !shot.foreground && /close.up/i.test(shot.shotSize || '') && 'Use shallow depth of field with the main subject sharp and the background soft.'
  ].filter(Boolean).join(' ')
}

export function sceneMasterEditPrompt(shot: Shot, references: string[] = [], speakerPrompt?: string, cast: string[] = []): string {
  const stored = shot.startFramePrompt?.trim()
  // Older projects saved the generated reference roster alongside the opening description.
  const custom = stored?.match(/^Opening state:\s*(.+)$/m)?.[1] || stored
  const framing = [shot.shotSize, shot.angle].filter(Boolean).join(", ")
  return [
    "Edit Image 1 into one opening still for this shot. Preserve the same location, spatial layout, lighting, facial identity and base wardrobe. Reframe for the requested camera angle and crop out people outside the shot.",
    !speakerPrompt && cast.length && `On-screen cast (${cast.length}): ${cast.join(", ")}. ${shot.foreground
      ? 'Allow the designated foreground partner at the edge of the frame. Remove people unassigned to this shot.'
      : 'Show only this cast. Remove the other characters from Image 1.'}`,
    !speakerPrompt && framing && `Framing: ${framing}.`,
    speakerPrompt || custom || shot.visualPrompt?.split(/\n\s*(?:Cast|등장|出场)\s*[:：]/i)[0],
    openingDirection(shot) || (!speakerPrompt && shot.blocking && `Opening positions: ${shot.blocking}.`),
    !speakerPrompt && shot.propFocus && !/^(?:none|없음|无)$/i.test(shot.propFocus.trim()) && `Prop focus: ${shot.propFocus}.`,
    references.map((label, index) => `Image ${index + 2}: ${label}.`).join(" "),
    "Use the shot description to determine the opening pose, expression, clothing changes, props and who has them. Remove masks, held items and other temporary details inherited from Image 1 unless they belong in this shot. Avoid duplicating props. Output one frame without panels."
  ].filter(Boolean).join(" ")
}
