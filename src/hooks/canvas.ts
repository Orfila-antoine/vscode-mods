import { promises as fs } from 'node:fs'
import * as path from 'node:path'

import { copilotHome } from './copilot'

// The Agent Mods canvas is a Copilot extension: $COPILOT_HOME/extensions/agent-mods/extension.mjs.
// This module copies it there from the VS Code extension, keeps it up to date, and removes it.

export const CANVAS_NAME = 'agent-mods'
export const canvasDir = () => path.join(copilotHome(), 'extensions', CANVAS_NAME)
const target = () => path.join(canvasDir(), 'extension.mjs')

export async function isCanvasInstalled() {
  try {
    await fs.access(target())
    return true
  } catch {
    return false
  }
}

/** Copies the canvas extension; returns whether the installed file changed. */
export async function installCanvas(source: string): Promise<boolean> {
  const content = await fs.readFile(source, 'utf8')
  const current = await fs.readFile(target(), 'utf8').catch(() => null)
  if (current === content) return false
  await fs.mkdir(canvasDir(), { recursive: true })
  const temp = `${target()}.tmp`
  await fs.writeFile(temp, content, 'utf8')
  await fs.rename(temp, target())
  await fs.writeFile(path.join(canvasDir(), 'copilot-extension.json'), `${JSON.stringify({ name: CANVAS_NAME, version: 1 }, null, 2)}\n`, 'utf8')
  return true
}

export async function removeCanvas() {
  await fs.rm(canvasDir(), { recursive: true, force: true })
}
