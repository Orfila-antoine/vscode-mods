// Reads Claude Code transcripts (~/.claude/projects/<project>/<session>.jsonl) into the
// conversation model the mods need. Pure: no I/O, the clock is passed in.

import { isPush, pushLabel } from '../mods/cues/logic'

export type Block =
  | { type: 'text'; text: string }
  | { type: 'thinking'; thinking?: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; tool_use_id: string; content?: unknown; is_error?: boolean }
  | { type: string; [key: string]: unknown }

export type Usage = {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
}

export type Entry = {
  type?: string
  subtype?: string
  uuid?: string
  timestamp?: string
  sessionId?: string
  cwd?: string
  isSidechain?: boolean
  isMeta?: boolean
  isCompactSummary?: boolean
  durationMs?: number
  message?: { role?: string; model?: string; content?: string | Block[]; stop_reason?: string | null; usage?: Usage }
}

export type Message = { role: 'user' | 'assistant'; text: string }
/** One developer turn as mirror reads it: the request, the last answer, the failing tools. */
export type TurnSummary = { prompt: string; answer: string; failures: Map<string, { count: number; input: string }> }
export type ScreenRow = { role: 'user' | 'assistant'; text: string; toolUses: { tool: string; input: unknown }[]; toolResults?: unknown[] }

export type Turn = {
  id: string
  prompt: string
  startedAt: number
  isNotification: boolean
  answer: string
  pausedMs: number
  waitingSince: number | null
  model: string | null
  lastAt: number
  isClosable: boolean
}

export type AgentRun = {
  id: string
  description: string
  subagentType: string
  prompt: string
  startedAt: number
  endedAt: number | null
  isError: boolean
}

export type Todo = { id: string; content: string; status: 'pending' | 'in_progress' | 'completed' | string; since: number }

export type SessionEvent =
  | { kind: 'turnStart'; turn: Turn }
  | { kind: 'turnComplete'; turn: Turn; durS: number; isAborted: boolean; endedAt: number }
  | { kind: 'agentEnd'; agent: AgentRun; durS: number; model: string | null }
  | { kind: 'push'; label: string }
  | { kind: 'taskDone'; durS: number }

const AGENT_TOOLS = new Set(['Task', 'Agent'])
const WAITING_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode'])
const INTERRUPTED = /^\[Request interrupted by user/
const NOTIFICATION = /^\s*<(task-notification|system-reminder|scheduled-task|agent-message|cross-session)/i
// Turns end without a marker on older Claude Code versions: an answer with no pending
// tool and no new line for this long counts as complete.
export const IDLE_MS = 6000

export function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map(block => {
      if (typeof block === 'string') return block
      if (block && typeof block === 'object' && (block as Block).type === 'text') return String((block as { text?: unknown }).text ?? '')
      return ''
    })
    .join('')
}

const blocksOf = (content: unknown): Block[] =>
  Array.isArray(content) ? (content.filter(block => block && typeof block === 'object') as Block[]) : typeof content === 'string' ? [{ type: 'text', text: content }] : []

const timeOf = (entry: Entry, fallback: number) => {
  const parsed = entry.timestamp ? Date.parse(entry.timestamp) : NaN
  return Number.isFinite(parsed) ? parsed : fallback
}

// A slash command is stored as <command-name>/x</command-name><command-args>…</command-args>.
export function promptOf(raw: string): string | null {
  const text = raw.trim()
  if (!text) return null
  const name = /<command-name>\s*(\/?[^<\s]+)\s*<\/command-name>/.exec(text)
  if (name) {
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1]?.trim()
    const command = name[1]!.startsWith('/') ? name[1]! : `/${name[1]}`
    return args ? `${command} ${args}` : command
  }
  if (/^<(local-command-stdout|local-command-stderr|command-message|bash-input|bash-stdout|bash-stderr)>/.test(text)) return null
  return text
}

export class SessionModel {
  readonly messages: Message[] = []
  readonly screen: ScreenRow[] = []
  readonly history: TurnSummary[] = []
  readonly agents = new Map<string, AgentRun>()
  todos: Todo[] = []
  turn: Turn | null = null
  model: string | null = null
  contextTokens = 0
  /** The context window, when the producer reports it (Copilot does). */
  tokenLimit: number | null = null
  cwd: string | null = null
  firstAt: number | null = null
  private readonly pending = new Map<string, { name: string; input: Record<string, unknown>; at: number }>()
  private pushed: string | null = null
  private lastDoneAt: number | null = null
  private events: SessionEvent[] = []

  /** Feeds transcript entries; returns the events they produced. */
  feed(entries: readonly Entry[], now: number): SessionEvent[] {
    for (const entry of entries) this.apply(entry, now)
    return this.drain()
  }

