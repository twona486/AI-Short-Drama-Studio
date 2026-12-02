import type { Subject } from '@/types'

const portableAccessory = /\b(?:masks?|bracelets?|handheld props?)\b|가면|팔찌|面具|手链|手镯/iu

/** Keep legacy character text intact in storage and exclude story objects from identity directions. */
export function baseAppearance(subject: Subject, propNames: string[] = []): Subject {
  if (subject.kind === 'other' || subject.kind === 'animal') return subject
  const names = propNames.map(name => name.trim().toLowerCase()).filter(Boolean)
  const hasProp = (text: string) => portableAccessory.test(text) || names.some(name => text.toLowerCase().includes(name))
  const clean = (value: string) => {
    if (!hasProp(value)) return value
    return value
      .split(/[,，;；、\n]+|(?<=[.!?。！？])\s+|\s+(?:and|as well as)\s+(?=(?:a |an |the )?[^,.;]*\b(?:tail|ears|horns|wings|scales)\b)|(?<=꼬리|귀|뿔|날개)와\s+/iu)
      .map(part => part.trim())
      .filter(part => part && !hasProp(part))
      .join(', ')
      .replace(/([.!?。！？]), /gu, '$1 ')
  }
  return {
    ...subject,
    description: clean(subject.description || ''),
    wardrobe: subject.wardrobe === undefined ? undefined : clean(subject.wardrobe)
  }
}
