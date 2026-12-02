import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
const manifest = JSON.parse(read('package.json')) as { contributes: { commands: { command: string }[]; menus: Record<string, { command: string }[]>; keybindings: { command: string }[] } }

test('every declared command is registered, and every registered command is declared', () => {
  const declared = new Set(manifest.contributes.commands.map(item => item.command))
  const registered = new Set([...read('src/extension.ts').matchAll(/(?:registerCommand|\bcommand)\('([^']+)'/g)].map(match => match[1]!))
  expect([...declared].sort()).toEqual([...registered].sort())
})

test('menus and keybindings only name declared commands', () => {
  const declared = new Set(manifest.contributes.commands.map(item => item.command))
  const used = [...Object.values(manifest.contributes.menus).flat(), ...manifest.contributes.keybindings].map(item => item.command)
  for (const command of used) expect(declared.has(command), command).toBe(true)
})

test('the chat input buttons are in the navigation group, shown as icons rather than under "…"', () => {
  const items = manifest.contributes.menus['chat/input/status'] as { command: string; group?: string }[]
  expect(items.length).toBeGreaterThan(0)
  for (const item of items) expect(item.group ?? '', item.command).toMatch(/^navigation(@\d+)?$/)
})
