import { dialogueLedger } from '@/utils/dialogueVerbatim'

export function screenplayActions(excerpt: string, names: string[]) {
  const source = excerpt.split(/\r?\n/)
  const dialogue = dialogueLedger(excerpt, names)
  const excluded = new Set(dialogue.flatMap(line => Array.from({ length: (line.endIndex ?? line.sourceIndex) - line.sourceIndex + 1 }, (_, i) => line.sourceIndex + i)))
  const firstScene = source.findIndex(line => /^#+\s*(?:\d|장면|scene)/i.test(line))
  return source.flatMap((line, index) => {
    const text = line.trim()
    if (excluded.has(index) || index < firstScene || !text || /^(?:#|---|\(끝\)|음악\s*:|제목\s*:|장소\s*:|시대|등장인물|- )/.test(text)) return []
    return [{ text }]
  }).map((action, index) => ({ id: `A${index + 1}`, text: action.text }))
}

export function castContract(subjects: { name?: unknown; description?: unknown; role?: unknown }[]) {
  return 'Identity contract: use the exact source names below in every generation field, never transliterate or rename them. Use names instead of gendered pronouns to avoid changing a person’s gender. Preserve the stated identity and gender; leave unspecified gender unspecified.\n' +
    JSON.stringify(subjects.map(subject => ({ name: subject.name, description: subject.description, role: subject.role })))
}

export function missingActionIds(shots: Record<string, unknown>[], actions: { id: string }[]) {
  const assigned = new Set(shots.flatMap(shot => Array.isArray(shot.sourceActionIds) ? shot.sourceActionIds : []))
  return actions.filter(action => !assigned.has(action.id)).map(action => action.id)
}

export function applyActionRepairs(shots: Record<string, unknown>[], actions: { id: string }[], updates: unknown) {
  if (!Array.isArray(updates)) return shots
  const known = new Set(actions.map(action => action.id))
  return shots.map((shot, index) => {
    const patch = updates.find(patch => patch?.index === index)
    if (!patch || typeof patch.motionDirection !== 'string' || !patch.motionDirection.trim() ||
        typeof patch.videoPrompt !== 'string' || !patch.videoPrompt.trim() || !Array.isArray(patch.sourceActionIds) ||
        patch.sourceActionIds.some((id: unknown) => !known.has(String(id)))) return shot
    return { ...shot, sourceActionIds: [...new Set([...(Array.isArray(shot.sourceActionIds) ? shot.sourceActionIds : []), ...patch.sourceActionIds])],
      motionDirection: patch.motionDirection.trim(), videoPrompt: patch.videoPrompt.trim() }
  })
}
