import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as vscode from 'vscode'

import { copilotHome } from '../hooks/copilot'
import { factsOf, replay } from './chatSessions'
import { CopilotConverter, cwdOf, type CopilotEntry } from './copilot'
import { SessionModel, projectDirName, splitLines, textOf, type Entry, type SessionEvent } from './parse'

const POLL_MS = 1000
const FACTS_MS = 20_000
const NEW_SESSION_WINDOW_MS = 3 * 60_000
const MAX_CHUNK = 8 * 1024 * 1024

export type Producer = 'claude' | 'copilot' | 'copilot-cli'
export type Activity = { tool: string | null; model: string | null }
export type SessionChange = { model: SessionModel; file: string; producer: Producer; previous: SessionModel | null; isNew: boolean }
type Candidate = { file: string; producer: Producer; mtime: number }

class Tail {
  offset = 0
  rest = ''
  constructor(readonly file: string) {}

  async read(): Promise<unknown[] | null> {
    let stat
    try {
      stat = await fs.stat(this.file)
    } catch {
      return null
    }
    if (stat.size < this.offset) {
      this.offset = 0
      this.rest = ''
    }
    if (stat.size === this.offset) return []
    const handle = await fs.open(this.file, 'r')
    try {
      const entries: unknown[] = []
      while (this.offset < stat.size) {
        const length = Math.min(MAX_CHUNK, stat.size - this.offset)
        const buffer = Buffer.alloc(length)
        const { bytesRead } = await handle.read(buffer, 0, length, this.offset)
        if (bytesRead <= 0) break
        this.offset += bytesRead
        const split = splitLines(this.rest + buffer.subarray(0, bytesRead).toString('utf8'))
        this.rest = split.rest
        entries.push(...split.entries)
      }
      return entries
    } finally {
      await handle.close()
    }
  }
}

type SubagentTail = { tail: Tail; prompt: string | null; activity: Activity }

const expandHome = (value: string) => value.replace(/^~(?=$|[\\/])/, os.homedir())

export function transcriptsRoot(): string {
  const configured = vscode.workspace.getConfiguration('agentMods').get<string>('transcriptsDir')?.trim()
  if (configured) return expandHome(configured)
  const base = process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(os.homedir(), '.claude')
  return path.join(base, 'projects')
}

async function listDir(dir: string) {
  try {
    return await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return []
  }
}

async function mtimeOf(file: string) {
  try {
    return (await fs.stat(file)).mtimeMs
  } catch {
    return null
  }
}

async function firstLine(file: string) {
  const handle = await fs.open(file, 'r')
  try {
    const buffer = Buffer.alloc(8192)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    return buffer.subarray(0, bytesRead).toString('utf8').split('\n')[0] ?? ''
  } finally {
    await handle.close()
  }
}

