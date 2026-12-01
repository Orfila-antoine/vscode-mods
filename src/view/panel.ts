import { randomBytes } from 'node:crypto'
import * as vscode from 'vscode'

import type { Store } from '../store'
import type { Action, HostMessage, ViewMessage } from './protocol'

export type ActionHandler = (action: Action, arg: string | undefined) => unknown

/** The Backstage webview: the button band, the draft, the three next prompts, the eta band, the wipes. */
export class BackstagePanel implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly id = 'claudeMods.backstage'
  private view: vscode.WebviewView | undefined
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
    return this.view?.visible ?? false
  }

  dispose() {
    this.disposables.forEach(item => item.dispose())
  }

  private post(message: HostMessage) {
    void this.view?.webview.postMessage(message)
  }

  resolveWebviewView(view: vscode.WebviewView) {
    this.view = view
    const media = vscode.Uri.joinPath(this.extensionUri, 'media')
    const dist = vscode.Uri.joinPath(this.extensionUri, 'dist')
    view.webview.options = { enableScripts: true, localResourceRoots: [media, dist] }
    view.webview.html = this.html(view.webview)
    view.webview.onDidReceiveMessage((message: ViewMessage) => {
      if (message.type === 'ready') {
        this.post({ type: 'state', state: this.store.state })
        this.post({ type: 'draft', text: this.store.draft })
      } else if (message.type === 'draft') this.onDraft(message.text)
      else if (message.type === 'action') {
        if (message.draft !== undefined) this.onDraft(message.draft)
        void Promise.resolve(this.onAction(message.action, message.arg)).catch(error => void vscode.window.showErrorMessage(`Claude Mods: ${String(error)}`))
      }
    }, undefined, this.disposables)
    view.onDidDispose(() => (this.view = undefined), undefined, this.disposables)
  }

  private html(webview: vscode.Webview) {
    const nonce = randomBytes(16).toString('base64')
    const script = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview.js'))
    const style = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'view.css'))
    return `<!DOCTYPE html>
<html lang="en">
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
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`
  }
}
