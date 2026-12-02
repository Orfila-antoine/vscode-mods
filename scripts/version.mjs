// Picks the next version from Conventional Commits and the branch, GitVersion-style, under the
// Marketplace's channel convention: an even minor version is a release, an odd one a pre-release
// (the Marketplace takes no "-beta" suffix).
//
//   main  -> release      feat: next even minor (0.4.3 -> 0.6.0), fix/perf or a commit that is
//                         not conventional: next patch (0.4.3 -> 0.4.4), breaking change: next
//                         major from 1.0 on, next even minor before
//   next  -> pre-release  on the odd minor above the latest release (0.4.x -> 0.5.0, 0.5.1, ...)
//
// docs, chore, ci, test, build, style and refactor commits alone release nothing, nor does a head
// commit containing [skip release]. The first release, with no tag yet, is package.json's version.
//
// CLI: node scripts/version.mjs --branch <name>  ->  key=value lines for $GITHUB_OUTPUT
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const TAG = /^v(\d+)\.(\d+)\.(\d+)$/
const SILENT = new Set(['docs', 'chore', 'ci', 'test', 'build', 'style', 'refactor'])
const HEADER = /^(\w+)(?:\([^)]*\))?(!)?:\s*(.+)$/

export const parse = text => {
  const found = TAG.exec(text)
  return found ? { major: Number(found[1]), minor: Number(found[2]), patch: Number(found[3]) } : null
}
export const format = version => `${version.major}.${version.minor}.${version.patch}`
const compare = (a, b) => a.major - b.major || a.minor - b.minor || a.patch - b.patch
const isPre = version => version.minor % 2 === 1

/** How much one commit bumps: 'major', 'minor', 'patch' or null. */
export function bumpOf(message) {
  const [subject = '', ...body] = message.trim().split('\n')
  const header = HEADER.exec(subject)
  if (header?.[2] || /^BREAKING[ -]CHANGE:/m.test(body.join('\n'))) return 'major'
  if (!header) return 'patch'
  const type = header[1].toLowerCase()
  if (type === 'feat') return 'minor'
  if (type === 'fix' || type === 'perf' || type === 'revert') return 'patch'
  return SILENT.has(type) ? null : 'patch'
}

const RANK = { major: 3, minor: 2, patch: 1 }
const strongest = messages => messages.map(bumpOf).reduce((best, bump) => (bump && (!best || RANK[bump] > RANK[best]) ? bump : best), null)

/**
 * @param {{ branch: string, tags: string[], baseline: string, sinceRelease: string[], sincePre: string[] }} input
 *   sinceRelease: commit messages since the latest release tag (all of them when there is none);
 *   sincePre: since the latest pre-release tag of the current pre-release line.
 */
export function nextVersion({ branch, tags, baseline, sinceRelease, sincePre }) {
  const versions = tags.map(parse).filter(Boolean).sort(compare)
  const release = versions.filter(version => !isPre(version)).at(-1) ?? null
  const head = (branch === 'next' ? sincePre : sinceRelease)[0] ?? ''
  if (/\[skip release\]/i.test(head)) return { release: false, reason: 'skip release' }

  if (branch === 'main') {
    if (!release) {
      const first = parse(`v${baseline}`)
      if (!first || isPre(first)) throw new Error(`package.json version ${baseline} must have an even minor for the first release`)
      return { release: true, version: format(first), channel: 'release' }
    }
    const bump = strongest(sinceRelease)
    if (!bump) return { release: false, reason: 'no releasable commit since v' + format(release) }
    const next =
      bump === 'major' && release.major >= 1
        ? { major: release.major + 1, minor: 0, patch: 0 }
        : bump === 'patch'
          ? { ...release, patch: release.patch + 1 }
          : { major: release.major, minor: release.minor + 2, patch: 0 }
    return { release: true, version: format(next), channel: 'release' }
  }

  if (branch === 'next') {
    const base = release ?? parse(`v${baseline}`) ?? { major: 0, minor: 0, patch: 0 }
    const line = { major: base.major, minor: base.minor + (isPre(base) ? 0 : 1) }
    const last = versions.filter(version => version.major === line.major && version.minor === line.minor).at(-1)
    const messages = last ? sincePre : sinceRelease
    if (!strongest(messages)) return { release: false, reason: 'no releasable commit since the last pre-release' }
    return { release: true, version: format({ ...line, patch: last ? last.patch + 1 : 0 }), channel: 'pre-release' }
  }

  return { release: false, reason: `branch ${branch} does not release` }
}

/** Groups commit subjects for the release notes. */
export function notesOf(messages) {
  const groups = { Features: [], Fixes: [], Other: [] }
  for (const message of messages) {
    const subject = message.trim().split('\n')[0] ?? ''
    const bump = bumpOf(message)
    if (!bump) continue
    const header = HEADER.exec(subject)
    const text = header ? header[3] : subject
    const type = header?.[1].toLowerCase()
    ;(type === 'feat' ? groups.Features : type === 'fix' || type === 'perf' ? groups.Fixes : groups.Other).push(`- ${text}`)
  }
  return Object.entries(groups)
    .filter(([, lines]) => lines.length > 0)
    .map(([title, lines]) => `### ${title}\n\n${lines.join('\n')}`)
    .join('\n\n')
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const messagesSince = tag => {
  const range = tag ? [`v${tag}..HEAD`] : ['HEAD']
  const out = git('log', '--format=%B%x1e', ...range)
  return out.split('\x1e').map(message => message.trim()).filter(Boolean)
}

function main() {
  const branch = process.argv[process.argv.indexOf('--branch') + 1]
  if (!branch) throw new Error('usage: node scripts/version.mjs --branch <name>')
  const tags = git('tag', '--list', 'v*').split('\n').filter(Boolean)
  const versions = tags.map(parse).filter(Boolean).sort(compare)
  const release = versions.filter(version => !isPre(version)).at(-1)
  const baseline = JSON.parse(readFileSync('package.json', 'utf8')).version
  const base = release ?? parse(`v${baseline}`)
  const line = base ? { major: base.major, minor: base.minor + (isPre(base) ? 0 : 1) } : null
  const lastPre = line ? versions.filter(version => version.major === line.major && version.minor === line.minor).at(-1) : undefined
  const sinceRelease = messagesSince(release ? format(release) : null)
  const sincePre = lastPre ? messagesSince(format(lastPre)) : sinceRelease
  const result = nextVersion({ branch, tags, baseline, sinceRelease, sincePre })
  const notes = notesOf(branch === 'next' ? sincePre : sinceRelease)
  console.log(`release=${result.release}`)
  if (result.release) {
    console.log(`version=${result.version}`)
    console.log(`channel=${result.channel}`)
    console.log(`flag=${result.channel === 'pre-release' ? '--pre-release' : ''}`)
    console.log(`notes<<__NOTES__\n${notes || 'Maintenance release.'}\n__NOTES__`)
  } else console.log(`reason=${result.reason}`)
}

if (import.meta.url === `file://${process.argv[1]}`) main()
