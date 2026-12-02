import * as vscode from 'vscode'

import { writeComposer } from './composer'
import { log } from './log'

const isAgentsWindow = () => (vscode.workspace as { isAgentManaged?: boolean }).isAgentManaged === true

async function openChatWith(text: string) {
  await vscode.commands.executeCommand('workbench.action.chat.open', { query: text, isPartialQuery: true })
}

/**
 * Puts a prompt in the chat input, where the developer sends it from; nothing here ever presses
 * Enter. agentMods.insertMode: "chat" opens the chat with the prompt as a partial query (editor
 * windows), "type" focuses the composer and types it (also the Agents window's), "clipboard"
 * copies it. "auto" types in the Agents window and opens the chat elsewhere, each falling back
 * to the other, then to the clipboard.
 */
export async function fillChat(text: string, options: { newChat?: boolean } = {}): Promise<'chat' | 'clipboard'> {
  const mode = vscode.workspace.getConfiguration('agentMods').get<string>('insertMode') ?? 'auto'
  if (mode !== 'clipboard') {
    if (options.newChat) await Promise.resolve(vscode.commands.executeCommand('workbench.action.chat.newChat')).catch(() => undefined)
    const typeFirst = mode === 'type' || (mode === 'auto' && isAgentsWindow())
    const attempts: (() => Promise<boolean>)[] = typeFirst
      ? [() => writeComposer(text), () => openChatWith(text).then(() => true)]
      : [() => openChatWith(text).then(() => true), () => writeComposer(text)]
    for (const attempt of mode === 'auto' ? attempts : attempts.slice(0, 1)) {
      if (await attempt().catch(() => false)) return 'chat'
    }
  }
  await vscode.env.clipboard.writeText(text)
  vscode.window.setStatusBarMessage(`$(clippy) ${vscode.l10n.t('Prompt copied: paste it in the chat')}`, 4000)
  return 'clipboard'
}

/** Where a click came from: the Backstage view, the canvas, or a button or key on the chat input. */
export type Origin = 'view' | 'canvas' | 'composer'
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
  // From the chat input, the result goes back into that same input.
  if (origin === 'composer') {
    const written = await writeComposer(text)
    log().info(`chat input write: ${written ? 'ok' : 'refused, falling back'}`)
    if (written) return 'chat'
  }
  const via = await fillChat(text)
  log().info(`prompt delivered via ${via}`)
  return via
}

export const toast = (message: string) => {
  log().info(`notice: ${message}`)
  void vscode.window.showInformationMessage(message)
}
