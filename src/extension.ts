import * as path from 'node:path'
import * as vscode from 'vscode'

import { resetCliCheck } from './model/backend'
import { Backstage } from './mods/backstage/backstage'
import { Cues } from './mods/cues/cues'
import { Eta } from './mods/eta/eta'
import { EFFECT_NAMES, screenText } from './mods/wipe/effects'
import { Store } from './store'
import type { SessionModel } from './transcript/parse'
import { TranscriptWatcher, transcriptsRoot } from './transcript/watcher'
import { BackstagePanel } from './view/panel'
import type { Action } from './view/protocol'

const sessionLabel = (file: string | null) => (file ? `${path.basename(path.dirname(file))} / ${path.basename(file, '.jsonl').slice(0, 8)}` : null)

export function activate(context: vscode.ExtensionContext) {
  const store = new Store()
  const watcher = new TranscriptWatcher()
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
    watcher.onSession(({ file, previous, isNew }) => {
      store.set({ session: sessionLabel(file) })
      const effect = vscode.workspace.getConfiguration('claudeMods').get<string>('wipe.effect') ?? 'random'
      if (isNew && previous && effect !== 'off' && panel.isVisible) wipe(previous, effect)
    }),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('claudeMods.claudePath') || event.affectsConfiguration('claudeMods.backend')) resetCliCheck()
      if (event.affectsConfiguration('claudeMods')) eta.render()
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
    vscode.commands.registerCommand('claudeMods.installCuesHook', () => cues.install()),
    vscode.commands.registerCommand('claudeMods.uninstallCuesHook', () => cues.uninstall()),
    vscode.commands.registerCommand('claudeMods.wipe', async () => {
      const effect = await vscode.window.showQuickPick(['random', ...EFFECT_NAMES], { title: 'Play a wipe (nothing is cleared)' })
      if (!effect) return
      await vscode.commands.executeCommand('claudeMods.backstage.focus')
      setTimeout(() => wipe(watcher.model, effect), 150)
    }),
    vscode.commands.registerCommand('claudeMods.showSession', () => {
      const file = watcher.file
      void vscode.window.showInformationMessage(file ? `Following ${file}` : `No Claude Code session found under ${transcriptsRoot()}`)
    }),
  )

  watcher.start()
}

export function deactivate() {}
