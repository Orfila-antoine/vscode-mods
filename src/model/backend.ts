import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as vscode from 'vscode'

import { SCOUT_TOOLS, runScoutTool } from './scoutTools'

export type Role = 'writer' | 'scout'
export type Completion = { ok: true; text: string; via?: string } | { ok: false; reason: string }
export type CompleteOptions = { role: Role; system?: string; prompt: string; timeoutMs?: number; cwd?: string }
export type ScoutOptions = { system: string; prompt: string; cwd: string; timeoutMs?: number }

export interface Backend {
  readonly name: string
  complete(options: CompleteOptions): Promise<Completion>
  scout(options: ScoutOptions): Promise<Completion>
}

const config = () => vscode.workspace.getConfiguration('agentMods')
const modelOf = (role: Role) => config().get<string>(role === 'writer' ? 'models.writer' : 'models.scout') || (role === 'writer' ? 'opus' : 'haiku')
const failure = (reason: string): Completion => ({ ok: false, reason })

// ---------- claude CLI ----------

const isWindows = process.platform === 'win32'
const quote = (arg: string) => (isWindows ? `"${arg.replace(/"/g, '""')}"` : arg)

function run(args: string[], input: string, cwd: string | undefined, timeoutMs: number): Promise<Completion> {
  const binary = config().get<string>('claudePath') || 'claude'
  return new Promise(resolve => {
    // Windows installs claude as a .cmd shim, which only a shell can start.
    const child = spawn(isWindows ? quote(binary) : binary, isWindows ? args.map(quote) : args, {
      cwd: cwd ?? os.homedir(),
      shell: isWindows,
      windowsHide: true,
      env: { ...process.env, CLAUDECODE: undefined },
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill()
      resolve(failure(vscode.l10n.t('timed out after {0} s', Math.round(timeoutMs / 1000))))
    }, timeoutMs)
    child.stdout.on('data', chunk => (stdout += String(chunk)))
    child.stderr.on('data', chunk => (stderr += String(chunk)))
    child.on('error', error => {
      clearTimeout(timer)
      resolve(failure(vscode.l10n.t('could not start {0}: {1}', binary, error.message)))
    })
    child.on('close', code => {
      clearTimeout(timer)
      const text = stdout.trim()
      if (code === 0 && text) resolve({ ok: true, text })
      else resolve(failure((stderr.trim() || text || `exit code ${code}`).split('\n')[0]!.slice(0, 200)))
    })
    child.stdin.on('error', () => undefined)
    child.stdin.end(input)
  })
}

