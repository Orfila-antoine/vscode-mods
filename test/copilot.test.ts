import { describe, expect, test } from 'vitest'

import { buildHookFile, sessionContext } from '../src/hooks/copilot'
import { factsOf, replay } from '../src/transcript/chatSessions'
import { CopilotConverter, cwdOf, toClaudeTool, type CopilotEntry } from '../src/transcript/copilot'
import { SessionModel } from '../src/transcript/parse'

const T0 = Date.parse('2026-12-01T10:00:00.000Z')
const at = (s: number) => new Date(T0 + s * 1000).toISOString()
const line = (s: number, type: string, data: Record<string, unknown> = {}): CopilotEntry => ({ type, id: `${type}-${s}`, timestamp: at(s), data })

const run = (lines: CopilotEntry[]) => {
  const model = new SessionModel()
  const events = model.feed(new CopilotConverter().convert(lines), T0 + 120_000)
  return { model, events }
}

describe('Copilot transcripts', () => {
  test('a turn with a tool round then a text round completes with its answer, duration and cwd', () => {
    const { model, events } = run([
      line(0, 'session.start', { sessionId: 's', context: { cwd: '/work/app' } }),
      line(0, 'user.message', { content: 'fix the export button' }),
      line(1, 'assistant.turn_start', { turnId: '0' }),
      line(3, 'assistant.message', { content: 'Reading.', toolRequests: [{ toolCallId: 'c1', name: 'read_file', arguments: '{"filePath":"a.ts"}', type: 'function' }] }),
      line(3, 'tool.execution_start', { toolCallId: 'c1', toolName: 'read_file', arguments: { filePath: 'a.ts' } }),
      line(4, 'tool.execution_complete', { toolCallId: 'c1', success: true, result: { content: 'code' } }),
      line(4, 'assistant.turn_end', { turnId: '0' }),
      line(5, 'assistant.turn_start', { turnId: '1' }),
      line(12, 'assistant.message', { content: 'Fixed.\n\nNext: run the export test', toolRequests: [] }),
      line(12, 'assistant.turn_end', { turnId: '1' }),
    ])
    expect(events.map(event => event.kind)).toEqual(['turnStart', 'turnComplete'])
    const done = events[1]
    expect(done?.kind === 'turnComplete' && done.durS).toBe(12)
    expect(done?.kind === 'turnComplete' && done.turn.answer).toContain('Next: run the export test')
    expect(model.cwd).toBe('/work/app')
    expect(model.isWorking).toBe(false)
  })

  test('a round that ends on tool calls keeps the turn open', () => {
    const { model } = run([
      line(0, 'user.message', { content: 'go' }),
      line(1, 'assistant.turn_start'),
      line(2, 'assistant.message', { content: 'Running.', toolRequests: [{ toolCallId: 't', name: 'run_in_terminal', arguments: '{"command":"npm test"}' }] }),
      line(3, 'tool.execution_complete', { toolCallId: 't', success: true, result: { content: 'ok' } }),
      line(3, 'assistant.turn_end'),
    ])
    expect(model.isWorking).toBe(true)
  })

  test('runSubagent runs as a sub-agent, manage_todo_list as tasks, git push in the terminal as a push', () => {
    const { model, events } = run([
      line(0, 'user.message', { content: 'ship it' }),
      line(1, 'assistant.turn_start'),
      line(1, 'assistant.message', {
        content: '',
        toolRequests: [
          { toolCallId: 'a', name: 'runSubagent', arguments: JSON.stringify({ description: 'explore export', prompt: 'find it', agentName: 'Explore' }) },
          { toolCallId: 'd', name: 'manage_todo_list', arguments: JSON.stringify({ todoList: [{ id: 1, title: 'Fix', status: 'in-progress' }, { id: 2, title: 'Test', status: 'not-started' }] }) },
        ],
      }),
    ])
    expect(model.runningAgents.map(agent => [agent.subagentType, agent.description])).toEqual([['Explore', 'explore export']])
    expect(model.todos.map(todo => [todo.content, todo.status])).toEqual([
      ['Fix', 'in_progress'],
      ['Test', 'pending'],
    ])
    expect(events.map(event => event.kind)).toEqual(['turnStart'])
    const more = model.feed(
      new CopilotConverter().convert([
        line(30, 'tool.execution_complete', { toolCallId: 'a', success: true, result: { content: 'found' } }),
        line(31, 'assistant.message', { content: '', toolRequests: [{ toolCallId: 'p', name: 'run_in_terminal', arguments: '{"command":"git push origin main"}' }] }),
        line(33, 'tool.execution_complete', { toolCallId: 'p', success: true, result: { content: 'To github.com:me/x.git\n   af68d1d..9199dfc  main -> main' } }),
        line(34, 'assistant.turn_start'),
        line(35, 'assistant.message', { content: 'Pushed.', toolRequests: [] }),
        line(35, 'assistant.turn_end'),
      ]),
      T0,
    )
    expect(more.map(event => event.kind)).toEqual(['agentEnd', 'turnComplete', 'push'])
  })

  test('tool names map to the ones the mods know', () => {
    expect(toClaudeTool('task', { description: 'x', agent_type: 'explore', prompt: 'p' })).toEqual({ name: 'Task', input: { description: 'x', subagent_type: 'explore', prompt: 'p' } })
    expect(toClaudeTool('search_subagent', '{"description":"look"}').input.subagent_type).toBe('search')
    expect(toClaudeTool('update_todo', { todos: '- [x] one\n- [ ] two' })).toEqual({
      name: 'TodoWrite',
      input: { todos: [{ content: 'one', status: 'completed' }, { content: 'two', status: 'pending' }] },
    })
    expect(toClaudeTool('vscode_askQuestions', {}).name).toBe('AskUserQuestion')
    expect(toClaudeTool('bash', { command: 'ls' }).name).toBe('Bash')
  })

  test('the cwd of a Copilot CLI session comes from its first line', () => {
    expect(cwdOf(JSON.stringify(line(0, 'session.start', { context: { cwd: '/w' } })))).toBe('/w')
    expect(cwdOf('not json')).toBeNull()
  })
})