  /** Closes a turn whose answer has been idle long enough. */
  tick(now: number): SessionEvent[] {
    const turn = this.turn
    if (turn && turn.isClosable && this.pending.size === 0 && now - turn.lastAt >= IDLE_MS) this.complete(turn.lastAt, false)
    return this.drain()
  }

  get runningAgents() {
    return [...this.agents.values()].filter(agent => agent.endedAt === null)
  }

  get lastAnswer() {
    return this.messages.findLast(message => message.role === 'assistant')?.text ?? ''
  }

  get isWorking() {
    return this.turn !== null
  }

  private drain() {
    const out = this.events
    this.events = []
    return out
  }

  private apply(entry: Entry, now: number) {
    if (!entry || typeof entry !== 'object') return
    const at = timeOf(entry, now)
    if (entry.cwd && !this.cwd) this.cwd = entry.cwd
    if (entry.isSidechain) return
    if (entry.type === 'system') {
      if (entry.subtype === 'turn_duration' && this.turn) this.complete(at, false)
      return
    }
    if (entry.type !== 'user' && entry.type !== 'assistant') return
    if (this.firstAt === null) this.firstAt = at
    if (entry.type === 'assistant') return this.applyAssistant(entry, at)
    return this.applyUser(entry, at)
  }

  private applyUser(entry: Entry, at: number) {
    const content = entry.message?.content
    const blocks = blocksOf(content)
    const results = blocks.filter(block => block.type === 'tool_result') as Extract<Block, { type: 'tool_result' }>[]
    if (results.length > 0) {
      for (const result of results) this.resolve(result, at)
      this.screen.push({ role: 'user', text: '', toolUses: [], toolResults: results })
      if (this.turn) {
        this.turn.lastAt = at
        this.turn.isClosable = false
      }
      return
    }
    if (entry.isMeta || entry.isCompactSummary) return
    const raw = textOf(content)
    if (INTERRUPTED.test(raw.trim())) {
      if (this.turn) this.complete(at, true)
      return
    }
    const prompt = promptOf(raw)
    if (prompt === null) return
    if (this.turn) this.complete(this.turn.lastAt, false)
    const isNotification = NOTIFICATION.test(prompt)
    if (!isNotification) {
      this.messages.push({ role: 'user', text: prompt })
      this.history.push({ prompt, answer: '', failures: new Map() })
      if (this.history.length > 20) this.history.shift()
      this.screen.push({ role: 'user', text: prompt, toolUses: [] })
    }
    this.todos = this.todos.filter(todo => todo.status !== 'completed')
    this.turn = {
      id: entry.uuid ?? `${at}`,
      prompt,
      startedAt: at,
      isNotification,
      answer: '',
      pausedMs: 0,
      waitingSince: null,
      model: this.model,
      lastAt: at,
      isClosable: false,
    }
    this.events.push({ kind: 'turnStart', turn: this.turn })
  }

  private applyAssistant(entry: Entry, at: number) {
    const message = entry.message ?? {}
    if (message.model && message.model !== '<synthetic>') this.model = message.model
    const usage = message.usage
    if (usage) {
      const tokens = (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.output_tokens ?? 0)
      if (tokens > 0) this.contextTokens = tokens
    }
    const blocks = blocksOf(message.content)
    const text = blocks
      .filter(block => block.type === 'text')
      .map(block => String((block as { text?: unknown }).text ?? ''))
      .join('')
    const uses = blocks.filter(block => block.type === 'tool_use') as Extract<Block, { type: 'tool_use' }>[]
    if (text.trim()) {
      const last = this.messages.at(-1)
      if (last?.role === 'assistant' && this.turn && this.turn.answer) last.text = `${last.text}\n\n${text}`
      else this.messages.push({ role: 'assistant', text })
    }
    this.screen.push({ role: 'assistant', text, toolUses: uses.map(use => ({ tool: use.name, input: use.input })) })
    for (const use of uses) this.start(use, at)
    const turn = this.turn
    if (!turn) return
    if (text.trim()) turn.answer = turn.answer ? `${turn.answer}\n\n${text}` : text
    const summary = this.history.at(-1)
    if (summary && !turn.isNotification && text.trim()) summary.answer = text
    if (this.model) turn.model = turn.model ?? this.model
    turn.lastAt = at
    turn.isClosable = uses.length === 0 && Boolean(text.trim())
    if (uses.length === 0 && message.stop_reason === 'end_turn' && this.pending.size === 0) this.complete(at, false)
  }

