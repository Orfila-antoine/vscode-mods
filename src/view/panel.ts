import { randomBytes } from 'node:crypto'
import * as vscode from 'vscode'

import type { Store } from '../store'
import { l10nScript } from './l10n'
import type { Action, HostMessage, ViewMessage } from './protocol'

export type ActionHandler = (action: Action, arg: string | undefined) => unknown

/** Whether this window is the Agents window, which has no activity bar, status bar or extension views. */
export const isAgentsWindow = () => (vscode.workspace as { isAgentManaged?: boolean }).isAgentManaged === true

/**
 * The Backstage webview: the button band, the draft, the three next prompts, the eta band, the
 * wipes. It lives in a side bar view, or in an editor tab where views are not available (the
 * Agents window) or when asked; both can be open at once and show the same state.
 */
export class BackstagePanel implements vscode.WebviewViewProvider, vscode.WebviewPanelSerializer, vscode.Disposable {
  static readonly id = 'agentMods.backstage'
  static readonly editorId = 'agentMods.backstageEditor'
  private view: vscode.WebviewView | undefined
  private editor: vscode.WebviewPanel | undefined
  private readonly disposables: vscode.Disposable[] = []

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly store: Store,
    private readonly onAction: ActionHandler,
    private readonly onDraft: (text: string) => void,
  ) {
    this.disposables.push(
      store.onChange(state => this.post({ type: 'state', state })),
      store.onPost(message => this.post(message)),
    )
  }

  get isVisible() {
    return (this.view?.visible ?? false) || (this.editor?.visible ?? false)
  }

  get hasEditor() {
    return this.editor !== undefined
  }

  dispose() {
    this.editor?.dispose()
    this.disposables.forEach(item => item.dispose())
  }

  private post(message: HostMessage) {
    void this.view?.webview.postMessage(message)
    void this.editor?.webview.postMessage(message)
  }

  resolveWebviewView(view: vscode.WebviewView) {
    this.view = view
    this.attach(view.webview)
    view.onDidDispose(() => (this.view = undefined), undefined, this.disposables)
  }

  /** Opens Backstage as an editor tab, or reveals the one already open. */
  openEditor(column = vscode.ViewColumn.Active) {
    if (this.editor) return this.editor.reveal(undefined, true)
    const panel = vscode.window.createWebviewPanel(BackstagePanel.editorId, 'Backstage', { viewColumn: column, preserveFocus: true }, { retainContextWhenHidden: true })
    this.adopt(panel)
  }

  /** Restores the editor tab after a reload. */
  async deserializeWebviewPanel(panel: vscode.WebviewPanel) {
    this.editor?.dispose()
    this.adopt(panel)
  }

  /** Shows Backstage wherever this window can: the view, or an editor tab in the Agents window. */
  async reveal() {
    if (isAgentsWindow()) return this.openEditor()
    await vscode.commands.executeCommand(`${BackstagePanel.id}.focus`)
  }

  private adopt(panel: vscode.WebviewPanel) {
    this.editor = panel
    panel.iconPath = vscode.Uri.joinPath(this.extensionUri, 'media', 'icon.png')
    this.attach(panel.webview)
    panel.onDidDispose(() => (this.editor = undefined), undefined, this.disposables)
  }

  private attach(webview: vscode.Webview) {
    const media = vscode.Uri.joinPath(this.extensionUri, 'media')
    const dist = vscode.Uri.joinPath(this.extensionUri, 'dist')
    webview.options = { enableScripts: true, localResourceRoots: [media, dist] }
    webview.html = this.html(webview)
    webview.onDidReceiveMessage(
      (message: ViewMessage) => {
        if (message.type === 'ready') {
          void webview.postMessage({ type: 'state', state: this.store.state } satisfies HostMessage)
          void webview.postMessage({ type: 'draft', text: this.store.draft } satisfies HostMessage)
        } else if (message.type === 'draft') this.onDraft(message.text)
        else if (message.type === 'action') {
          if (message.draft !== undefined) this.onDraft(message.draft)
          void Promise.resolve(this.onAction(message.action, message.arg)).catch(error => void vscode.window.showErrorMessage(`Agent Mods: ${String(error)}`))
        }
      },
      undefined,
      this.disposables,
    )
  }

  private html(webview: vscode.Webview) {
    const nonce = randomBytes(16).toString('base64')
    const script = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview.js'))
    const style = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'view.css'))
    return `<!DOCTYPE html>
<html lang="${vscode.env.language}">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link href="${style}" rel="stylesheet">
<title>Backstage</title>
</head>
<body>
<div id="app"></div>
<canvas id="fx" aria-hidden="true"></canvas>
${l10nScript(nonce)}
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`
  }
}
