// Ported from claude-mods/mirror/hooks/register.tsx: spots a spiral in the last three turns, with
// no model call. Pure.
import type { TurnSummary } from '../../transcript/parse'

export const WINDOW = 3
const ALIKE = 0.6
const MIN_PROMPT_WORDS = 4
const DETAIL_CHARS = 70

export const BREAK = 'Stop iterating. Name the assumption that might be wrong, then ask me one diagnostic question before changing anything.'

export type Spiral = { kind: 'request' | 'answer' | 'tool'; reason: string; detail: string; tool?: string; count?: number }

const tokens = (text: string) => text.match(/[\p{L}\p{N}]+/gu) ?? []
const words = (text: string) => new Set(tokens(text.toLowerCase()))
const clip = (text: string) => (text.length > DETAIL_CHARS ? `${text.slice(0, DETAIL_CHARS - 1)}…` : text)

function shared(texts: string[]) {
  const sets = texts.map(words)
  const kept = tokens(texts.at(-1) ?? '').filter(token => sets.every(set => set.has(token.toLowerCase())))
  return clip([...new Set(kept)].join(' '))
}

function alike(a: string, b: string) {
  const left = words(a)
  const right = words(b)
  if (left.size === 0 || right.size === 0) return false
  let common = 0
  for (const word of left) if (right.has(word)) common += 1
  return common / (left.size + right.size - common) >= ALIKE
}

const allAlike = (texts: string[]) => texts.length === WINDOW && texts.every(text => alike(text, texts[0] ?? ''))

/** The spiral in the last three turns, if any; the reasons are in English, for the caller to translate. */
export function spiralOf(history: readonly TurnSummary[]): Spiral | null {
  const turns = history.slice(-WINDOW)
  const prompts = turns.map(turn => turn.prompt)
  if (allAlike(prompts) && prompts.every(prompt => words(prompt).size >= MIN_PROMPT_WORDS)) {
    return { kind: 'request', reason: `The same request came back ${WINDOW} times.`, detail: shared(prompts) }
  }
  const answers = turns.map(turn => turn.answer)
  if (allAlike(answers)) return { kind: 'answer', reason: `The last ${WINDOW} answers say the same thing.`, detail: shared(answers) }
  for (const [tool, { count, input }] of turns.at(-1)?.failures ?? []) {
    if (count >= WINDOW) return { kind: 'tool', reason: `${tool} failed ${count} times in the last turn.`, detail: clip(input), tool, count }
  }
  return null
}
