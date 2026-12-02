import { beforeEach, expect, test, vi } from 'vitest'

// A fake of the few VS Code APIs the composer uses.
const state = vi.hoisted(() => ({
  calls: [] as string[],
  clipboard: 'saved clipboard',
  composer: 'fix the export button',
  focus: 'chat' as 'chat' | 'file',
  listeners: [] as ((event: unknown) => void)[],
}))

vi.mock('vscode', () => ({
  commands: {
    executeCommand: async (command: string, args?: { text?: string }) => {
      state.calls.push(command)
      if (command === 'editor.action.clipboardCopyAction') state.clipboard = state.focus === 'chat' ? state.composer : 'the whole file'
      if (command === 'type') {
        const uri = { scheme: state.focus === 'chat' ? 'chatSessionInput' : 'file' }
        if (state.focus === 'chat') state.composer = args?.text ?? ''
        for (const listener of state.listeners) listener({ document: { uri }, contentChanges: [{}] })
      }
    },
  },
  env: { clipboard: { readText: async () => state.clipboard, writeText: async (text: string) => void (state.clipboard = text) } },
  workspace: {
    onDidChangeTextDocument: (listener: (event: unknown) => void) => {
      state.listeners.push(listener)
      return { dispose: () => state.listeners.splice(state.listeners.indexOf(listener), 1) }
    },
  },
}))

const { readComposer, writeComposer } = await import('../src/composer')

beforeEach(() => {
  state.calls = []
  state.clipboard = 'saved clipboard'
  state.composer = 'fix the export button'
  state.focus = 'chat'
})

test('reading the chat input goes through the clipboard and restores it', async () => {
  expect(await readComposer()).toBe('fix the export button')
  expect(state.clipboard).toBe('saved clipboard')
  expect(state.calls).toEqual(['workbench.action.chat.focusInput', 'editor.action.selectAll', 'editor.action.clipboardCopyAction', 'cursorBottom'])
})

test('writing replaces the chat input', async () => {
  expect(await writeComposer('Fix the export button: an empty body exports everything.')).toBe(true)
  expect(state.composer).toBe('Fix the export button: an empty body exports everything.')
  expect(state.calls).not.toContain('undo')
})

test('typing that lands in a file is undone and reported', async () => {
  state.focus = 'file'
  expect(await writeComposer('oops')).toBe(false)
  expect(state.calls.at(-1)).toBe('undo')
  expect(state.composer).toBe('fix the export button')
})
