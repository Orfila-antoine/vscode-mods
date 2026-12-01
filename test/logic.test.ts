import { describe, expect, test } from 'vitest'

import { conversationOf, parseClaim, parseSuggestions, verdictOf } from '../src/mods/backstage/logic'
import { CUES, TAG, hasHook, hookCommand, withHook, withoutHook } from '../src/mods/cues/hook'
import { candidates, hold, shortModel } from '../src/mods/eta/band'
import { SessionModel } from '../src/transcript/parse'

describe('backstage', () => {
  test('suggestions lose their numbering and quotes, three at most', () => {
    expect(parseSuggestions('1. Run the auth spec\n2) "Should tokens expire?"\n- Check refreshToken\n4. extra')).toEqual([
      'Run the auth spec',
      'Should tokens expire?',
      'Check refreshToken',
    ])
  })

  test('the weakest claim is the first JSON line with a claim', () => {
    expect(parseClaim('thinking…\n{"claim":"X is cached","why":"not read","check":"grep cache"}')).toEqual({ claim: 'X is cached', why: 'not read', check: 'grep cache' })
    expect(parseClaim('{"none":true}')).toBeNull()
  })

  test('the verdict is the first line that starts with a verdict word', () => {
    const verdict = verdictOf('X is cached', 'Let me look.\nREFUTED — src/cache.ts:12 never stores X\nIt only reads.')
    expect(verdict.kind).toBe('REFUTED')
    expect(verdict.line).toBe('REFUTED — src/cache.ts:12 never stores X')
    expect(verdict.detail).toBe('Let me look.\nIt only reads.')
    expect(verdictOf('c', '').kind).toBe('INCONCLUSIVE')
  })

  test('the conversation sent to the model skips tags and keeps the last rows', () => {
    const model = new SessionModel()
    model.messages.push({ role: 'user', text: '<system-reminder>x</system-reminder>' }, { role: 'user', text: 'fix it' }, { role: 'assistant', text: 'Done' })
    expect(conversationOf(model)).toBe('Developer: fix it\n\nAssistant: Done')
  })
})

describe('cues hook', () => {
  test('installing adds one tagged UserPromptSubmit hook and keeps the rest', () => {
    const settings = { model: 'opus', hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'echo mine' }] }], Stop: [{ hooks: [] }] } }
    const installed = withHook(withHook(settings))
    expect(installed.model).toBe('opus')
    expect(installed.hooks?.Stop).toEqual([{ hooks: [] }])
    expect(installed.hooks?.UserPromptSubmit).toHaveLength(2)
    expect(hasHook(installed)).toBe(true)
    expect(withoutHook(installed)).toEqual(settings)
  })

  test('the cues hook of version 0.1 is still recognised and removed', () => {
    const legacy = { hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: "printf '%s' 'x' # claude-mods:cues" }] }] } }
    expect(hasHook(legacy)).toBe(true)
    expect(withoutHook(legacy)).toEqual({})
  })

  test('removing the only hook removes the empty hooks block', () => {
    expect(withoutHook(withHook({}))).toEqual({})
  })

  test('the command prints both cues and carries its tag', () => {
    const command = hookCommand()
    for (const line of CUES) expect(command).toContain(`'${line}'`)
    expect(command.endsWith(TAG)).toBe(true)
    expect(CUES.some(line => line.includes("'"))).toBe(false)
  })
})

describe('eta band', () => {
  test('model ids read as family and version', () => {
    expect(shortModel('claude-haiku-5-5')).toBe('haiku 5.5')
    expect(shortModel('claude-opus-5-20261001')).toBe('opus 5.20261001')
    expect(shortModel(null)).toBe('')
  })

  test('a held countdown only moves earlier, then reports overdue', () => {
    const run = { startedAt: 0, deadline: null, unit: { f: { chars: 1, kind: 'task' as const, command: null, broad: false, mentions: 0 } }, sample: [], p50Raw: 0, similar: 0 }
    expect(hold(run, 0, { p10: 0, p50: 100, p90: 0, overdue: false }).p50).toBe(100)
    expect(hold(run, 10_000, { p10: 0, p50: 200, p90: 0, overdue: false }).p50).toBe(90)
    expect(hold(run, 10_000, { p10: 0, p50: 50, p90: 0, overdue: false }).p50).toBe(50)
    expect(hold(run, 70_000, { p10: 0, p50: 50, p90: 0, overdue: false }).overdue).toBe(true)
  })

  test('meanwhile candidates are open, unblocked, non-epic beads by priority', () => {
    const beads = [
      { id: 'a', title: 'Low', status: 'open', priority: 3 },
      { id: 'b', title: 'Urgent', status: 'open', priority: 0 },
      { id: 'c', title: 'Epic', status: 'open', priority: 0, issue_type: 'epic' },
      { id: 'd', title: 'Blocked', status: 'open', priority: 0, dependencies: [{ type: 'blocks', depends_on_id: 'a' }] },
      { id: 'e', title: 'Closed', status: 'closed', priority: 0 },
    ]
    expect(candidates(beads.map(bead => JSON.stringify(bead)).join('\n')).map(bead => bead.title)).toEqual(['Urgent', 'Low'])
  })
})
