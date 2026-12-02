import { readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

import { WEBVIEW_STRINGS } from '../src/view/strings'

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
const json = (file: string) => JSON.parse(read(file)) as Record<string, string>
const placeholders = (text: string) => [...text.matchAll(/\{(\d+)\}/g)].map(match => match[1]).sort()
const sources = (dir: string): string[] =>
  readdirSync(new URL(`../${dir}`, import.meta.url), { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? sources(`${dir}/${entry.name}`) : entry.name.endsWith('.ts') ? [`${dir}/${entry.name}`] : [],
  )

const bundle = json('l10n/bundle.l10n.json')
const LOCALES = ['fr']

test('every vscode.l10n.t literal of the extension is in the bundle (run npm run l10n)', () => {
  const unescape = (text: string) => text.replace(/\\(['"\\])/g, '$1')
  const literals = sources('src').flatMap(file => [...read(file).matchAll(/l10n\.t\(\s*(['"])((?:\\.|(?!\1).)*)\1/g)].map(match => unescape(match[2]!)))
  expect(literals.length).toBeGreaterThan(100)
  for (const text of literals) expect(bundle[text], text).toBeDefined()
})

test('the webview list holds exactly the strings webview/main.ts translates', () => {
  const used = new Set([...read('webview/main.ts').matchAll(/\bt\('((?:[^'\\]|\\.)*)'/g)].map(match => match[1]!))
  for (const text of used) expect(WEBVIEW_STRINGS, text).toContain(text)
  for (const text of WEBVIEW_STRINGS) expect(bundle[text], text).toBeDefined()
})

test.each(LOCALES)('%s translates every runtime string with the same placeholders', locale => {
  const translated = json(`l10n/bundle.l10n.${locale}.json`)
  expect(Object.keys(translated).sort()).toEqual(Object.keys(bundle).sort())
  for (const [key, value] of Object.entries(translated)) {
    expect(value.trim(), key).not.toBe('')
    expect(placeholders(value), key).toEqual(placeholders(key))
  }
})

test.each(LOCALES)('%s translates every manifest string', locale => {
  const english = json('package.nls.json')
  const translated = json(`package.nls.${locale}.json`)
  expect(Object.keys(translated).sort()).toEqual(Object.keys(english).sort())
  const used = [...read('package.json').matchAll(/"%([^%"]+)%"/g)].map(match => match[1]!)
  for (const key of used) expect(english[key], key).toBeDefined()
  for (const key of Object.keys(english)) expect(used, key).toContain(key)
})
