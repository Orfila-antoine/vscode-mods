import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

import { FEATURES, MODS } from '../src/featureList'

type Section = { title: string; properties: Record<string, { type: string; default: unknown }> }
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  contributes: { configuration: Section[]; commands: { command: string }[]; menus: { commandPalette: { command: string; when: string }[] } }
}
const properties = Object.assign({}, ...manifest.contributes.configuration.map(section => section.properties)) as Section['properties']

test('every feature and every mod switch is a boolean setting that defaults to on', () => {
  const keys = [...Object.keys(FEATURES), ...MODS.map(mod => `${mod}.enabled`)]
  for (const key of keys) {
    expect(properties[`agentMods.${key}`], key).toMatchObject({ type: 'boolean', default: true })
  }
})

test('every feature belongs to a mod with its own settings section', () => {
  for (const key of Object.keys(FEATURES)) expect(MODS).toContain(key.split('.')[0])
  expect(manifest.contributes.configuration.map(section => section.title)).toEqual(['%config.section.general%', '%config.section.backstage%', '%config.section.cues%', '%config.section.etaband%', '%config.section.mirror%', '%config.section.wipe%'])
})

test('palette conditions name existing commands and existing settings', () => {
  const commands = new Set(manifest.contributes.commands.map(item => item.command))
  for (const { command, when } of manifest.contributes.menus.commandPalette) {
    expect(commands.has(command), command).toBe(true)
    for (const key of when.match(/config\.([\w.]+)/g) ?? []) expect(properties[key.slice('config.'.length)], key).toBeDefined()
  }
})
