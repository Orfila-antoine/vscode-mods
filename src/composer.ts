import * as vscode from 'vscode'

// Reads and writes the chat input (the composer) of VS Code chat and the Agents window, which
// extensions cannot reach through an API: focus it, select all, then copy or type. Typing into
// the wrong place would overwrite a file, so every write is watched and undone if any document
// other than a chat input changed.

const CHAT_INPUT_SCHEME = 'chatSessionInput'
const SETTLE_MS = 150
const SENTINEL = '⁣agent-mods-empty⁣'

const run = (command: string, ...args: unknown[]) => vscode.commands.executeCommand(command, ...args)
const settle = () => new Promise(resolve => setTimeout(resolve, SETTLE_MS))

/** Replaces the composer's text; false when it could not be done safely. */
export async function writeComposer(text: string): Promise<boolean> {
  const touched: vscode.TextDocument[] = []
  const watch = vscode.workspace.onDidChangeTextDocument(event => {
    if (event.document.uri.scheme !== CHAT_INPUT_SCHEME && event.contentChanges.length > 0) touched.push(event.document)
  })
  try {
    await run('workbench.action.chat.focusInput')
    await run('editor.action.selectAll')
    await run('type', { text })
    await settle()
  } catch {
    return false
  } finally {
    watch.dispose()
  }
  if (touched.length > 0) {
    // Focus was not in a chat input: take the typing back out of that document.
    await run('undo')
    return false
  }
  return true
}

/** The composer's current text, through the clipboard, which is restored afterwards. */
export async function readComposer(): Promise<string | null> {
  const saved = await vscode.env.clipboard.readText()
  try {
    await vscode.env.clipboard.writeText(SENTINEL)
    await run('workbench.action.chat.focusInput')
    await run('editor.action.selectAll')
    await run('editor.action.clipboardCopyAction')
    await settle()
    const copied = await vscode.env.clipboard.readText()
    await run('cursorBottom')
    return copied === SENTINEL ? '' : copied.replace(/\r?\n$/, '')
  } catch {
    return null
  } finally {
    await vscode.env.clipboard.writeText(saved)
  }
}
