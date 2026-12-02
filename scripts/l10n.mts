// Builds l10n/bundle.l10n.json: the vscode.l10n.t literals of src (through @vscode/l10n-dev),
// plus the strings translated at runtime from data (webview labels, feature descriptions, prompt
// ideas and types). Run: npm run l10n. Translations live in l10n/bundle.l10n.<locale>.json.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

import { FEATURES } from '../src/featureList.ts'
import { IDEAS, PROMPT_TYPES } from '../src/mods/backstage/prompts.ts'
import { WEBVIEW_STRINGS } from '../src/view/strings.ts'

execFileSync('npx', ['vscode-l10n-dev', 'export', '--outDir', './l10n', './src'], { stdio: 'inherit' })
const file = 'l10n/bundle.l10n.json'
const bundle = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>
const dynamic = [...WEBVIEW_STRINGS, ...Object.values(FEATURES), ...Object.values(IDEAS).map(idea => idea.label), ...Object.values(PROMPT_TYPES).map(type => type.label)]
for (const text of dynamic) bundle[text] ??= text
const sorted = Object.fromEntries(Object.entries(bundle).sort(([a], [b]) => a.localeCompare(b, 'en')))
writeFileSync(file, `${JSON.stringify(sorted, null, 2)}\n`)
console.log(`${Object.keys(sorted).length} strings in ${file}`)
