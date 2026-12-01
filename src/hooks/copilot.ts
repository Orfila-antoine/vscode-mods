import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { CUES } from '../mods/cues/hook'

// Copilot Chat writes its live session transcript only while chat hooks are configured, and
// flushes it each time a hook runs. This file gives it hooks that do nothing but exit, on the
// events the mods follow, and optionally the cues as SessionStart context. It lives in the
// user-level Copilot hooks folder, read by VS Code chat, the Agents window and Copilot CLI.

export const HOOK_FILE = 'agent-mods.json'
const FLUSH_EVENTS = ['userPromptSubmitted', 'postToolUse', 'postToolUseFailure', 'subagentStart', 'subagentStop', 'agentStop'] as const

type Command = { type: 'command'; command: string; bash?: string; powershell?: string; timeoutSec: number }
export type CopilotHookFile = { version: 1; hooks: Record<string, Command[]> }

export const copilotHome = () => process.env.COPILOT_HOME?.trim() || path.join(os.homedir(), '.copilot')
export const hookFilePath = () => path.join(copilotHome(), 'hooks', HOOK_FILE)

export function sessionContext(): string {
  return JSON.stringify({ additionalContext: CUES.join('\n') })
}

export function buildHookFile(withCues: boolean): CopilotHookFile {
  const flush: Command = { type: 'command', command: 'exit 0', timeoutSec: 5 }
  const hooks: Record<string, Command[]> = Object.fromEntries(FLUSH_EVENTS.map(event => [event, [flush]]))
  const context = sessionContext()
  // The context holds double quotes but no single quote: it fits in a single-quoted string in
  // bash and in PowerShell alike.
  hooks.sessionStart = withCues
    ? [{ type: 'command', command: `echo '${context}'`, bash: `printf '%s\\n' '${context}'`, powershell: `Write-Output '${context}'`, timeoutSec: 5 }]
    : [flush]
  return { version: 1, hooks }
}

export type HookState = { installed: boolean; withCues: boolean }

export async function readHookState(file = hookFilePath()): Promise<HookState> {
  try {
    const parsed = JSON.parse(await fs.readFile(file, 'utf8')) as CopilotHookFile
    const start = parsed.hooks?.sessionStart?.[0]?.command ?? ''
    return { installed: true, withCues: start.includes('additionalContext') }
  } catch {
    return { installed: false, withCues: false }
  }
}

export async function installHookFile(withCues: boolean, file = hookFilePath()) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.rm(path.join(path.dirname(file), 'claude-mods.json'), { force: true })
  const temp = `${file}.tmp`
  await fs.writeFile(temp, `${JSON.stringify(buildHookFile(withCues), null, 2)}\n`, 'utf8')
  await fs.rename(temp, file)
}

export async function removeHookFile(file = hookFilePath()) {
  await fs.rm(file, { force: true })
  // The file of version 0.2, when the extension was called Claude Mods.
  await fs.rm(path.join(path.dirname(file), 'claude-mods.json'), { force: true })
}
