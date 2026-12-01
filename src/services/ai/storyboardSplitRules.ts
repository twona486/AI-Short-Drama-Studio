import type { VideoCutProfile } from './capabilities/video'

export const SPLIT_RULES = {
  sequence: {
    budget: 'Combine continuous action and dialogue in the same setting where possible.',
    reaction: 'Combine nearby reactions and movement into a dialogue shot when appropriate.',
    excerpt: 'Keep continuous action by the same cast in one location together when it fits the model limit.',
    repair: 'Keep 2–4 consecutive short lines of one intent together in a 7–10-second shot where possible. Reserve a single line for short reactions or transitions. Do not exceed duration*4 characters.',
    merge: 'If needed, combine adjacent shots in the same location with the same cast and use camera movement and blocking rather than cuts.'
  },
  coverage: `CUTTING GRAMMAR (single take; one camera setup per shot)
Use one continuous camera setup per shot, with no internal cuts or framing changes.
Open a new location or time jump with a wide establishing shot, except when the source opens on a detail.
Establish a dialogue axis and each partner's screen side in the first two-shot. Keep their screen sides and complementary eyelines across the exchange, even in singles. Re-establish the geography in a wider shot before an intentional axis crossing motivated by the script.
Use shot/reverse-shot for dialogue. Alternate the focused person, keeping the other person's soft shoulder or back of head at the near edge of over-the-shoulder close-ups. Include that partner by source name in subjectNames. The actors look at their partner or a specified object within the scene, never at the lens.
Set cameraSide to forward for the establishing background and one dialogue direction, and reverse for the opposing view along the same dialogue axis. Use different background landmarks and avoid consecutive shots with the same setup. Use a two-shot for touch, handoffs, or when distance matters.
Give meaningful silent listener reactions their own coverage and leave lines empty for these shots. Use current location headings for sceneName, even when a landmark from another scene appears in the distance. Use near-still camera for most shots and reserve a very slow push-in for an emotional peak.
Carry prop ownership and placement across cuts. For a transfer, record the opening owner, when the transfer happens, and the resulting owner. Describe only script-established props.
Assign one speaker turn per shot. Keep consecutive lines of the same turn together when they fit. Use an insert for significant props and a separate close-up for a stated silent reaction.
Vary framing and angle: wide, medium, over-the-shoulder, reverse angle, close-up, insert. Avoid repeating identical framing and angle more than twice consecutively.
Use the shortest allowed shot duration that fits speech at its natural pace and gives the action time to read.
Use tts for explicitly off-screen or masked speakers, h3-dialogue for visible speech when the connection supports it, and none for silent shots.`
}

export function coverageRules(profile: VideoCutProfile) {
  return `${SPLIT_RULES.coverage}\nAllowed durations: ${profile.durations.join(', ')} seconds. Never exceed ${profile.max} seconds in a shot.`
}
