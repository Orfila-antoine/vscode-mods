import { describe, expect, test } from 'vitest'

import { spiralOf } from '../src/mods/mirror/logic'
import type { TurnSummary } from '../src/transcript/parse'
import { SessionModel } from '../src/transcript/parse'

const turn = (prompt: string, answer = '', failures: [string, number, string][] = []): TurnSummary => ({
  prompt,
  answer,
  failures: new Map(failures.map(([tool, count, input]) => [tool, { count, input }])),
})

describe('spirals', () => {
  test('the same request three times', () => {
    const spiral = spiralOf([turn('fix the export button please'), turn('fix the export button please now'), turn('please fix the export button')])
    expect(spiral?.kind).toBe('request')
    expect(spiral?.detail).toContain('export')
  })
  test('short requests do not count', () => {
    expect(spiralOf([turn('go on'), turn('go on'), turn('go on')])).toBeNull()
  })
  test('the same answer three times', () => {
    const answer = 'The export fails because the filter DTO is null on an empty body.'
    expect(spiralOf([turn('a b c d', answer), turn('e f g h', answer), turn('i j k l', `${answer} Again.`)])?.kind).toBe('answer')
  })
  test('the same tool failing three times in the last turn', () => {
    const spiral = spiralOf([turn('one two three four'), turn('five six seven eight'), turn('nine ten eleven twelve', '', [['Bash', 3, 'npm test']])])
    expect(spiral).toMatchObject({ kind: 'tool', tool: 'Bash', count: 3, detail: 'npm test' })
  })
  test('different turns are no spiral', () => {
    expect(spiralOf([turn('add a login page with OAuth', 'Done.'), turn('now write the tests for it', 'Tests added.'), turn('deploy to staging please', 'Deployed.')])).toBeNull()
  })
})

test('the session model keeps each turn for mirror, failing tools included', () => {
  const model = new SessionModel()
  const at = (s: number) => new Date(Date.UTC(2026, 11, 2, 10, 0, s)).toISOString()
  model.feed(
    [
      { type: 'user', timestamp: at(0), message: { role: 'user', content: 'run the tests' } },
      ...[1, 2, 3].flatMap(i => [
        { type: 'assistant', timestamp: at(i), message: { role: 'assistant', content: [{ type: 'tool_use', id: `b${i}`, name: 'Bash', input: { command: 'npm test' } }] } },
        { type: 'user', timestamp: at(i), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `b${i}`, content: 'failed', is_error: true }] } },
      ]),
      { type: 'assistant', timestamp: at(9), message: { role: 'assistant', content: [{ type: 'text', text: 'Still failing.' }], stop_reason: 'end_turn' } },
    ],
    Date.UTC(2026, 11, 2, 10, 1),
  )
  expect(model.history).toHaveLength(1)
  expect(model.history[0]?.answer).toBe('Still failing.')
  expect(model.history[0]?.failures.get('Bash')).toEqual({ count: 3, input: 'npm test' })
})