async function withPromptFile<T>(text: string, work: (file: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-mods-'))
  const file = path.join(dir, 'system.md')
  await fs.writeFile(file, text, 'utf8')
  try {
    return await work(file)
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

const COMMON = ['-p', '--output-format', 'text', '--no-session-persistence']

export const claudeCli: Backend = {
  name: 'claude CLI',
  async complete({ role, system, prompt, timeoutMs = 60_000, cwd }) {
    const args = [...COMMON, '--model', modelOf(role), '--effort', 'low', '--tools', '']
    if (!system) return run(args, prompt, cwd, timeoutMs)
    return withPromptFile(system, file => run([...args, '--system-prompt-file', file], prompt, cwd, timeoutMs))
  },
  async scout({ system, prompt, cwd, timeoutMs = 180_000 }) {
    const tools = 'Read,Grep,Glob'
    return withPromptFile(system, file =>
      run([...COMMON, '--model', modelOf('scout'), '--tools', tools, '--allowedTools', tools, '--append-system-prompt-file', file], prompt, cwd, timeoutMs),
    )
  },
}

let cliCheck: Promise<boolean> | null = null
export function isCliAvailable(): Promise<boolean> {
  cliCheck ??= run(['--version'], '', undefined, 8000).then(result => result.ok)
  return cliCheck
}

export function resetCliCheck() {
  cliCheck = null
}

// ---------- VS Code language models ----------

async function pickModel(role: Role): Promise<vscode.LanguageModelChat | string> {
  const wanted = modelOf(role).toLowerCase()
  const models = await vscode.lm.selectChatModels()
  if (models.length === 0) return vscode.l10n.t('no VS Code language model is available (is GitHub Copilot signed in?)')
  const score = (model: vscode.LanguageModelChat) => {
    const names = [model.family, model.id, model.name].map(name => name.toLowerCase())
    if (names.some(name => name === wanted)) return 3
    if (names.some(name => name.includes(wanted))) return model.family.toLowerCase().includes('claude') ? 2 : 1
    return 0
  }
  // No match: a Claude model if Copilot offers one, otherwise the first model.
  const isClaude = (model: vscode.LanguageModelChat) => model.family.toLowerCase().includes('claude')
  return [...models].sort((a, b) => score(b) - score(a) || Number(isClaude(b)) - Number(isClaude(a)))[0]!
}

const viaOf = (model: vscode.LanguageModelChat) => `${model.vendor === 'copilot' ? 'Copilot' : model.vendor} · ${model.name}`

async function collect(response: vscode.LanguageModelChatResponse) {
  let text = ''
  const calls: vscode.LanguageModelToolCallPart[] = []
  for await (const part of response.stream) {
    if (part instanceof vscode.LanguageModelTextPart) text += part.value
    else if (part instanceof vscode.LanguageModelToolCallPart) calls.push(part)
  }
  return { text, calls }
}

function withTimeout(timeoutMs: number) {
  const source = new vscode.CancellationTokenSource()
  const timer = setTimeout(() => source.cancel(), timeoutMs)
  return { token: source.token, done: () => (clearTimeout(timer), source.dispose()) }
}

const reasonOf = (error: unknown) => (error instanceof vscode.LanguageModelError ? `${error.code}: ${error.message}` : String(error))

export const vscodeLm: Backend = {
  name: 'Copilot',
  async complete({ role, system, prompt, timeoutMs = 60_000 }) {
    const model = await pickModel(role)
    if (typeof model === 'string') return failure(model)
    const { token, done } = withTimeout(timeoutMs)
    try {
      const messages = [vscode.LanguageModelChatMessage.User(system ? `${system}\n\n---\n\n${prompt}` : prompt)]
      const { text } = await collect(await model.sendRequest(messages, { justification: 'Agent Mods rewrites prompts and suggests next steps.' }, token))
      return text.trim() ? { ok: true, text: text.trim(), via: viaOf(model) } : failure(vscode.l10n.t('empty answer'))
    } catch (error) {
      return failure(token.isCancellationRequested ? vscode.l10n.t('timed out') : reasonOf(error))
    } finally {
      done()
    }
  },
  async scout({ system, prompt, cwd, timeoutMs = 180_000 }) {
    const model = await pickModel('scout')
    if (typeof model === 'string') return failure(model)
    const { token, done } = withTimeout(timeoutMs)
    const messages: vscode.LanguageModelChatMessage[] = [vscode.LanguageModelChatMessage.User(`${system}\n\n---\n\n${prompt}`)]
    try {
      for (let round = 0; round < 12; round++) {
        const final = round === 11
        const { text, calls } = await collect(
          await model.sendRequest(
            final ? [...messages, vscode.LanguageModelChatMessage.User('Stop calling tools and give your verdict now.')] : messages,
            { justification: 'Agent Mods verifies a claim, read-only.', tools: final ? [] : SCOUT_TOOLS },
            token,
          ),
        )
        if (calls.length === 0) return text.trim() ? { ok: true, text: text.trim(), via: viaOf(model) } : failure(vscode.l10n.t('empty report'))
        messages.push(vscode.LanguageModelChatMessage.Assistant([...(text ? [new vscode.LanguageModelTextPart(text)] : []), ...calls]))
        const results = await Promise.all(
          calls.map(async call => new vscode.LanguageModelToolResultPart(call.callId, [new vscode.LanguageModelTextPart(await runScoutTool(call.name, call.input, cwd))])),
        )
        messages.push(vscode.LanguageModelChatMessage.User(results))
      }
      return failure(vscode.l10n.t('no verdict'))
    } catch (error) {
      return failure(token.isCancellationRequested ? vscode.l10n.t('timed out') : reasonOf(error))
    } finally {
      done()
    }
  },
}

export async function backend(): Promise<Backend> {
  const choice = config().get<string>('backend')
  if (choice === 'claude-cli') return claudeCli
  if (choice === 'vscode-lm') return vscodeLm
  // auto: Copilot (or any VS Code model provider) first, the claude CLI when VS Code has no model.
  const models = await vscode.lm.selectChatModels().then(
    found => found.length,
    () => 0,
  )
  if (models > 0) return vscodeLm
  return (await isCliAvailable()) ? claudeCli : vscodeLm
}
