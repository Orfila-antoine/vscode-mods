import { describe, expect, test } from 'vitest'

import { IDLE_MS, SessionModel, projectDirName, promptOf, splitLines, type Entry } from '../src/transcript/parse'

const T0 = Date.parse('2026-12-01T10:00:00.000Z')
const at = (s: number) => new Date(T0 + s * 1000).toISOString()

const user = (s: number, content: Entry['message'] extends infer M ? (M extends { content?: infer C } ? C : never) : never, extra: Partial<Entry> = {}): Entry => ({
  type: 'user',
  uuid: `u${s}`,
  timestamp: at(s),
  cwd: '/work/app',
  message: { role: 'user', content },
  ...extra,
})
const assistant = (s: number, content: unknown[], extra: { stop_reason?: string | null; model?: string; usage?: Record<string, number> } = {}): Entry => ({
  type: 'assistant',
  timestamp: at(s),
  message: { role: 'assistant', model: extra.model ?? 'claude-opus-5-5', content: content as never, stop_reason: extra.stop_reason ?? null, usage: extra.usage },
})
const text = (value: string) => ({ type: 'text', text: value })
const use = (id: string, name: string, input: unknown) => ({ type: 'tool_use', id, name, input })
const result = (id: string, content: string, isError = false) => ({ type: 'tool_result', tool_use_id: id, content, is_error: isError })

describe('prompts', () => {
  test('a slash command reads as /name args, command output is not a prompt', () => {
    expect(promptOf('<command-message>review is running…</command-message>\n<command-name>/review</command-name>\n<command-args>src/auth</command-args>')).toBe(
      '/review src/auth',
    )
    expect(promptOf('<local-command-stdout>Set model to opus</local-command-stdout>')).toBeNull()
    expect(promptOf('  fix the login  ')).toBe('fix the login')
  })

  test('project folders are named after the cwd', () => {
    expect(projectDirName('/home/antoine/my.app')).toBe('-home-antoine-my-app')
    expect(projectDirName('C:\\Users\\a\\repo')).toBe('C--Users-a-repo')
  })

  test('a torn last line waits for the next chunk', () => {
    const { entries, rest } = splitLines('{"type":"user"}\nnot json\n{"type":"assis')
    expect(entries).toEqual([{ type: 'user' }])
    expect(rest).toBe('{"type":"assis')
  })
})

describe('turns', () => {
  test('a turn starts on the prompt and completes on end_turn, with its answer and duration', () => {
    const model = new SessionModel()
    const events = model.feed(
      [
        user(0, 'fix the login bug'),
        assistant(5, [use('t1', 'Read', { file_path: 'a.ts' })]),
        user(6, [result('t1', 'file')]),
        assistant(20, [text('Fixed.\n\nNext: run the tests')], { stop_reason: 'end_turn', usage: { input_tokens: 10, cache_read_input_tokens: 90_000, output_tokens: 100 } }),
      ],
      T0 + 30_000,
    )
    expect(events.map(event => event.kind)).toEqual(['turnStart', 'turnComplete'])
    const done = events[1]
    expect(done?.kind === 'turnComplete' && done.durS).toBe(20)
    expect(done?.kind === 'turnComplete' && done.turn.answer).toContain('Next: run the tests')
    expect(model.contextTokens).toBe(90_110)
    expect(model.isWorking).toBe(false)
    expect(model.messages.map(message => message.role)).toEqual(['user', 'assistant'])
  })

  test('without an end marker the turn completes once the answer has been idle', () => {
    const model = new SessionModel()
    model.feed([user(0, 'hello'), assistant(3, [text('Hi!')])], T0 + 3000)
    expect(model.tick(T0 + 3000 + IDLE_MS - 1)).toEqual([])
    const events = model.tick(T0 + 3000 + IDLE_MS)
    expect(events.map(event => event.kind)).toEqual(['turnComplete'])
  })

  test('a pending tool keeps the turn open however long it runs', () => {
    const model = new SessionModel()
    model.feed([user(0, 'run it'), assistant(1, [text('Running.'), use('b', 'Bash', { command: 'npm test' })])], T0)
    expect(model.tick(T0 + 10 * IDLE_MS)).toEqual([])
    expect(model.isWorking).toBe(true)
  })

  test('the turn_duration marker completes the turn', () => {
    const model = new SessionModel()
    const events = model.feed([user(0, 'hi'), assistant(2, [text('Hello')]), { type: 'system', subtype: 'turn_duration', timestamp: at(2), durationMs: 2000 }], T0)
    expect(events.map(event => event.kind)).toEqual(['turnStart', 'turnComplete'])
  })

  test('an interruption completes the turn as aborted', () => {
    const model = new SessionModel()
    const events = model.feed([user(0, 'long task'), assistant(2, [use('x', 'Bash', { command: 'sleep 100' })]), user(4, [text('[Request interrupted by user]')])], T0)
    const done = events.at(-1)
    expect(done?.kind === 'turnComplete' && done.isAborted).toBe(true)
  })

  test('time waiting for an AskUserQuestion answer is not counted', () => {
    const model = new SessionModel()
    const events = model.feed(
      [
        user(0, 'pick one'),
        assistant(2, [use('q', 'AskUserQuestion', { questions: [] })]),
        user(62, [result('q', 'A')]),
        assistant(70, [text('Done')], { stop_reason: 'end_turn' }),
      ],
      T0,
    )
    const done = events.at(-1)
    expect(done?.kind === 'turnComplete' && done.durS).toBe(10)
  })

  test('meta lines, sidechains and notifications do not become developer messages', () => {
    const model = new SessionModel()
    model.feed(
      [
        user(0, 'Caveat: local commands', { isMeta: true }),
        user(1, 'sub-agent prompt', { isSidechain: true }),
        user(2, '<task-notification>agent done</task-notification>'),
      ],
      T0,
    )
    expect(model.messages).toEqual([])
    expect(model.turn?.isNotification).toBe(true)
  })
})

