// Ported from claude-mods/cues/tests/cues.test.ts (the pure logic; the terminal band test has no VS Code equivalent).
import { expect, test } from 'vitest'

import { isPush, isoWeek, nextStepOf, pushLabel, startLine, weeksInARow } from '../src/mods/cues/logic'

test('a push only counts as a command of its own', () => {
  expect(isPush('cd repo && git push origin main')).toBe(true)
  expect(isPush('echo "git push"')).toBe(false)
})

test('the last "Next:" line of an answer becomes the hint', () => {
  expect(nextStepOf('Done.\n\nNext: run `npm test` and paste the first failing line.')).toBe('run npm test and paste the first failing line.')
  expect(nextStepOf('**Next:** run /gate')).toBe('run /gate')
  expect(nextStepOf('No next step here.')).toBeNull()
})

test('a push output gives the new hash and the branch', () => {
  expect(pushLabel('To github.com:me/x.git\n   af68d1d..9199dfc  main -> main')).toBe('pushed 9199dfc -> main')
  expect(pushLabel(' * [new branch]      feature/x -> feature/x')).toBe('pushed new branch feature/x')
})

test('weeks in a row stop at the first missing week', () => {
  const now = Date.UTC(2026, 9, 13)
  const week = 7 * 86400000
  expect(weeksInARow([isoWeek(now), isoWeek(now - week), isoWeek(now - 3 * week)], now)).toBe(2)
})

test('the start line prefers the bead in progress', () => {
  const ready = JSON.stringify({ title: 'Ready one', status: 'open', priority: 1 })
  expect(startLine([ready, JSON.stringify({ title: 'Doing one', status: 'in_progress', updated_at: '2026-10-12' })].join('\n'))).toBe('Resume: Doing one')
  expect(startLine(ready)).toBe('Start: Ready one')
})