const sameOrInside = (child: string, parentDir: string) => {
  const relative = path.relative(parentDir, child)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

/**
 * Follows the latest agent session of the workspace, from Claude Code or Copilot, and turns its
 * transcript into events. Copilot transcripts are converted to Claude Code entries on the way.
 */
export class TranscriptWatcher implements vscode.Disposable {
  private readonly sessionEmitter = new vscode.EventEmitter<SessionChange>()
  private readonly eventsEmitter = new vscode.EventEmitter<SessionEvent[]>()
  private readonly changeEmitter = new vscode.EventEmitter<void>()
  readonly onSession = this.sessionEmitter.event
  readonly onEvents = this.eventsEmitter.event
  readonly onChange = this.changeEmitter.event

  model: SessionModel | null = null
  file: string | null = null
  producer: Producer | null = null
  readonly activity = new Map<string, Activity>()
  private tail: Tail | null = null
  private converter: CopilotConverter | null = null
  private subagents = new Map<string, SubagentTail>()
  private readonly cwds = new Map<string, string | null>()
  private factsAt = 0
  private pinned: string | null = null
  private timer: NodeJS.Timeout | undefined
  private isPolling = false

  /** @param storageDir this extension's workspace storage folder, a sibling of Copilot Chat's. */
  constructor(private readonly storageDir: string | undefined) {}

  start() {
    void this.poll()
    this.timer = setInterval(() => void this.poll(), POLL_MS)
  }

  dispose() {
    if (this.timer) clearInterval(this.timer)
    this.sessionEmitter.dispose()
    this.eventsEmitter.dispose()
    this.changeEmitter.dispose()
  }

  private get workspaceStorage() {
    return this.storageDir ? path.dirname(this.storageDir) : null
  }

  private isInScope(cwd: string | null) {
    const folders = vscode.workspace.workspaceFolders ?? []
    if (vscode.workspace.getConfiguration('agentMods').get<string>('sessionScope') === 'any' || folders.length === 0) return true
    return cwd !== null && folders.some(folder => sameOrInside(cwd, folder.uri.fsPath))
  }

  private async claudeCandidates(): Promise<Candidate[]> {
    const root = transcriptsRoot()
    const dirs = (await listDir(root)).filter(entry => entry.isDirectory()).map(entry => entry.name)
    const folders = vscode.workspace.workspaceFolders ?? []
    const isAny = vscode.workspace.getConfiguration('agentMods').get<string>('sessionScope') === 'any' || folders.length === 0
    const prefixes = folders.map(folder => projectDirName(folder.uri.fsPath))
    // A folder's own sessions, plus those started in its subfolders and worktrees.
    const kept = isAny ? dirs : dirs.filter(name => prefixes.some(prefix => name === prefix || name.startsWith(`${prefix}-`)))
    const out: Candidate[] = []
    for (const name of kept) {
      for (const entry of await listDir(path.join(root, name))) {
        if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
        const file = path.join(root, name, entry.name)
        const mtime = await mtimeOf(file)
        if (mtime !== null) out.push({ file, producer: 'claude', mtime })
      }
    }
    return out
  }

  /** Copilot Chat in this window: its transcripts sit next to this extension's storage. */
  private async copilotCandidates(): Promise<Candidate[]> {
    const storage = this.workspaceStorage
    if (!storage) return []
    const dir = path.join(storage, 'GitHub.copilot-chat', 'transcripts')
    const out: Candidate[] = []
    for (const entry of await listDir(dir)) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
      const file = path.join(dir, entry.name)
      const mtime = await mtimeOf(file)
      if (mtime !== null) out.push({ file, producer: 'copilot', mtime })
    }
    return out
  }

  /** Copilot CLI and the Agents window: ~/.copilot/session-state/<session>/events.jsonl. */
  private async copilotCliCandidates(): Promise<Candidate[]> {
    const dir = path.join(copilotHome(), 'session-state')
    const out: Candidate[] = []
    for (const entry of await listDir(dir)) {
      if (!entry.isDirectory()) continue
      const file = path.join(dir, entry.name, 'events.jsonl')
      const mtime = await mtimeOf(file)
      if (mtime === null) continue
      if (!this.cwds.has(file)) this.cwds.set(file, cwdOf(await firstLine(file).catch(() => '')))
      if (this.isInScope(this.cwds.get(file) ?? null)) out.push({ file, producer: 'copilot-cli', mtime })
    }
    return out
  }

  /** Follows this session (by id) instead of the latest one, while a canvas shows it; null to stop. */
  pin(sessionId: string | null) {
    this.pinned = sessionId
    void this.poll()
  }

  private async newest(): Promise<Candidate | null> {
    const all = (await Promise.all([this.claudeCandidates(), this.copilotCandidates(), this.copilotCliCandidates()])).flat()
    if (this.pinned) {
      const id = this.pinned
      const pinned = all.find(item => (item.producer === 'copilot-cli' ? path.basename(path.dirname(item.file)) : path.basename(item.file, '.jsonl')) === id)
      if (pinned) return pinned
      // A canvas session outside this window's folders: its Copilot CLI transcript, if any.
      const file = path.join(copilotHome(), 'session-state', id, 'events.jsonl')
      const mtime = await mtimeOf(file)
      if (mtime !== null) return { file, producer: 'copilot-cli', mtime }
    }
    return all.reduce<Candidate | null>((best, item) => (!best || item.mtime > best.mtime ? item : best), null)
  }

  private convert(raw: unknown[]): Entry[] {
    return this.converter ? this.converter.convert(raw as CopilotEntry[]) : (raw as Entry[])
  }

  private async poll() {
    if (this.isPolling) return
    this.isPolling = true
    try {
      const now = Date.now()
      const newest = await this.newest()
      if (newest && newest.file !== this.file) await this.switchTo(newest, now)
      else if (this.tail && this.model) {
        const raw = await this.tail.read()
        if (raw === null) {
          this.file = null
          this.tail = null
        } else if (raw.length > 0) {
          this.emit(this.model.feed(this.convert(raw), now))
          this.changeEmitter.fire()
        }
      }
      if (this.model) {
        if (this.producer === 'claude') await this.readSubagents()
        if (this.producer === 'copilot' && now - this.factsAt >= FACTS_MS) await this.readChatFacts(now)
        this.emit(this.model.tick(now))
      }
    } catch (error) {
      console.error('[agent-mods] transcript poll failed', error)
    } finally {
      this.isPolling = false
    }
  }

  private async switchTo(candidate: Candidate, now: number) {
    const previous = this.model
    const tail = new Tail(candidate.file)
    const model = new SessionModel()
    this.converter = candidate.producer === 'claude' ? null : new CopilotConverter()
    model.feed(this.convert((await tail.read()) ?? []), now)
    model.tick(now)
    this.file = candidate.file
    this.producer = candidate.producer
    this.tail = tail
    this.model = model
    this.subagents = new Map()
    this.activity.clear()
    this.factsAt = 0
    if (candidate.producer === 'copilot') await this.readChatFacts(now)
    const isNew = previous !== null && model.firstAt !== null && now - model.firstAt < NEW_SESSION_WINDOW_MS
    this.sessionEmitter.fire({ model, file: candidate.file, producer: candidate.producer, previous, isNew })
    this.changeEmitter.fire()
  }

  private emit(events: SessionEvent[]) {
    if (events.length === 0) return
    for (const event of events) {
      if (event.kind === 'agentEnd') event.model = this.activity.get(event.agent.id)?.model ?? null
    }
    this.eventsEmitter.fire(events)
    this.changeEmitter.fire()
  }

  /** The model and context used, from VS Code's own chat storage (flushed about once a minute). */
  private async readChatFacts(now: number) {
    this.factsAt = now
    const storage = this.workspaceStorage
    const model = this.model
    if (!storage || !model || !this.file) return
    const dir = path.join(storage, 'chatSessions')
    const id = path.basename(this.file, '.jsonl')
    let file: string | null = null
    for (const extension of ['.jsonl', '.json']) {
      if ((await mtimeOf(path.join(dir, `${id}${extension}`))) !== null) file = path.join(dir, `${id}${extension}`)
    }
    if (!file) {
      // The transcript id can differ from the chat id: take the chat written most recently.
      let best: { file: string; mtime: number } | null = null
      for (const entry of await listDir(dir)) {
        if (!entry.isFile() || !/\.jsonl?$/.test(entry.name)) continue
        const mtime = await mtimeOf(path.join(dir, entry.name))
        if (mtime !== null && (!best || mtime > best.mtime)) best = { file: path.join(dir, entry.name), mtime }
      }
      if (best && now - best.mtime < 30 * 60_000) file = best.file
    }
    if (!file) return
    try {
      const facts = factsOf(replay(await fs.readFile(file, 'utf8')))
      const changed = facts.model !== model.model || facts.contextTokens !== model.contextTokens || facts.tokenLimit !== model.tokenLimit
      if (facts.model) model.model = facts.model
      if (facts.contextTokens !== null) model.contextTokens = facts.contextTokens
      if (facts.tokenLimit !== null) model.tokenLimit = facts.tokenLimit
      if (changed) this.changeEmitter.fire()
    } catch {
      // Unreadable or mid-write: try again later.
    }
  }

  /** Claude Code sub-agent transcripts live in <project>/<session>/subagents/*.jsonl. */
  private async readSubagents() {
    const model = this.model
    const running = model?.runningAgents ?? []
    if (!this.file || !model || running.length === 0) return
    const dir = path.join(this.file.replace(/\.jsonl$/, ''), 'subagents')
    const earliest = Math.min(...running.map(agent => agent.startedAt)) - 5000
    let changed = false
    for (const entry of await listDir(dir)) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
      const file = path.join(dir, entry.name)
      let known = this.subagents.get(file)
      if (!known) {
        const mtime = await mtimeOf(file)
        if (mtime === null || mtime < earliest) continue
        known = { tail: new Tail(file), prompt: null, activity: { tool: null, model: null } }
        this.subagents.set(file, known)
      }
      const entries = ((await known.tail.read()) ?? []) as Entry[]
      for (const item of entries) {
        const content = item.message?.content
        if (item.type === 'user' && known.prompt === null) known.prompt = textOf(content).trim()
        if (item.type !== 'assistant') continue
        if (item.message?.model && item.message.model !== '<synthetic>') known.activity.model = item.message.model
        if (Array.isArray(content)) {
          const use = content.findLast(block => block?.type === 'tool_use') as { name?: string } | undefined
          if (use?.name) known.activity.tool = use.name
        }
        changed = true
      }
    }
    for (const agent of running) {
      const match = [...this.subagents.values()].find(sub => sub.prompt !== null && sub.prompt === agent.prompt.trim())
      if (match) this.activity.set(agent.id, match.activity)
    }
    if (changed) this.changeEmitter.fire()
  }
}
