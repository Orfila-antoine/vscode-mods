import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

// The cues hook adds two lines of context to every prompt, as the original mod did through
// prompt.submit: Claude ends each answer with a Next: line, and question options state their
// consequence. It is a plain Claude Code UserPromptSubmit hook, tagged so it can be removed.

export const CUES = [
  'End every answer with exactly one line that starts with "Next:" and names the single next action the developer can take.',
  'When you call AskUserQuestion, write each option description as its consequence: the files it touches, any migration, the impact on clients.',
]
export const TAG = '# agent-mods:cues'
/** The tag of version 0.1, still recognised so its hook can be removed. */
const LEGACY_TAGS = ['# claude-mods:cues']

type Hook = { type?: string; command?: string }
type Matcher = { matcher?: string; hooks?: Hook[] }
type Settings = { hooks?: Record<string, Matcher[] | undefined>; [key: string]: unknown }

export const settingsPath = () => path.join(process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(os.homedir(), '.claude'), 'settings.json')

export const hookCommand = () => `printf '%s\\n' ${CUES.map(line => `'${line}'`).join(' ')} ${TAG}`

const isOurs = (hook: Hook) => typeof hook.command === 'string' && [TAG, ...LEGACY_TAGS].some(tag => hook.command!.includes(tag))

export function withHook(settings: Settings): Settings {
  const cleaned = withoutHook(settings)
  const hooks = { ...(cleaned.hooks ?? {}) }
  hooks.UserPromptSubmit = [...(hooks.UserPromptSubmit ?? []), { hooks: [{ type: 'command', command: hookCommand() }] }]
  return { ...cleaned, hooks }
}

export function withoutHook(settings: Settings): Settings {
  if (!settings.hooks?.UserPromptSubmit) return settings
  const kept = settings.hooks.UserPromptSubmit.map(matcher => ({ ...matcher, hooks: (matcher.hooks ?? []).filter(hook => !isOurs(hook)) })).filter(
    matcher => matcher.hooks.length > 0,
  )
  const hooks = { ...settings.hooks }
  if (kept.length > 0) hooks.UserPromptSubmit = kept
  else delete hooks.UserPromptSubmit
  const next: Settings = { ...settings, hooks }
  if (Object.keys(hooks).length === 0) delete next.hooks
  return next
}

export const hasHook = (settings: Settings) => (settings.hooks?.UserPromptSubmit ?? []).some(matcher => (matcher.hooks ?? []).some(isOurs))

async function readSettings(file: string): Promise<Settings> {
  let text: string
  try {
    text = await fs.readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw error
  }
  if (!text.trim()) return {}
  const parsed: unknown = JSON.parse(text)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object`)
  return parsed as Settings
}

async function writeSettings(file: string, settings: Settings) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const temp = `${file}.agent-mods.tmp`
  await fs.writeFile(temp, `${JSON.stringify(settings, null, 2)}\n`, 'utf8')
  await fs.rename(temp, file)
}

export async function installHook(file = settingsPath()) {
  await writeSettings(file, withHook(await readSettings(file)))
}

export async function uninstallHook(file = settingsPath()) {
  const settings = await readSettings(file)
  if (hasHook(settings)) await writeSettings(file, withoutHook(settings))
}

export async function isHookInstalled(file = settingsPath()) {
  try {
    return hasHook(await readSettings(file))
  } catch {
    return false
  }
}
