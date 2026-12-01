import type { SessionModel } from '../../transcript/parse'
import type { Verdict } from '../../view/protocol'

export type Claim = { claim: string; why: string; check: string }

const SENT_ROWS = 6
const SENT_ROW_CHARS = 1500
const VERDICT = /^(CONFIRMED|REFUTED|INCONCLUSIVE)\b/

export function conversationOf(model: SessionModel | null, rows = SENT_ROWS) {
  return (model?.messages ?? [])
    .filter(row => row.text.trim() && !row.text.trimStart().startsWith('<'))
    .slice(-rows)
    .map(row => `${row.role === 'user' ? 'Developer' : 'Assistant'}: ${row.text.slice(-SENT_ROW_CHARS)}`)
    .join('\n\n')
}

export function parseSuggestions(text: string) {
  return text
    .split('\n')
    .map(line => line.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, '').replace(/^["“]|["”]$/g, '').trim())
    .filter(Boolean)
    .slice(0, 3)
}

export function parseClaim(found: string): Claim | null {
  for (const line of found.split('\n')) {
    try {
      const parsed: unknown = JSON.parse(line.trim())
      if (typeof parsed !== 'object' || parsed === null) continue
      const { claim, why, check } = parsed as Record<string, unknown>
      if (typeof claim === 'string' && claim.trim()) return { claim, why: typeof why === 'string' ? why : '', check: typeof check === 'string' ? check : '' }
    } catch {
      // Not the JSON line.
    }
  }
  return null
}

export function verdictOf(claim: string, answer: string): Verdict {
  const lines = answer.split('\n').map(line => line.trim())
  const line = lines.find(item => VERDICT.test(item)) ?? lines.find(Boolean) ?? 'INCONCLUSIVE — empty report'
  const kind = (VERDICT.exec(line)?.[1] ?? 'INCONCLUSIVE') as Verdict['kind']
  const detail = lines
    .filter(item => item && item !== line)
    .slice(0, 3)
    .join('\n')
  return { claim, line, detail, kind }
}
