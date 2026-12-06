import type { ID, Project, Scene, Shot } from "@/types"
import { baseAppearance } from './baseAppearance'
import { openingFrameCast, resolveOpeningRoles } from './consistency'

export function activeSceneMasterId(scene?: Scene) {
  return scene?.useMasterFrame === true ? scene.masterFrameAssetId : undefined
}

export function openingExpression(shot: Shot) {
  const direction = shot.performanceDirection?.trim()
  return direction
    ? `Opening facial performance: show the initial expressions in this direction: ${direction}. Use character references only for identity. Match the shot’s expression even if a reference shows a smile or another emotion.`
    : "Use identity references for facial structure only. Derive expressions from this shot’s action and emotional context. Do not copy a smile or expression from a reference."
}

/** With an explicit cast, a prose mention of a crowd must not override the roster. */
export function openingCompositionText(shot: Shot, text?: string): string {
  if (!text || !shot.openingRoles) return text || ""
  return text.split(/(?<=[.!?。！？])\s+/u)
    .filter(sentence => !/\b(?:crowds?|processions?|passersby|extras)\b|군중|행렬|人群|队伍/iu.test(sentence))
    .join(" ")
}

export function openingDirection(shot: Shot, useRoles = false): string {
  if (!shot.cameraSide && !shot.screenSide && !shot.foreground && !shot.propState) return ''
  const blocking = openingCompositionText(shot, shot.blocking)
  const eyeline = openingCompositionText(shot, shot.eyeline)
  return [
    !useRoles && blocking && `Opening positions: ${blocking}.`,
    !shot.openingProps && shot.propState && `Opening props: use only the opening owner and placement from these notes. Apply later handoffs only after the opening frame: ${shot.propState}. Ignore handheld items or temporary accessories in character and scene reference images. Add only props visible at the opening with their named owner. Items outside the frame stay out, with no duplicates or transfers yet.`,
    eyeline && `Eyelines: ${eyeline}.`,
    !useRoles && shot.screenSide && `Screen positions: ${shot.screenSide}. Keep the established left and right.`,
    !eyeline && 'Direct each visible face toward the specified partner or object within the scene, with eyes away from the lens.',
    shot.cameraSide === 'reverse' && 'Use the reverse scene reference for the actual background and viewing direction. Keep its distinct landmarks behind the subject instead of reusing the establishing view or mirroring it.',
    shot.cameraSide === 'forward' && 'Use the forward scene reference for the background landmarks and their relative positions.',
    !useRoles && shot.foreground && `Foreground: ${shot.foreground}.`,
    shot.foreground && /shoulder|back of (?:the |their )?head|어깨|뒷머리|肩|后脑/i.test(shot.foreground) &&
      !/wide|establishing|insert/i.test(shot.shotSize || '') &&
      'In an over-the-shoulder composition keep the near partner as a softly blurred, cropped shoulder or back of head, with the main face clear.',
    /close.up|over.the.shoulder/i.test(shot.shotSize || '') &&
      'Use shallow depth of field. Keep the in-focus face or detail sharp and show background landmarks as soft shapes outside the focus plane.',
    /wide|establishing/i.test(shot.shotSize || '') &&
      'Use a wider field of view and keep enough depth of field to read the distant landmarks, open space and depth behind the cast.'
  ].filter(Boolean).join(' ')
}

export function notIntroducedProps(shot?: Shot) {
  return shot?.openingProps?.filter(prop => prop.notIntroduced).map(prop => prop.name) ?? []
}

/** Preserve explicit whole-shot directions from the still description in both generation stages. */
export function wholeShotDirection(shot: Shot) {
  const instructions = shot.visualPrompt?.split(/\n|(?<=[.!?。！？])\s+/u)
    .filter(line => /\b(?:throughout (?:this|the) (?:shot|take)|for the entire (?:shot|take)|in every frame)\b|샷 내내|컷 내내|全程|镜头始终/i.test(line))
  return instructions?.length ? `These directions apply from the first frame through the last, overriding conflicting staging notes: ${instructions.join(' ')}` : ''
}

export function precedingShotState(shot: Shot, project: Project) {
  const previous = project.shots?.filter(item => item.index < shot.index)
    .sort((a, b) => b.index - a.index)[0]
  if (!shot.sceneId || !previous || previous.sceneId !== shot.sceneId) return ''
  const ending = previous.largeMotionEndState || previous.continuity?.split(/→|->/).at(-1)
  if (!ending && !previous.propState) return ''
  return [ending && `At the preceding cut: ${ending.trim()}`,
    previous.propState && `Previous prop history: ${previous.propState}`,
    'Start from the resulting positions and ownership. Do not replay the preceding action.'
  ].filter(Boolean).join(' ')
}

