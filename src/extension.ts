import * as path from 'node:path'
import * as vscode from 'vscode'

import { flags, isOn, pickFeatures } from './features'
import { resetCliCheck } from './model/backend'
import { Backstage } from './mods/backstage/backstage'
import { Cues } from './mods/cues/cues'
import { Eta } from './mods/eta/eta'
import { EFFECT_NAMES, screenText } from './mods/wipe/effects'
import { Store } from './store'
import type { SessionModel } from './transcript/parse'
import { TranscriptWatcher, transcriptsRoot, type Producer } from './transcript/watcher'
import { offerCopilotHooks, removeHooks, setupHooks, syncCopilotHooks } from './setup'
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
        return vscode.commands.executeCommand('agentMods.wipe')
      case 'dismissVerdict':
        return store.set({ verdict: null })
      case 'features':
        return pickFeatures()
    }
  }

  store.set({ features: flags() })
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
      const effect = vscode.workspace.getConfiguration('agentMods').get<string>('wipe.effect') ?? 'random'
      if (isNew && previous && isOn('wipe.onNewSession') && effect !== 'off' && panel.isVisible) wipe(previous, effect)
    }),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('agentMods.claudePath') || event.affectsConfiguration('agentMods.backend')) resetCliCheck()
      if (event.affectsConfiguration('agentMods')) {
        store.set({ features: flags() })
        backstage.onFeaturesChanged()
        cues.onFeaturesChanged()
        eta.render()
      }
      if (event.affectsConfiguration('agentMods.cues')) void syncCopilotHooks()
    }),
    vscode.commands.registerCommand('agentMods.rewrite', () => backstage.rewrite()),
    vscode.commands.registerCommand('agentMods.refine', () => backstage.refine()),
    vscode.commands.registerCommand('agentMods.writePrompt', () => backstage.writePrompt()),
    vscode.commands.registerCommand('agentMods.verify', () => backstage.verify()),
    vscode.commands.registerCommand('agentMods.refute', () => backstage.refute()),
    vscode.commands.registerCommand('agentMods.undo', () => backstage.undoWrite()),
    vscode.commands.registerCommand('agentMods.handoff', () => backstage.handoff()),
    vscode.commands.registerCommand('agentMods.suggest', () => backstage.suggest()),
    vscode.commands.registerCommand('agentMods.sendSuggestion1', () => backstage.useSuggestion(0)),
    vscode.commands.registerCommand('agentMods.sendSuggestion2', () => backstage.useSuggestion(1)),
    vscode.commands.registerCommand('agentMods.sendSuggestion3', () => backstage.useSuggestion(2)),
    vscode.commands.registerCommand('agentMods.useNext', () => cues.useNext()),
    vscode.commands.registerCommand('agentMods.features', () => pickFeatures()),
    vscode.commands.registerCommand('agentMods.openSettings', () => vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${context.extension.id}`)),
    vscode.commands.registerCommand('agentMods.setupHooks', () => setupHooks()),
    vscode.commands.registerCommand('agentMods.removeHooks', () => removeHooks()),
    vscode.commands.registerCommand('agentMods.wipe', async () => {
      const effect = await vscode.window.showQuickPick(['random', ...EFFECT_NAMES], { title: 'Play a wipe (nothing is cleared)' })
      if (!effect) return
      await vscode.commands.executeCommand('agentMods.backstage.focus')
      setTimeout(() => wipe(watcher.model, effect), 150)
    }),
    vscode.commands.registerCommand('agentMods.showSession', () => {
      const file = watcher.file
      void vscode.window.showInformationMessage(
        file ? `Following ${watcher.producer ? PRODUCERS[watcher.producer] : ''}: ${file}` : `No session found: Claude Code transcripts under ${transcriptsRoot()}, Copilot transcripts need the Copilot hooks ("Agent Mods: Set up hooks").`,
      )
    }),
  )

  watcher.start()
  void offerCopilotHooks(context)
}

export function deactivate() {}