  private start(use: Extract<Block, { type: 'tool_use' }>, at: number) {
    const input = (use.input ?? {}) as Record<string, unknown>
    this.pending.set(use.id, { name: use.name, input, at })
    if (AGENT_TOOLS.has(use.name)) {
      this.agents.set(use.id, {
        id: use.id,
        description: String(input.description ?? 'agent'),
        subagentType: String(input.subagent_type ?? 'general-purpose'),
        prompt: String(input.prompt ?? ''),
        startedAt: at,
        endedAt: null,
        isError: false,
      })
    }
    if (WAITING_TOOLS.has(use.name) && this.turn && this.turn.waitingSince === null) this.turn.waitingSince = at
    if (use.name === 'TodoWrite' && Array.isArray(input.todos)) this.setTodos(input.todos as Record<string, unknown>[], at)
    if (use.name === 'TaskUpdate') this.updateTask(String(input.taskId ?? ''), String(input.status ?? ''), at)
  }

  private resolve(result: Extract<Block, { type: 'tool_result' }>, at: number) {
    const use = this.pending.get(result.tool_use_id)
    if (!use) return
    this.pending.delete(result.tool_use_id)
    const output = textOf(result.content)
    const isError = result.is_error === true
    const summary = this.history.at(-1)
    if (isError && summary && this.turn && !this.turn.isNotification) {
      const value = use.input.command ?? use.input.file_path ?? use.input.filePath ?? use.input.pattern ?? use.input.url
      const input = typeof value === 'string' ? (value.split('\n')[0] ?? '') : JSON.stringify(use.input)
      summary.failures.set(use.name, { count: (summary.failures.get(use.name)?.count ?? 0) + 1, input })
    }
    const agent = this.agents.get(result.tool_use_id)
    if (agent && agent.endedAt === null) {
      agent.endedAt = at
      agent.isError = isError
      this.events.push({ kind: 'agentEnd', agent, durS: Math.max(0, (at - agent.startedAt) / 1000), model: null })
    }
    if (WAITING_TOOLS.has(use.name) && this.turn && this.turn.waitingSince !== null) {
      this.turn.pausedMs += Math.max(0, at - this.turn.waitingSince)
      this.turn.waitingSince = null
    }
    if (use.name === 'Bash' && !isError && isPush(String(use.input.command ?? ''))) this.pushed = pushLabel(output)
    if (use.name === 'TaskCreate' && !isError) {
      const id = /#(\d+)/.exec(output)?.[1]
      if (id) this.todos.push({ id, content: String(use.input.subject ?? use.input.description ?? ''), status: 'pending', since: at })
    }
  }

  private finish(todo: Todo, at: number) {
    const from = todo.status === 'in_progress' ? todo.since : Math.max(todo.since, this.lastDoneAt ?? todo.since)
    this.lastDoneAt = at
    this.events.push({ kind: 'taskDone', durS: Math.max(0, (at - from) / 1000) })
  }

  private setTodos(raw: Record<string, unknown>[], at: number) {
    const before = new Map(this.todos.map(todo => [todo.content, todo]))
    this.todos = raw.map((item, i) => {
      const content = String(item.content ?? item.activeForm ?? `#${i + 1}`)
      const status = String(item.status ?? 'pending')
      const old = before.get(content)
      if (old && old.status !== 'completed' && status === 'completed') this.finish(old, at)
      return { id: String(i + 1), content, status, since: old && old.status === status ? old.since : at }
    })
  }

  private updateTask(id: string, status: string, at: number) {
    const todo = this.todos.find(item => item.id === id)
    if (!todo || !status || status === todo.status) return
    if (status === 'deleted') {
      this.todos = this.todos.filter(item => item !== todo)
      return
    }
    if (status === 'completed') this.finish(todo, at)
    todo.status = status
    todo.since = at
  }

  private complete(at: number, isAborted: boolean) {
    const turn = this.turn
    if (!turn) return
    this.turn = null
    if (turn.waitingSince !== null) turn.pausedMs += Math.max(0, at - turn.waitingSince)
    for (const agent of this.agents.values()) if (agent.endedAt === null) agent.endedAt = at
    this.pending.clear()
    const durS = Math.max(0, (at - turn.startedAt - turn.pausedMs) / 1000)
    this.events.push({ kind: 'turnComplete', turn, durS, isAborted, endedAt: at })
    if (this.pushed) {
      this.events.push({ kind: 'push', label: this.pushed })
      this.pushed = null
    }
  }
}

/** Splits a chunk of JSONL; returns parsed entries and the unfinished tail. */
export function splitLines(buffer: string): { entries: Entry[]; rest: string } {
  const lines = buffer.split('\n')
  const rest = lines.pop() ?? ''
  const entries: Entry[] = []
  for (const line of lines) {
    if (!line.trim()) continue
    try {
      entries.push(JSON.parse(line) as Entry)
    } catch {
      // A torn or foreign line: skip it.
    }
  }
  return { entries, rest }
}

/** Claude Code names a project folder after its cwd, every non-alphanumeric character as '-'. */
export const projectDirName = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, '-')
