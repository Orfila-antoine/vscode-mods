import * as vscode from 'vscode'

/**
 * Puts a prompt where the developer sends it from. VS Code lets an extension fill the chat
 * input but not read it, and nothing here ever presses Enter.
 */
export async function fillChat(text: string, options: { newChat?: boolean } = {}): Promise<'chat' | 'clipboard'> {
  const mode = vscode.workspace.getConfiguration('claudeMods').get<string>('insertMode')
  if (mode !== 'clipboard') {
    try {
      if (options.newChat) await vscode.commands.executeCommand('workbench.action.chat.newChat')
      await vscode.commands.executeCommand('workbench.action.chat.open', { query: text, isPartialQuery: true })
      return 'chat'
    } catch {
      // No chat in this VS Code build: fall back to the clipboard.
    }
  }
  await vscode.env.clipboard.writeText(text)
  vscode.window.setStatusBarMessage('$(clippy) Prompt copied: paste it in the chat', 4000)
  return 'clipboard'
}

export const toast = (message: string) => void vscode.window.showInformationMessage(message)
