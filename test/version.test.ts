import { describe, expect, test } from 'vitest'

// @ts-expect-error: a plain ES module, run by the release workflow
import { bumpOf, nextVersion, notesOf } from '../scripts/version.mjs'

const run = (input: Partial<{ branch: string; tags: string[]; baseline: string; sinceRelease: string[]; sincePre: string[] }>) =>
  nextVersion({ branch: 'main', tags: [], baseline: '0.4.0', sinceRelease: [], sincePre: [], ...input })

describe('commit bumps', () => {
  test.each([
    ['feat: chat input buttons', 'minor'],
    ['feat(eta)!: new history format', 'major'],
    ['fix: undo guard', 'patch'],
    ['perf: faster polling', 'patch'],
    ['docs: README', null],
    ['chore(deps): bump vsce', null],
    ['ci: cache npm', null],
    ['refactor: split panel', null],
    ['Agents window: Backstage as a canvas', 'patch'],
    ['fix: parse\n\nBREAKING CHANGE: settings renamed', 'major'],
  ])('%s -> %s', (message, bump) => expect(bumpOf(message)).toBe(bump))
})

describe('main releases on even minors', () => {
  test('the first release is package.json version', () => {
    expect(run({ sinceRelease: ['feat: everything'] })).toEqual({ release: true, version: '0.4.0', channel: 'release' })
  })
  test('the first release needs an even minor', () => {
    expect(() => run({ baseline: '0.5.0' })).toThrow(/even minor/)
  })
  test('a fix bumps the patch, a feature the next even minor', () => {
    expect(run({ tags: ['v0.4.0'], sinceRelease: ['fix: guard', 'docs: x'] })).toMatchObject({ version: '0.4.1' })
    expect(run({ tags: ['v0.4.0', 'v0.4.1'], sinceRelease: ['fix: a', 'feat: b'] })).toMatchObject({ version: '0.6.0' })
  })
  test('pre-release tags do not count as releases', () => {
    expect(run({ tags: ['v0.4.0', 'v0.5.0', 'v0.5.1'], sinceRelease: ['feat: b'] })).toMatchObject({ version: '0.6.0' })
  })
  test('a breaking change is a major from 1.0, an even minor before', () => {
    expect(run({ tags: ['v0.4.2'], sinceRelease: ['feat!: x'] })).toMatchObject({ version: '0.6.0' })
    expect(run({ tags: ['v1.2.0'], sinceRelease: ['feat!: x'] })).toMatchObject({ version: '2.0.0' })
  })
  test('only docs and chores, or [skip release], release nothing', () => {
    expect(run({ tags: ['v0.4.0'], sinceRelease: ['docs: a', 'chore: b'] })).toMatchObject({ release: false })
    expect(run({ tags: ['v0.4.0'], sinceRelease: ['feat: a [skip release]'] })).toMatchObject({ release: false })
  })
})

describe('next releases pre-releases on the odd minor above', () => {
  test('the first pre-release of a line, then the next ones', () => {
    expect(run({ branch: 'next', tags: ['v0.4.0'], sinceRelease: ['feat: canvas'] })).toEqual({ release: true, version: '0.5.0', channel: 'pre-release' })
    expect(run({ branch: 'next', tags: ['v0.4.0', 'v0.5.0'], sincePre: ['fix: a'] })).toMatchObject({ version: '0.5.1' })
  })
  test('after a release, the pre-release line moves above it', () => {
    expect(run({ branch: 'next', tags: ['v0.4.0', 'v0.5.3', 'v0.6.0'], sinceRelease: ['feat: z'] })).toMatchObject({ version: '0.7.0' })
  })
  test('other branches never release', () => {
    expect(run({ branch: 'feature/x', sinceRelease: ['feat: a'] })).toMatchObject({ release: false })
  })
})

test('release notes group features, fixes and the rest', () => {
  expect(notesOf(['feat: buttons', 'fix(eta): countdown', 'docs: readme', 'Agents window canvas'])).toBe(
    '### Features\n\n- buttons\n\n### Fixes\n\n- countdown\n\n### Other\n\n- Agents window canvas',
  )
})