describe('VS Code chat storage', () => {
  test('the mutation log replays to the latest request facts', () => {
    const log = [
      { kind: 0, v: { version: 3, requests: [] } },
      { kind: 2, k: ['requests'], v: [{ requestId: 'r1', modelId: 'copilot/claude-opus-4.5', contextUsage: { currentTokens: 1000, tokenLimit: 200000 } }] },
      { kind: 2, k: ['requests'], v: [{ requestId: 'r2', modelId: 'copilot/claude-sonnet-4.5' }] },
      { kind: 1, k: ['requests', 1, 'contextUsage'], v: { currentTokens: 120000, tokenLimit: 128000 } },
      { kind: 3, k: ['requests', 0, 'modelId'] },
    ]
      .map(entry => JSON.stringify(entry))
      .join('\n')
    expect(factsOf(replay(log))).toEqual({ model: 'copilot/claude-sonnet-4.5', contextTokens: 120000, tokenLimit: 128000 })
  })

  test('a push with i truncates first, the old whole-file format still reads', () => {
    const state = replay([{ kind: 0, v: { requests: [1, 2, 3] } }, { kind: 2, k: ['requests'], v: [9], i: 1 }].map(entry => JSON.stringify(entry)).join('\n')) as { requests: number[] }
    expect(state.requests).toEqual([1, 9])
    expect(factsOf(replay(JSON.stringify({ requests: [{ modelId: 'gpt-5', promptTokens: 42 }] })))).toEqual({ model: 'gpt-5', contextTokens: 42, tokenLimit: null })
  })
})

describe('Copilot hooks file', () => {
  test('flush hooks only exit, and the cues ride on sessionStart only when asked', () => {
    const plain = buildHookFile(false)
    expect(plain.version).toBe(1)
    expect(Object.keys(plain.hooks).sort()).toEqual(['agentStop', 'postToolUse', 'postToolUseFailure', 'sessionStart', 'subagentStart', 'subagentStop', 'userPromptSubmitted'])
    expect(plain.hooks.agentStop?.[0]?.command).toBe('exit 0')
    expect(plain.hooks.sessionStart?.[0]?.command).toBe('exit 0')
    const withCues = buildHookFile(true).hooks.sessionStart?.[0]
    expect(withCues?.bash).toContain(sessionContext())
    expect(withCues?.powershell).toContain(sessionContext())
    expect(sessionContext().includes("'")).toBe(false)
    expect(JSON.parse(sessionContext()).additionalContext).toContain('Next:')
  })
})
