import * as path from 'node:path'
import * as vscode from 'vscode'

import { Bridge } from './bridge'
import { setCanvasSender, type Origin } from './chat'
import { flags, isOn, pickFeatures } from './features'
import { isCanvasInstalled } from './hooks/canvas'
import { resetCliCheck } from './model/backend'
import { Backstage } from './mods/backstage/backstage'
import { Cues } from './mods/cues/cues'
import { Eta } from './mods/eta/eta'
import { EFFECT_NAMES, screenText } from './mods/wipe/effects'
import { Store } from './store'
import type { SessionModel } from './transcript/parse'
import { TranscriptWatcher, transcriptsRoot, type Producer } from './transcript/watcher'
import { offerCanvas, offerCopilotHooks, removeHooks, setupHooks, syncCanvas, syncCopilotHooks } from './setup'
import { BackstagePanel, isAgentsWindow } from './view/panel'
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

  const onAction = async (action: Action, arg: string | undefined, origin: Origin = 'view') => {
    switch (action) {
      case 'rewrite':
        return backstage.rewrite(origin)
      case 'refine':
        return backstage.refine(arg, origin)
      case 'write':
        return backstage.writePrompt(arg, origin)
      case 'verify':
        return backstage.verify()
      case 'refute':
        return backstage.refute()
      case 'undo':
        return backstage.undoWrite(origin)
      case 'sendDraft':
        return backstage.sendDraft(origin)
      case 'handoff':
        return backstage.handoff(origin)
      case 'carry':
        return backstage.carry()
      case 'suggest':
        return backstage.suggest()
      case 'useSuggestion':
        return backstage.useSuggestion(Number(arg ?? 0), origin)
      case 'useNext':
        return cues.useNext(origin)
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
  // The loopback server behind the Agent Mods canvas, started only while the canvas is installed.
  const bridge = new Bridge(context.extensionUri, store, onAction, text => backstage.onDraftEdited(text), isAgentsWindow())
  setCanvasSender(text => bridge.sendPrompt(text))
  const syncBridge = async () => {
    const wanted = await isCanvasInstalled()
    if (wanted && !bridge.isRunning) await bridge.start().catch(error => console.error('[agent-mods] bridge failed', error))
    if (!wanted && bridge.isRunning) await bridge.stop()
  }

  context.subscriptions.push(
    store,
    watcher,
    backstage,
    cues,
    eta,
    panel,
    bridge,
    bridge.onSession(id => watcher.pin(id)),
    vscode.window.registerWebviewViewProvider(BackstagePanel.id, panel, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.registerWebviewPanelSerializer(BackstagePanel.editorId, panel),
    vscode.commands.registerCommand('agentMods.openBackstage', () => panel.openEditor()),
    vscode.commands.registerCommand('agentMods.composer.rewrite', () => backstage.fromComposer('rewrite')),
    vscode.commands.registerCommand('agentMods.composer.refine', () => backstage.fromComposer('refine')),
    vscode.commands.registerCommand('agentMods.composer.write', () => backstage.fromComposer('write')),
    vscode.commands.registerCommand('agentMods.composer.suggestions', () => backstage.pickSuggestion(store.state.next)),
    store.onChange(state => {
      void vscode.commands.executeCommand('setContext', 'agentMods.hasSuggestions', state.suggestions.length > 0 || state.next !== null)
    }),
    vscode.commands.registerCommand('agentMods.showBackstage', () => panel.reveal()),
    watcher.onSession(({ file, producer, previous, isNew }) => {
      store.set({ session: sessionLabel(file, producer) })
      bridge.followedSession = producer === 'copilot-cli' ? path.basename(path.dirname(file)) : path.basename(file, '.jsonl')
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
    vscode.commands.registerCommand('agentMods.setupHooks', async () => {
      await setupHooks(context.extensionUri)
      await syncBridge()
    }),
    vscode.commands.registerCommand('agentMods.removeHooks', async () => {
      await removeHooks()
      await syncBridge()
    }),
    vscode.commands.registerCommand('agentMods.wipe', async () => {
      const effect = await vscode.window.showQuickPick(['random', ...EFFECT_NAMES], { title: vscode.l10n.t('Play a wipe (nothing is cleared)') })
      if (!effect) return
      await panel.reveal()
      setTimeout(() => wipe(watcher.model, effect), 150)
    }),
    vscode.commands.registerCommand('agentMods.showSession', () => {
      const file = watcher.file
      void vscode.window.showInformationMessage(
        file ? vscode.l10n.t('Following {0}: {1}', watcher.producer ? PRODUCERS[watcher.producer] : '', file) : vscode.l10n.t('No session found: Claude Code transcripts under {0}, Copilot transcripts need the Copilot hooks ("Agent Mods: Set up hooks").', transcriptsRoot()),
      )
    }),
  )

  watcher.start()
  void (async () => {
    await syncCanvas(context.extensionUri)
    await syncBridge()
    if (isAgentsWindow() && !(await isCanvasInstalled())) {
      if (await offerCanvas(context)) await syncBridge()
      else void offerAgentsWindowEditor(context, panel)
    }
  })()
  void offerCopilotHooks(context)
}

/**
 * The Agents window has no side bar views or status bar for extensions: Backstage opens as an
 * editor tab there, on request, always or never (agentMods.agentsWindow.openBackstage).
 */
async function offerAgentsWindowEditor(context: vscode.ExtensionContext, panel: BackstagePanel) {
  if (!isAgentsWindow() || panel.hasEditor) return
  const config = vscode.workspace.getConfiguration('agentMods')
  const mode = config.get<string>('agentsWindow.openBackstage') ?? 'ask'
  if (mode === 'never') return
  if (mode === 'always') return panel.openEditor()
  if (context.globalState.get<boolean>('agentsWindow.asked')) return
  const open = vscode.l10n.t('Open')
  const always = vscode.l10n.t('Always open')
  const never = vscode.l10n.t('Never')
  const choice = await vscode.window.showInformationMessage(vscode.l10n.t('The Agents window has no side bar or status bar for extensions. Open Agent Mods Backstage as a tab?'), open, always, never)
  await context.globalState.update('agentsWindow.asked', true)
  if (choice === open) panel.openEditor()
  if (choice === always || choice === never) {
    await config.update('agentsWindow.openBackstage', choice === never ? 'never' : 'always', vscode.ConfigurationTarget.Global)
    if (choice === always) panel.openEditor()
  }
}

export function deactivate() {}
