import type { Shot } from "@/types"

export function sceneMasterEditPrompt(shot: Shot, references: string[] = [], speakerPrompt?: string, cast: string[] = []): string {
  const stored = shot.startFramePrompt?.trim()
  // Older projects saved the generated reference roster alongside the opening description.
  const custom = stored?.match(/^Opening state:\s*(.+)$/m)?.[1] || stored
  const framing = [shot.shotSize, shot.angle].filter(Boolean).join(", ")
  return [
    "Edit Image 1 into one opening still for this shot. Preserve the same location, spatial layout, lighting, faces and outfits. Reframe for the requested camera angle and crop out people outside the shot.",
    !speakerPrompt && cast.length && `On-screen cast (${cast.length}): ${cast.join(", ")}. Show only this cast. Remove the other characters from Image 1.`,
    !speakerPrompt && framing && `Framing: ${framing}.`,
    speakerPrompt || custom || shot.visualPrompt?.split(/\n\s*(?:Cast|등장|出场)\s*[:：]/i)[0],
    !speakerPrompt && shot.blocking && `Opening positions: ${shot.blocking}.`,
    !speakerPrompt && shot.propFocus && !/^(?:none|없음|无)$/i.test(shot.propFocus.trim()) && `Prop focus: ${shot.propFocus}.`,
    references.map((label, index) => `Image ${index + 2}: ${label}.`).join(" "),
    "Show only the requested opening pose and props, without duplicates. Output one frame without panels."
  ].filter(Boolean).join(" ")
}
