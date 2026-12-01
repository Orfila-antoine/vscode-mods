// Turns GitHub Copilot transcripts into the Claude Code entries SessionModel reads, so every mod
// works on both. Two producers share this format:
// - Copilot Chat in VS Code: <workspaceStorage>/<hash>/GitHub.copilot-chat/transcripts/<session>.jsonl,
//   written only while chat hooks are configured, and flushed each time a hook runs;
// - Copilot CLI and the Agents window: ~/.copilot/session-state/<session>/events.jsonl.
// Entry types: session.start, user.message, assistant.turn_start, assistant.message,
// tool.execution_start, tool.execution_complete, assistant.turn_end. Pure: no I/O.

import type { Block, Entry } from './parse'

export type CopilotEntry = { type?: string; id?: string; timestamp?: string; data?: Record<string, unknown> }

const STATUS: Record<string, string> = { 'not-started': 'pending', 'in-progress': 'in_progress', completed: 'completed' }

const parseArgs = (raw: unknown): Record<string, unknown> => {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>
  if (typeof raw !== 'string') return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** A markdown checklist ("- [x] done", "- [ ] todo") as Claude Code todos. */
function checklist(text: string) {
  return text.split('\n').flatMap(line => {
    const found = /^\s*[-*]\s*\[([ xX~>-])\]\s*(.+)$/.exec(line)
    if (!found) return []
    const mark = found[1]!.toLowerCase()
    return [{ content: found[2]!.trim(), status: mark === 'x' ? 'completed' : mark === ' ' ? 'pending' : 'in_progress' }]
  })
}

/** Copilot tool calls under the Claude Code names the mods understand. */
export function toClaudeTool(name: string, raw: unknown): { name: string; input: Record<string, unknown> } {
  const args = parseArgs(raw)
  const lower = name.toLowerCase()
  if (lower === 'runsubagent' || lower === 'task' || lower.endsWith('_subagent')) {
    return {
      name: 'Task',
      input: {
        description: String(args.description ?? args.name ?? name),
        subagent_type: String(args.agentName ?? args.agent_type ?? (lower.endsWith('_subagent') ? lower.replace(/_subagent$/, '') : 'general-purpose')),
        prompt: String(args.prompt ?? ''),
      },
    }
  }
  if (lower === 'manage_todo_list' && Array.isArray(args.todoList)) {
    const todos = (args.todoList as Record<string, unknown>[]).map(todo => ({ content: String(todo.title ?? ''), status: STATUS[String(todo.status)] ?? 'pending' }))
    return { name: 'TodoWrite', input: { todos } }
  }
  if (lower === 'manage_todo_list') return { name: 'TodoRead', input: args }
  if (lower === 'update_todo' && typeof args.todos === 'string') return { name: 'TodoWrite', input: { todos: checklist(args.todos) } }
  if (lower === 'run_in_terminal' || lower === 'bash' || lower === 'powershell') return { name: 'Bash', input: { ...args, command: String(args.command ?? '') } }
  if (lower === 'vscode_askquestions' || lower === 'ask_user' || lower === 'askquestions') return { name: 'AskUserQuestion', input: args }
  return { name, input: args }
}

/** Converts Copilot transcript lines, keeping what a round needs to tell a final answer. */
export class CopilotConverter {
  private cwd: string | undefined
  private roundHadTools = false
  private roundHadText = false
  private readonly started = new Set<string>()

  convert(lines: readonly CopilotEntry[]): Entry[] {
    return lines.flatMap(line => this.one(line))
  }

  private base(line: CopilotEntry): Pick<Entry, 'timestamp' | 'cwd' | 'uuid'> {
    return { timestamp: line.timestamp, cwd: this.cwd, uuid: line.id }
  }

  private one(line: CopilotEntry): Entry[] {
    const data = line.data ?? {}
    switch (line.type) {
      case 'session.start': {
        const context = (data.context ?? {}) as Record<string, unknown>
        if (typeof context.cwd === 'string') this.cwd = context.cwd
        return []
      }
      case 'user.message': {
        const content = typeof data.content === 'string' ? data.content : ''
        return content.trim() ? [{ ...this.base(line), type: 'user', message: { role: 'user', content } }] : []
      }
      case 'assistant.turn_start':
        this.roundHadTools = false
        this.roundHadText = false
        return []
      case 'assistant.message': {
        const content = typeof data.content === 'string' ? data.content : ''
        const requests = Array.isArray(data.toolRequests) ? (data.toolRequests as Record<string, unknown>[]) : []
        const blocks: Block[] = []
        if (content.trim()) blocks.push({ type: 'text', text: content })
        for (const request of requests) {
          const id = String(request.toolCallId ?? '')
          if (!id) continue
          this.started.add(id)
          const tool = toClaudeTool(String(request.name ?? ''), request.arguments)
          blocks.push({ type: 'tool_use', id, name: tool.name, input: tool.input })
        }
        if (blocks.some(block => block.type === 'tool_use')) this.roundHadTools = true
        if (content.trim()) this.roundHadText = true
        return blocks.length ? [{ ...this.base(line), type: 'assistant', message: { role: 'assistant', content: blocks } }] : []
      }
      case 'tool.execution_start': {
        // Copilot CLI may log a tool without listing it in toolRequests.
        const id = String(data.toolCallId ?? '')
        if (!id || this.started.has(id)) return []
        this.started.add(id)
        this.roundHadTools = true
        const tool = toClaudeTool(String(data.toolName ?? ''), data.arguments)
        return [{ ...this.base(line), type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: tool.name, input: tool.input }] } }]
      }
      case 'tool.execution_complete': {
        const id = String(data.toolCallId ?? '')
        if (!id) return []
        const result = (data.result ?? {}) as Record<string, unknown>
        const content = typeof result.content === 'string' ? result.content : typeof data.error === 'string' ? data.error : ''
        return [{ ...this.base(line), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: data.success === false }] } }]
      }
      case 'assistant.turn_end':
        // A round that ends on text with no tool call is the answer: the turn is complete.
        return this.roundHadText && !this.roundHadTools ? [{ ...this.base(line), type: 'system', subtype: 'turn_duration' }] : []
      default:
        return []
    }
  }
}

/** The cwd a Copilot transcript was started in, from its session.start line. */
export function cwdOf(firstLine: string): string | null {
  try {
    const parsed = JSON.parse(firstLine) as CopilotEntry
    const context = (parsed.data?.context ?? {}) as Record<string, unknown>
    return parsed.type === 'session.start' && typeof context.cwd === 'string' ? context.cwd : null
  } catch {
    return null
  }
}