describe('agents, tasks and pushes', () => {
  test('a sub-agent runs from its Task call to its result', () => {
    const model = new SessionModel()
    model.feed([user(0, 'explore'), assistant(1, [use('a1', 'Task', { description: 'explore auth', subagent_type: 'Explore', prompt: 'find auth' })])], T0)
    expect(model.runningAgents.map(agent => agent.subagentType)).toEqual(['Explore'])
    const events = model.feed([user(31, [result('a1', 'found it')])], T0)
    const ended = events.find(event => event.kind === 'agentEnd')
    expect(ended?.kind === 'agentEnd' && ended.durS).toBe(30)
    expect(model.runningAgents).toEqual([])
  })

  test('the Agent tool counts as a sub-agent too', () => {
    const model = new SessionModel()
    model.feed([user(0, 'go'), assistant(1, [use('a2', 'Agent', { description: 'review', prompt: 'review it' })])], T0)
    expect(model.runningAgents).toHaveLength(1)
  })

  test('TodoWrite tracks progress and learns task durations', () => {
    const model = new SessionModel()
    const todos = (a: string, b: string) => [
      { content: 'one', status: a },
      { content: 'two', status: b },
    ]
    model.feed([user(0, 'do two things'), assistant(1, [use('w1', 'TodoWrite', { todos: todos('in_progress', 'pending') })]), user(1, [result('w1', 'ok')])], T0)
    const events = model.feed([assistant(41, [use('w2', 'TodoWrite', { todos: todos('completed', 'in_progress') })])], T0)
    const done = events.find(event => event.kind === 'taskDone')
    expect(done?.kind === 'taskDone' && done.durS).toBe(40)
    expect(model.todos.map(todo => todo.status)).toEqual(['completed', 'in_progress'])
  })

  test('TaskCreate and TaskUpdate track progress', () => {
    const model = new SessionModel()
    model.feed([user(0, 'plan'), assistant(1, [use('c1', 'TaskCreate', { subject: 'Build' })]), user(2, [result('c1', 'Task #1 created successfully: Build')])], T0)
    expect(model.todos).toHaveLength(1)
    const events = model.feed([assistant(3, [use('u1', 'TaskUpdate', { taskId: '1', status: 'in_progress' })]), assistant(13, [use('u2', 'TaskUpdate', { taskId: '1', status: 'completed' })])], T0)
    const done = events.find(event => event.kind === 'taskDone')
    expect(done?.kind === 'taskDone' && done.durS).toBe(10)
  })

  test('a successful git push is announced once the turn ends', () => {
    const model = new SessionModel()
    const events = model.feed(
      [
        user(0, 'push it'),
        assistant(1, [use('p', 'Bash', { command: 'cd repo && git push origin main' })]),
        user(3, [result('p', 'To github.com:me/x.git\n   af68d1d..9199dfc  main -> main')]),
        assistant(4, [text('Pushed.')], { stop_reason: 'end_turn' }),
      ],
      T0,
    )
    expect(events.map(event => event.kind)).toEqual(['turnStart', 'turnComplete', 'push'])
    const push = events.at(-1)
    expect(push?.kind === 'push' && push.label).toBe('pushed 9199dfc -> main')
  })

  test('a failed push is not announced', () => {
    const model = new SessionModel()
    const events = model.feed(
      [user(0, 'push'), assistant(1, [use('p', 'Bash', { command: 'git push' })]), user(3, [result('p', 'rejected', true)]), assistant(4, [text('Rejected.')], { stop_reason: 'end_turn' })],
      T0,
    )
    expect(events.some(event => event.kind === 'push')).toBe(false)
  })
})
