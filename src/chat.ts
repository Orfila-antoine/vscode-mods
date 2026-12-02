import * as vscode from 'vscode'

/**
 * Puts a prompt where the developer sends it from. VS Code lets an extension fill the chat
 * input but not read it, and nothing here ever presses Enter.
 */
export async function fillChat(text: string, options: { newChat?: boolean } = {}): Promise<'chat' | 'clipboard'> {
  const mode = vscode.workspace.getConfiguration('agentMods').get<string>('insertMode')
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

export type Origin = 'view' | 'canvas'
let canvasSender: ((text: string) => boolean) | null = null

/** Registers how a prompt reaches the session of a connected Agent Mods canvas. */
export function setCanvasSender(sender: ((text: string) => boolean) | null) {
  canvasSender = sender
}

/**
 * Delivers a prompt the developer clicked. From the canvas, the click sends it into the canvas's
 * session (the SDK can send but not fill a composer); from VS Code, it fills the chat input.
 */
export async function deliver(text: string, origin: Origin): Promise<'session' | 'chat' | 'clipboard'> {
  if (origin === 'canvas' && canvasSender?.(text)) return 'session'
  return fillChat(text)
}

export const toast = (message: string) => void vscode.window.showInformationMessage(message)
