import * as vscode from 'vscode'

import { isOn } from './features'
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

type Item = vscode.QuickPickItem & { id: 'copilot' | 'claude' }

export async function setupHooks() {
  const [copilot, claude] = await Promise.all([readHookState(), isHookInstalled()])
  const items: Item[] = [
    {
      id: 'copilot',
      label: 'Copilot Chat: live transcript',
      description: copilot.installed ? 'installed' : '',
      detail: `${hookFilePath()}: needed to follow Copilot chats${cuesEnabled() ? '; carries the cues as session context' : ''}`,
      picked: true,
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
  try {
    if (ids.has('claude')) await installHook()
    else if (claude) await uninstallHook()
  } catch (error) {
    void vscode.window.showErrorMessage(`Could not update ${settingsPath()}: ${String(error)}`)
  }
}

export async function removeHooks() {
  try {
    await Promise.all([removeHookFile(), uninstallHook()])
    void vscode.window.showInformationMessage('Agent Mods hooks removed (Copilot and Claude Code).')
  } catch (error) {
    void vscode.window.showErrorMessage(`Could not remove the hooks: ${String(error)}`)
  }
}
