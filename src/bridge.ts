import { randomBytes, timingSafeEqual } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import * as path from 'node:path'
import * as vscode from 'vscode'

import { canvasDir } from './hooks/canvas'
import type { Store } from './store'
import { l10nScript } from './view/l10n'
import type { Action, HostMessage, ViewMessage } from './view/protocol'

// The loopback server behind the Agent Mods canvas. It serves the Backstage page, streams the
// view state to it (Server-Sent Events), takes its actions, and keeps a control stream open to
// the canvas extension of each session, through which it asks the session to send a prompt.
// Only 127.0.0.1, only requests carrying this window's random token and a loopback Host header.

const HEARTBEAT_MS = 10_000
const MAX_BODY = 256 * 1024

export type Origin = 'view' | 'canvas'
export type BridgeAction = (action: Action, arg: string | undefined, origin: Origin) => unknown

type Client = { response: ServerResponse; session?: string }

export class Bridge implements vscode.Disposable {
  private server: Server | null = null
  private readonly token = randomBytes(24).toString('base64url')
  private readonly id = randomBytes(6).toString('hex')
  private readonly pages = new Set<Client>()
  private readonly controls = new Set<Client>()
  private readonly sessionEmitter = new vscode.EventEmitter<string | null>()
  /** The session of the canvas connected last (null when none is): the one to follow. */
  readonly onSession = this.sessionEmitter.event
  private heartbeat: NodeJS.Timeout | undefined
  private readonly disposables: vscode.Disposable[] = []
  private url = ''
  followedSession: string | null = null

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly store: Store,
    private readonly onAction: BridgeAction,
    private readonly onDraft: (text: string) => void,
    private readonly isAgentsWindow: boolean,
  ) {}

  get isRunning() {
    return this.server !== null
  }

  /** Whether a canvas can send prompts into a session right now. */
  get canSend() {
    return this.controls.size > 0
  }

  async start() {
    if (this.server) return
    const server = createServer((request, response) => void this.handle(request, response).catch(() => this.end(response, 500)))
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve())
    })
    this.server = server
    this.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    this.disposables.push(
      this.store.onChange(state => this.broadcast({ type: 'state', state })),
      this.store.onPost(message => this.broadcast(message)),
    )
    await this.writeFile()
    this.heartbeat = setInterval(() => void this.writeFile(), HEARTBEAT_MS)
  }

  async stop() {
    if (this.heartbeat) clearInterval(this.heartbeat)
    this.heartbeat = undefined
    this.disposables.splice(0).forEach(item => item.dispose())
    for (const client of [...this.pages, ...this.controls]) client.response.end()
    this.pages.clear()
    this.controls.clear()
    await new Promise<void>(resolve => (this.server ? this.server.close(() => resolve()) : resolve()))
    this.server = null
    await fs.rm(this.file, { force: true }).catch(() => undefined)
  }

  dispose() {
    void this.stop()
    this.sessionEmitter.dispose()
  }

  /** Sends a prompt into the session of a connected canvas; false when none is connected. */
  sendPrompt(prompt: string): boolean {
    const targets = [...this.controls]
    const target = targets.find(client => client.session === this.followedSession) ?? targets.at(-1)
    if (!target) return false
    this.write(target.response, { type: 'send', prompt })
    return true
  }

  private get file() {
    return path.join(canvasDir(), 'bridges', `${this.id}.json`)
  }

  private async writeFile() {
    const content = {
      url: this.url,
      token: this.token,
      pid: process.pid,
      isAgentsWindow: this.isAgentsWindow,
      followedSession: this.followedSession,
      folders: (vscode.workspace.workspaceFolders ?? []).map(folder => folder.uri.fsPath),
      updatedAt: Date.now(),
    }
    try {
      await fs.mkdir(path.dirname(this.file), { recursive: true })
      const temp = `${this.file}.tmp`
      await fs.writeFile(temp, JSON.stringify(content), { encoding: 'utf8', mode: 0o600 })
      await fs.rename(temp, this.file)
    } catch {
      // The canvas will not find this window until the next heartbeat.
    }
  }

  private isAllowed(request: IncomingMessage, url: URL) {
    const host = request.headers.host ?? ''
    if (!/^127\.0\.0\.1:\d+$/.test(host)) return false
    const given = Buffer.from(url.searchParams.get('t') ?? '')
    const expected = Buffer.from(this.token)
    return given.length === expected.length && timingSafeEqual(given, expected)
  }

  private end(response: ServerResponse, status: number, body = '') {
    if (response.headersSent) return response.end()
    response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' })
    response.end(body)
  }

  private write(response: ServerResponse, message: unknown) {
    response.write(`data: ${JSON.stringify(message)}\n\n`)
  }

  private broadcast(message: HostMessage) {
    for (const client of this.pages) this.write(client.response, message)
  }

  private stream(request: IncomingMessage, response: ServerResponse, clients: Set<Client>, client: Client) {
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' })
    response.write(': connected\n\n')
    clients.add(client)
    const ping = setInterval(() => response.write(': ping\n\n'), 15_000)
    request.on('close', () => {
      clearInterval(ping)
      clients.delete(client)
      if (clients === this.controls) this.sessionEmitter.fire([...this.controls].reverse().find(item => item.session)?.session ?? null)
    })
  }

  private async asset(response: ServerResponse, file: vscode.Uri, type: string) {
    response.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' })
    response.end(await fs.readFile(file.fsPath))
  }

  private async body(request: IncomingMessage): Promise<string> {
    let size = 0
    const chunks: Buffer[] = []
    for await (const chunk of request) {
      size += (chunk as Buffer).length
      if (size > MAX_BODY) throw new Error('body too large')
      chunks.push(chunk as Buffer)
    }
    return Buffer.concat(chunks).toString('utf8')
  }

  private async handle(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    if (!this.isAllowed(request, url)) return this.end(response, 403)
    const route = `${request.method} ${url.pathname}`
    switch (route) {
      case 'GET /':
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' })
        return response.end(this.html())
      case 'GET /webview.js':
        return this.asset(response, vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview.js'), 'text/javascript; charset=utf-8')
      case 'GET /view.css':
        return this.asset(response, vscode.Uri.joinPath(this.extensionUri, 'media', 'view.css'), 'text/css; charset=utf-8')
      case 'GET /canvas.css':
        return this.asset(response, vscode.Uri.joinPath(this.extensionUri, 'media', 'canvas.css'), 'text/css; charset=utf-8')
      case 'GET /events':
        return this.stream(request, response, this.pages, { response })
      case 'GET /control': {
        const session = url.searchParams.get('session') ?? undefined
        this.stream(request, response, this.controls, { response, session })
        if (session) this.sessionEmitter.fire(session)
        return
      }
      case 'GET /api/suggestions':
        response.writeHead(200, { 'Content-Type': 'application/json' })
        return response.end(JSON.stringify({ suggestions: this.store.state.suggestions, next: this.store.state.next }))
      case 'POST /message': {
        const message = JSON.parse(await this.body(request)) as ViewMessage
        if (message.type === 'ready') {
          for (const client of this.pages) {
            this.write(client.response, { type: 'state', state: this.store.state })
            this.write(client.response, { type: 'draft', text: this.store.draft })
          }
        } else if (message.type === 'draft') this.onDraft(message.text)
        else if (message.type === 'action') {
          if (message.draft !== undefined) this.onDraft(message.draft)
          void Promise.resolve(this.onAction(message.action, message.arg, 'canvas')).catch(error => void vscode.window.showErrorMessage(`Agent Mods: ${String(error)}`))
        }
        return this.end(response, 204)
      }
      default:
        return this.end(response, 404)
    }
  }

  private html() {
    const nonce = randomBytes(16).toString('base64')
    const token = encodeURIComponent(this.token)
    return `<!DOCTYPE html>
<html lang="${vscode.env.language}" class="canvas">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; script-src 'self' 'nonce-${nonce}'; connect-src 'self';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link href="/view.css?t=${token}" rel="stylesheet">
<link href="/canvas.css?t=${token}" rel="stylesheet">
<title>Backstage</title>
</head>
<body class="canvas">
<div id="app"></div>
<canvas id="fx" aria-hidden="true"></canvas>
<script nonce="${nonce}">
(() => {
  const token = new URLSearchParams(location.search).get('t') || '';
  const send = message => fetch('/message?t=' + encodeURIComponent(token), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(message) });
  window.acquireVsCodeApi = () => ({ postMessage: send });
  const events = new EventSource('/events?t=' + encodeURIComponent(token));
  events.onmessage = event => window.postMessage(JSON.parse(event.data), location.origin);
  events.onopen = () => send({ type: 'ready' });
})();
</script>
${l10nScript(nonce)}
<script src="/webview.js?t=${token}"></script>
</body>
</html>`
  }
}
