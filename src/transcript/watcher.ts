import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as vscode from 'vscode'

import { SessionModel, projectDirName, splitLines, textOf, type Entry, type SessionEvent } from './parse'

const POLL_MS = 1000
const NEW_SESSION_WINDOW_MS = 3 * 60_000
const MAX_CHUNK = 8 * 1024 * 1024

export type Activity = { tool: string | null; model: string | null }
export type SessionChange = { model: SessionModel; file: string; previous: SessionModel | null; isNew: boolean }

class Tail {
  offset = 0
  rest = ''
  constructor(readonly file: string) {}

  async read(): Promise<Entry[] | null> {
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
      const entries: Entry[] = []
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

export function transcriptsRoot(): string {
  const configured = vscode.workspace.getConfiguration('claudeMods').get<string>('transcriptsDir')?.trim()
  if (configured) return configured.replace(/^~(?=$|[\\/])/, os.homedir())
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

/** Follows the latest Claude Code session of the workspace and turns its transcript into events. */
export class TranscriptWatcher implements vscode.Disposable {
  private readonly sessionEmitter = new vscode.EventEmitter<SessionChange>()
  private readonly eventsEmitter = new vscode.EventEmitter<SessionEvent[]>()
  private readonly changeEmitter = new vscode.EventEmitter<void>()
  readonly onSession = this.sessionEmitter.event
  readonly onEvents = this.eventsEmitter.event
  readonly onChange = this.changeEmitter.event

  model: SessionModel | null = null
  file: string | null = null
  readonly activity = new Map<string, Activity>()
  private tail: Tail | null = null
  private subagents = new Map<string, SubagentTail>()
  private timer: NodeJS.Timeout | undefined
  private isPolling = false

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

  private async projectDirs(root: string): Promise<string[]> {
    const dirs = (await listDir(root)).filter(entry => entry.isDirectory()).map(entry => entry.name)
    const scope = vscode.workspace.getConfiguration('claudeMods').get<string>('sessionScope')
    const folders = vscode.workspace.workspaceFolders ?? []
    if (scope === 'any' || folders.length === 0) return dirs.map(name => path.join(root, name))
    const prefixes = folders.map(folder => projectDirName(folder.uri.fsPath))
    // A folder's own sessions, plus those started in its subfolders and worktrees.
    return dirs.filter(name => prefixes.some(prefix => name === prefix || name.startsWith(`${prefix}-`))).map(name => path.join(root, name))
  }

  private async newest(): Promise<string | null> {
    let best: { file: string; mtime: number } | null = null
    for (const dir of await this.projectDirs(transcriptsRoot())) {
      for (const entry of await listDir(dir)) {
        if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
        const file = path.join(dir, entry.name)
        try {
          const { mtimeMs } = await fs.stat(file)
          if (!best || mtimeMs > best.mtime) best = { file, mtime: mtimeMs }
        } catch {
          // Gone between readdir and stat.
        }
      }
    }
    return best?.file ?? null
  }

  private async poll() {
    if (this.isPolling) return
    this.isPolling = true
    try {
      const now = Date.now()
      const newest = await this.newest()
      if (newest && newest !== this.file) await this.switchTo(newest, now)
      else if (this.tail && this.model) {
        const entries = await this.tail.read()
        if (entries === null) {
          this.file = null
          this.tail = null
        } else if (entries.length > 0) {
          this.emit(this.model.feed(entries, now))
          this.changeEmitter.fire()
        }
      }
      if (this.model) {
        await this.readSubagents()
        this.emit(this.model.tick(now))
      }
    } catch (error) {
      console.error('[claude-mods] transcript poll failed', error)
    } finally {
      this.isPolling = false
    }
  }

  private async switchTo(file: string, now: number) {
    const previous = this.model
    const tail = new Tail(file)
    const model = new SessionModel()
    const entries = (await tail.read()) ?? []
    model.feed(entries, now)
    model.tick(now)
    this.file = file
    this.tail = tail
    this.model = model
    this.subagents = new Map()
    this.activity.clear()
    const isNew = previous !== null && model.firstAt !== null && now - model.firstAt < NEW_SESSION_WINDOW_MS
    this.sessionEmitter.fire({ model, file, previous, isNew })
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

  /** Sub-agent transcripts live in <project>/<session>/subagents/*.jsonl. */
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
        try {
          if ((await fs.stat(file)).mtimeMs < earliest) continue
        } catch {
          continue
        }
        known = { tail: new Tail(file), prompt: null, activity: { tool: null, model: null } }
        this.subagents.set(file, known)
      }
      const entries = (await known.tail.read()) ?? []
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
