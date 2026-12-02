import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'

import { canvasDir, installCanvas, isCanvasInstalled, removeCanvas } from '../src/hooks/canvas'

let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'copilot-'))
  process.env.COPILOT_HOME = home
})
afterEach(() => {
  delete process.env.COPILOT_HOME
})

test('the canvas installs as a Copilot extension, updates only when it changed, and removes cleanly', async () => {
  const source = join(home, 'source.mjs')
  writeFileSync(source, 'export {}\n')
  expect(await isCanvasInstalled()).toBe(false)
  expect(await installCanvas(source)).toBe(true)
  expect(canvasDir()).toBe(join(home, 'extensions', 'agent-mods'))
  expect(readFileSync(join(canvasDir(), 'extension.mjs'), 'utf8')).toBe('export {}\n')
  expect(JSON.parse(readFileSync(join(canvasDir(), 'copilot-extension.json'), 'utf8'))).toEqual({ name: 'agent-mods', version: 1 })
  expect(await installCanvas(source)).toBe(false)
  writeFileSync(source, 'export const v = 2\n')
  expect(await installCanvas(source)).toBe(true)
  await removeCanvas()
  expect(await isCanvasInstalled()).toBe(false)
})

test('the shipped canvas extension declares the backstage canvas and never writes to stdout', () => {
  const code = readFileSync(new URL('../canvas/extension.mjs', import.meta.url), 'utf8')
  expect(code).toContain("from '@microsoft/copilot-sdk/extension'")
  expect(code).toContain("id: 'backstage'")
  expect(code).not.toMatch(/console\.(log|info)\(/)
  expect(code).toContain("'127.0.0.1'")
})
