import * as vscode from 'vscode'

import { isOn } from './features'
import { canvasDir, installCanvas, isCanvasInstalled, removeCanvas } from './hooks/canvas'
import { hookFilePath, installHookFile, readHookState, removeHookFile } from './hooks/copilot'
import { installHook, isHookInstalled, settingsPath, uninstallHook } from './mods/cues/hook'

const DECLINED_KEY = 'copilotHooks.declined'
const COPILOT_CHAT = 'GitHub.copilot-chat'

const cuesEnabled = () => isOn('cues.context')

function warnIfHooksOff() {
  if (vscode.workspace.getConfiguration('chat').get<boolean>('useHooks') === false) {
    void vscode.window.showWarningMessage('Chat hooks are turned off (chat.useHooks): Copilot will not write the transcript Agent Mods follows.', 'Open setting').then(choice => {
      if (choice) void vscode.commands.executeCommand('workbench.action.openSettings', 'chat.useHooks')
    })
  }
}

/** Keeps an installed hooks file in step with the cues.context switch; installs nothing. */
export async function syncCopilotHooks() {
  const state = await readHookState()
  if (state.installed && state.withCues !== cuesEnabled()) await installHookFile(cuesEnabled()).catch(() => undefined)
}

/** Offers once to install the Copilot hooks file when Copilot Chat is there and the file is not. */
export async function offerCopilotHooks(context: vscode.ExtensionContext) {
  if (!vscode.extensions.getExtension(COPILOT_CHAT) || context.globalState.get<boolean>(DECLINED_KEY)) return
  const state = await readHookState()
  if (state.installed) {
    // Keep the cues context in step with the cues setting.
    if (state.withCues !== cuesEnabled()) await installHookFile(cuesEnabled()).catch(() => undefined)
    return warnIfHooksOff()
  }
  const choice = await vscode.window.showInformationMessage(
    'Follow your Copilot Chat sessions in Agent Mods?',
    {
      detail: `Copilot writes a live transcript of a chat only while chat hooks are set. This adds ${hookFilePath()}: hooks that just exit${cuesEnabled() ? ', plus the cues (a Next: line, option consequences) as session context' : ''}.`,
    },
    'Install',
    'Not now',
    "Don't ask again",
  )
  if (choice === "Don't ask again") return void context.globalState.update(DECLINED_KEY, true)
  if (choice !== 'Install') return
  await installCopilot()
}

async function installCopilot() {
  try {
    await installHookFile(cuesEnabled())
    warnIfHooksOff()
    void vscode.window.showInformationMessage('Copilot hooks installed: they apply from the next message you send.')
  } catch (error) {
    void vscode.window.showErrorMessage(`Could not write ${hookFilePath()}: ${String(error)}`)
  }
}

const canvasSource = (extensionUri: vscode.Uri) => vscode.Uri.joinPath(extensionUri, 'canvas', 'extension.mjs').fsPath

function checkCanvasesSetting() {
  if (vscode.workspace.getConfiguration('chat').get<boolean>('canvases.enabled') === true) return
  void vscode.window
    .showInformationMessage('Canvases are off (chat.canvases.enabled): turn them on to open Agent Mods Backstage next to a session.', 'Turn on')
    .then(choice => {
      if (choice) void vscode.workspace.getConfiguration('chat').update('canvases.enabled', true, vscode.ConfigurationTarget.Global)
    })
}

async function installCanvasFrom(extensionUri: vscode.Uri) {
  try {
    await installCanvas(canvasSource(extensionUri))
    checkCanvasesSetting()
    void vscode.window.showInformationMessage('Agent Mods canvas installed: in a Copilot session, open it from the Canvas menu (Agent Mods Backstage).')
    return true
  } catch (error) {
    void vscode.window.showErrorMessage(`Could not install the canvas in ${canvasDir()}: ${String(error)}`)
    return false
  }
}

/** Keeps an installed canvas extension up to date with this version; installs nothing. */
export async function syncCanvas(extensionUri: vscode.Uri) {
  if (await isCanvasInstalled()) await installCanvas(canvasSource(extensionUri)).catch(() => undefined)
}

/** Offers once, in the Agents window, to install the canvas; returns whether it is installed. */
export async function offerCanvas(context: vscode.ExtensionContext): Promise<boolean> {
  if (context.globalState.get<boolean>('canvas.asked')) return false
  const choice = await vscode.window.showInformationMessage(
    'Show Agent Mods Backstage as a canvas next to your Copilot sessions?',
    {
      detail: `The Agents window has no side bar or status bar for extensions; canvases are its own panels. This adds a Copilot extension in ${canvasDir()}. Canvases need a local session on the Copilot harness and chat.canvases.enabled.`,
    },
    'Install',
    'Use an editor tab',
    'Not now',
  )
  if (choice !== 'Not now' && choice !== undefined) await context.globalState.update('canvas.asked', true)
  if (choice !== 'Install') return false
  return installCanvasFrom(context.extensionUri)
}

type Item = vscode.QuickPickItem & { id: 'copilot' | 'claude' | 'canvas' }

export async function setupHooks(extensionUri: vscode.Uri) {
  const [copilot, claude, canvas] = await Promise.all([readHookState(), isHookInstalled(), isCanvasInstalled()])
  const items: Item[] = [
    {
      id: 'copilot',
      label: 'Copilot Chat: live transcript',
      description: copilot.installed ? 'installed' : '',
      detail: `${hookFilePath()}: needed to follow Copilot chats${cuesEnabled() ? '; carries the cues as session context' : ''}`,
      picked: true,
    },
    {
      id: 'canvas',
      label: 'Agents window: Backstage canvas',
      description: canvas ? 'installed' : '',
      detail: `A Copilot extension in ${canvasDir()}: Backstage as a canvas next to Copilot sessions (Agents window and Chat view)`,
      picked: canvas,
    },
    {
      id: 'claude',
      label: 'Claude Code: cues context',
      description: claude ? 'installed' : '',
      detail: `A UserPromptSubmit hook in ${settingsPath()}: a Next: line and option consequences on every prompt`,
      picked: claude || cuesEnabled(),
    },
  ]
  const chosen = await vscode.window.showQuickPick(items, { canPickMany: true, title: 'Agent Mods: hooks to install', ignoreFocusOut: true })
  if (!chosen) return
  const ids = new Set(chosen.map(item => item.id))
  if (ids.has('copilot')) await installCopilot()
  else if (copilot.installed) await removeHookFile()
  if (ids.has('canvas') && !canvas) await installCanvasFrom(extensionUri)
  else if (!ids.has('canvas') && canvas) await removeCanvas()
  try {
    if (ids.has('claude')) await installHook()
    else if (claude) await uninstallHook()
  } catch (error) {
    void vscode.window.showErrorMessage(`Could not update ${settingsPath()}: ${String(error)}`)
  }
}

export async function removeHooks() {
  try {
    await Promise.all([removeHookFile(), uninstallHook(), removeCanvas()])
    void vscode.window.showInformationMessage('Agent Mods hooks and canvas removed (Copilot and Claude Code).')
  } catch (error) {
    void vscode.window.showErrorMessage(`Could not remove the hooks: ${String(error)}`)
  }
}