export function openingCastDirection(shot: Shot, project: Project, references: ID[] = []) {
  const roles = resolveOpeningRoles(shot, project.subjects ?? [])
  const cast = openingFrameCast(shot, project)
  if (!cast.length && !roles && !shot.openingProps) return ""
  const grouped = cast.length > 2
  const blocking = openingCompositionText(shot, shot.blocking)
  const roleLabel = (id?: ID) => {
    const index = cast.findIndex(person => person.id === id)
    return index < 0 ? '' : `Character ${String.fromCharCode(65 + index)}`
  }
  const propNames = [...(project.props ?? []), ...(shot.openingProps ?? [])].map(prop => prop.name)
  const people = cast.map(person => {
    const { wardrobe, description } = baseAppearance(person, propNames)
    const character = roleLabel(person.id)
    const image = person.designSheetAssetId ? references.indexOf(person.designSheetAssetId) : -1
    const side = person.id === roles?.left?.id ? 'screen left' : person.id === roles?.right?.id ? 'screen right' : ''
    const focus = person.id === roles?.focus?.id ? 'the featured face in sharp focus'
      : person.id === roles?.foreground?.id ? (grouped ? 'the near foreground character' : 'the blurred foreground shoulder and back of head only')
      : shot.openingRoles && roles?.left && roles.right && !side ? 'one individual in the background only' : ''
    return [
      `${character} is ${person.name}`,
      image >= 0 && `use identity Image ${image + 1} exclusively for ${character}`,
      side, focus,
      wardrobe && `fixed outfit: ${wardrobe}`,
      description && `fixed appearance: ${description}. Preserve permanent anatomy even if it is outside the identity reference’s crop. Show these features where the shot framing allows`
    ].filter(Boolean).join(', ') + '.'
  })
  const props = shot.openingProps?.filter(prop => prop.visible !== false && !prop.notIntroduced).map(prop => {
    const owner = (project.subjects ?? []).find(person => person.id === prop.ownerId) ??
      (prop.ownerId && prop.ownerId === shot.openingRoles?.leftId ? roles?.left :
        prop.ownerId && prop.ownerId === shot.openingRoles?.rightId ? roles?.right : undefined)
    return `${prop.name}: ${owner ? (roleLabel(owner.id) || owner.name) + ', ' : ''}${prop.placement}`
  }).join('. ')
  const futureProps = notIntroducedProps(shot)
  return [
    cast.length && `Cast limit: exactly ${cast.length} specified characters. Keep every listed person visibly in frame, including any background participant. An assigned foreground shoulder counts as that character. No extra people, no crowd, no duplicated character. Never swap faces, bodies, clothes or sides.`,
    ...people,
    precedingShotState(shot, project),
    grouped && blocking && `Group positions: ${blocking}. Compose each person at their specified depth without obscuring the additional participants.`,
    shot.openingRoles && roles?.left && roles.right && !roles.foreground &&
      `${roleLabel(roles.left.id)} stays on the left and ${roleLabel(roles.right.id)} stays on the right. Follow the specified body orientations and eyelines. Any other named character stays behind that pair. Leave the rest of the background empty.`,
    !grouped && roles?.focus && roles.foreground && `Focus on ${roleLabel(roles.focus.id)} looking at ${roleLabel(roles.foreground.id)}, the near foreground partner. Only ${roleLabel(roles.focus.id)} has a clearly visible face. Keep the foreground partner's face out of view and both gazes off the lens.`,
    futureProps.length && 'Show only the listed opening inventory, even if references include additional objects.',
    shot.openingProps && `Opening prop inventory is authoritative: ${props || 'empty hands and no visible story props'}. Ignore props and temporary accessories in identity and scene references. Never add, duplicate or transfer a prop in this opening image.`,
    wholeShotDirection(shot)
  ].filter(Boolean).join('\n')
}

export function sceneMasterEditPrompt(shot: Shot, references: string[] = [], speakerPrompt?: string, cast: string[] = [], castDirection?: string, useRoles = false): string {
  const stored = shot.startFramePrompt?.trim()
  // Older projects saved the generated reference roster alongside the opening description.
  const custom = stored?.match(/^Opening state:\s*(.+)$/m)?.[1] || stored
  const framing = [shot.shotSize, shot.angle].filter(Boolean).join(", ")
  return [
    "Edit Image 1 into one opening still for this shot. Preserve the same location, spatial layout, lighting and background from Image 1. Use the assigned character references for facial identity and base wardrobe. Reframe for the requested camera angle.",
    !speakerPrompt && cast.length && `On-screen cast (${cast.length}): ${cast.join(", ")}. ${shot.foreground
      ? 'Allow the designated foreground partner at the edge of the frame. Remove people unassigned to this shot.'
      : 'Show only this cast. Remove the other characters from Image 1.'}`,
    !speakerPrompt && framing && `Framing: ${framing}.`,
    castDirection,
    speakerPrompt || openingCompositionText(shot, custom || (!useRoles ? shot.visualPrompt?.split(/\n\s*(?:Cast|등장|出场)\s*[:：]/i)[0] : undefined)),
    openingDirection(shot, useRoles) || (!speakerPrompt && openingCompositionText(shot, shot.blocking)),
    openingExpression(shot),
    !speakerPrompt && !shot.propState && !shot.openingProps && shot.propFocus && !/^(?:none|없음|无)$/i.test(shot.propFocus.trim()) && `Prop focus: ${shot.propFocus}.`,
    references.map((label, index) => `Image ${index + 2}: ${label}.`).join(" "),
    "Use the shot description to determine the opening pose, expression, clothing changes, props and who has them. Remove masks, held items and other temporary details inherited from Image 1 unless they belong in this shot. Avoid duplicating props. Output one frame without panels."
  ].filter(Boolean).join(" ")
}
