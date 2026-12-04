import type { Script } from '@/types'
import { looksLikeUserPlay } from '@/utils/scriptMarkdown'

export function isProtectedScript(script?: Script | null): boolean {
  if (!script) return false
  const content = script.content?.trim()
  return Boolean(content && (script.origin === 'imported' ||
    (!script.origin && script.playReady && looksLikeUserPlay(content))))
}

const SCRIPT_OBJECT = /^(?:(?:이|현재|기존|원본)\s*)?(?:대본|각본|원고|본문)(?:을|를)?\s*/
const WRITING_COMMAND = /^(?:써\s*(?:줘|주세요|주십시오)(?=$|[\s,.!])|작성\s*(?:해\s*(?:줘|주세요|주십시오)|하세요|하십시오)(?=$|[\s,.!])|(?:써|작성해|쓰기|쓰세요|쓰십시오)\s*(?:$|[,.!]))/
const REWRITE = /^(?:다시|새로|고쳐|처음부터)\s*/
const CONTINUE = /^(?:이어서?|계속)\s*/
const NEGATION = /(?:지\s*(?:마|못|않)|(?:^|\s)(?:안|못)\s*(?:쓰|써|해|하)|(?:^|\s)(?:하지\s*마|금지)|\b(?:not|don't|never)\b)/i

/** 본문 편집은 이번 사용자 메시지의 명시적인 지시로만 허용한다. */
export function permittedScriptEdit(request = ''): 'write' | 'continue' | null {
  const line = request.trim().split(/\r?\n/, 1)[0]
  if (/[?？]/.test(line) || NEGATION.test(line) || looksLikeUserPlay(request)) return null
  const command = line.replace(/^(?:부탁인데|부탁해요|제발|이번엔|먼저|please)\s*[,，]?\s*/i, '')
    .replace(SCRIPT_OBJECT, '')
  if ((CONTINUE.test(command) && WRITING_COMMAND.test(command.replace(CONTINUE, ''))) || /^continue (?:writing|the (?:script|screenplay))\b/i.test(command)) return 'continue'
  if ((REWRITE.test(command) && WRITING_COMMAND.test(command.replace(REWRITE, ''))) || /^(?:재작성|개작)(?:해\s*(?:줘|주세요))?\s*[.!]?$/.test(command) || /^rewrite (?:the )?(?:script|screenplay)\b/i.test(command)) return 'write'
  return null
}

export function requestsScriptExtraction(request: string): boolean {
  const text = request.trim()
  const instruction = looksLikeUserPlay(text) ? text.split(/\r?\n/, 1)[0] : text
  return instruction.split(/[,，.!。\n]|지\s*말고\s*/).some(clause => {
    if (NEGATION.test(clause) || /[?？]/.test(clause)) return false
    return /(?:스토리\s*보드|콘티|샷|컷|대본)(?:을|를|로|만|부터)?\s*(?:(?:다시|재차)\s*)?(?:나눠|나누|분할|짤|짜|만들|생성|추출)|^\s*(?:분할|샷\s*나누기)|(?:인물|캐릭터|등장인물|장소|장면|배경)(?:을|를|만)?\s*(?:뽑아|뽑기|추출)|^\s*추출(?:해|하|$)|\b(?:break down (?:the )?(?:script|screenplay)|extract (?:cast|characters|locations|shots)|(?:create|make) (?:a |the )?storyboard)\b/i.test(clause)
  })
}
