import { callLLM } from './client'
import { parseJsonRobust } from '@/utils/jsonRepair'

const FIELDS = ['visualPrompt', 'videoPrompt', 'compiledVideoPrompt', 'motionDirection', 'largeMotionEndState',
  'blocking', 'eyeline', 'screenSide', 'foreground', 'performanceDirection', 'propState', 'continuity'] as const
const GENERIC = /^(?:The|This|That|Camera|Shot|Beat|Girl|Boy|Woman|Man|Person|Speaker|Character|Figure|Left|Right|Foreground|Background)$/

/** Only actor-like proper-name occurrences are offered for identity resolution. */
export function castAliasCandidates(shots: object[], names: string[]) {
  const text = shots.flatMap(shot => FIELDS.map(field => String((shot as Record<string, unknown>)[field] || ''))).join('\n')
  const matches = [...text.matchAll(/\b([A-Z][a-z]{2,24})(?=['’]s\b|\s+(?:stands?|looks?|walks?|runs?|holds?|turns?|remains?|keeps?|takes?|reaches?|moves?|faces?)\b)|\b(?:on|of|toward|towards|behind|from|to|with)\s+([A-Z][a-z]{2,24})\b/g)]
  const candidates = [...new Set(matches.map(match => match[1] || match[2]))]
    .filter(name => !GENERIC.test(name) && !names.includes(name)).slice(0, 24)
  return candidates.map(alias => ({ alias, contexts: matches.filter(match => (match[1] || match[2]) === alias).slice(0, 2)
    .map(match => text.slice(Math.max(0, match.index! - 60), match.index! + 140)) }))
}

export function applyCastAliases<T extends object>(shots: T[], names: string[], candidates: string[], mappings: unknown): T[] {
  if (!Array.isArray(mappings)) return shots
  const accepted = mappings.filter(row => row && candidates.includes(row.alias) && names.includes(row.sourceName) &&
    !names.includes(row.alias) && mappings.filter(other => other?.alias === row.alias && other?.sourceName !== row.sourceName).length === 0)
  return shots.map(shot => {
    const next = { ...shot } as T & Record<string, unknown>
    for (const field of FIELDS) {
      if (typeof next[field] !== 'string') continue
      let text = next[field] as string
      for (const row of accepted) text = text.replace(new RegExp(`\\b${row.alias}\\b`, 'g'), () => row.sourceName)
      ;(next as Record<string, unknown>)[field] = text
    }
    return next
  })
}

/** Resolve spellings against source identities; never guess a replacement by edit distance. */
export async function canonicalizeCastIdentity<T extends object>(shots: T[], subjects: { name: string; description?: string; role?: string }[], model: string, signal?: AbortSignal) {
  const names = subjects.map(subject => subject.name)
  const candidates = castAliasCandidates(shots, names)
  if (!candidates.length) return shots
  const response = await callLLM({ model, temperature: 0, maxTokens: 600, signal,
    messages: [
      { role: 'system', content: 'Resolve ONLY alternate spellings or transliterations of the supplied screenplay cast. The source names and identities are authoritative. Map a candidate only when its actor contexts identify exactly one existing cast member. Never map camera terms, adjectives, props, generic roles, or ambiguous/new people. Do not rewrite scenes or dialogue. Return JSON only: {"aliases":[{"alias":"candidate exactly","sourceName":"exact supplied name"}]}. Return [] in aliases if none are certain.' },
      { role: 'user', content: JSON.stringify({ cast: subjects.map(subject => ({ name: subject.name, identity: [subject.description, subject.role].filter(Boolean).join(' ').slice(0, 400) })), candidates }) }
    ] })
  const raw = parseJsonRobust(response.content)
  return applyCastAliases(shots, names, candidates.map(row => row.alias), raw.aliases)
}
