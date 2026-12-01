import * as path from 'node:path'
import * as vscode from 'vscode'

import { resetCliCheck } from './model/backend'
import { Backstage } from './mods/backstage/backstage'
import { Cues } from './mods/cues/cues'
import { Eta } from './mods/eta/eta'
import { EFFECT_NAMES, screenText } from './mods/wipe/effects'
import { Store } from './store'
import type { SessionModel } from './transcript/parse'
import { TranscriptWatcher, transcriptsRoot, type Producer } from './transcript/watcher'
import { offerCopilotHooks, removeHooks, setupHooks } from './setup'
import { BackstagePanel } from './view/panel'
import type { Action } from './view/protocol'

const PRODUCERS: Record<Producer, string> = { claude: 'Claude Code', copilot: 'Copilot', 'copilot-cli': 'Copilot CLI' }
const sessionLabel = (file: string, producer: Producer) => {
  const id = producer === 'copilot-cli' ? path.basename(path.dirname(file)) : path.basename(file, '.jsonl')
  return `${PRODUCERS[producer]} · ${id.slice(0, 8)}`
}

export function activate(context: vscode.ExtensionContext) {
  const store = new Store()
  const watcher = new TranscriptWatcher(context.storageUri?.fsPath)
  const backstage = new Backstage(store, watcher, context)
  const cues = new Cues(store, watcher, context)
  const eta = new Eta(store, watcher, context)

  const wipe = (model: SessionModel | null, effect: string) => {
    store.post({ type: 'wipe', effect, text: screenText(model?.screen ?? []) })
  }

  const onAction = async (action: Action, arg: string | undefined) => {
    switch (action) {
      case 'rewrite':
        return backstage.rewrite()
      case 'refine':
        return backstage.refine(arg)
      case 'write':
        return backstage.writePrompt(arg)
      case 'verify':
        return backstage.verify()
      case 'refute':
        return backstage.refute()
      case 'undo':
        return backstage.undoWrite()
      case 'handoff':
        return backstage.handoff()
      case 'carry':
        return backstage.carry()
      case 'suggest':
        return backstage.suggest()
      case 'useSuggestion':
        return backstage.useSuggestion(Number(arg ?? 0))
      case 'useNext':
        return cues.useNext()
      case 'wipe':
        return vscode.commands.executeCommand('claudeMods.wipe')
      case 'dismissVerdict':
        return store.set({ verdict: null })
    }
  }

  const panel = new BackstagePanel(context.extensionUri, store, onAction, text => backstage.onDraftEdited(text))

  context.subscriptions.push(
    store,
    watcher,
    backstage,
    cues,
    eta,
    panel,
    vscode.window.registerWebviewViewProvider(BackstagePanel.id, panel, { webviewOptions: { retainContextWhenHidden: true } }),
    watcher.onSession(({ file, producer, previous, isNew }) => {
      store.set({ session: sessionLabel(file, producer) })
      const effect = vscode.workspace.getConfiguration('claudeMods').get<string>('wipe.effect') ?? 'random'
      if (isNew && previous && effect !== 'off' && panel.isVisible) wipe(previous, effect)
    }),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('claudeMods.claudePath') || event.affectsConfiguration('claudeMods.backend')) resetCliCheck()
      if (event.affectsConfiguration('claudeMods')) eta.render()
      if (event.affectsConfiguration('claudeMods.cues.enabled')) void offerCopilotHooks(context)
    }),
    vscode.commands.registerCommand('claudeMods.rewrite', () => backstage.rewrite()),
    vscode.commands.registerCommand('claudeMods.refine', () => backstage.refine()),
    vscode.commands.registerCommand('claudeMods.writePrompt', () => backstage.writePrompt()),
    vscode.commands.registerCommand('claudeMods.verify', () => backstage.verify()),
    vscode.commands.registerCommand('claudeMods.refute', () => backstage.refute()),
    vscode.commands.registerCommand('claudeMods.undo', () => backstage.undoWrite()),
    vscode.commands.registerCommand('claudeMods.handoff', () => backstage.handoff()),
    vscode.commands.registerCommand('claudeMods.suggest', () => backstage.suggest()),
    vscode.commands.registerCommand('claudeMods.sendSuggestion1', () => backstage.useSuggestion(0)),
    vscode.commands.registerCommand('claudeMods.sendSuggestion2', () => backstage.useSuggestion(1)),
    vscode.commands.registerCommand('claudeMods.sendSuggestion3', () => backstage.useSuggestion(2)),
    vscode.commands.registerCommand('claudeMods.useNext', () => cues.useNext()),
    vscode.commands.registerCommand('claudeMods.setupHooks', () => setupHooks()),
    vscode.commands.registerCommand('claudeMods.removeHooks', () => removeHooks()),
    vscode.commands.registerCommand('claudeMods.wipe', async () => {
      const effect = await vscode.window.showQuickPick(['random', ...EFFECT_NAMES], { title: 'Play a wipe (nothing is cleared)' })
      if (!effect) return
      await vscode.commands.executeCommand('claudeMods.backstage.focus')
      setTimeout(() => wipe(watcher.model, effect), 150)
    }),
    vscode.commands.registerCommand('claudeMods.showSession', () => {
      const file = watcher.file
      void vscode.window.showInformationMessage(
        file ? `Following ${watcher.producer ? PRODUCERS[watcher.producer] : ''}: ${file}` : `No session found: Claude Code transcripts under ${transcriptsRoot()}, Copilot transcripts need the Copilot hooks ("Claude Mods: Set up hooks").`,
      )
    }),
  )

  watcher.start()
  void offerCopilotHooks(context)
}

export function deactivate() {}
