import * as vscode from 'vscode'

import { WEBVIEW_STRINGS } from './strings'

/** The webview strings in the display language, as a script that sets window.__l10n. */
export function l10nScript(nonce: string): string {
  const strings = Object.fromEntries(WEBVIEW_STRINGS.map(text => [text, vscode.l10n.t(text)]))
  const json = JSON.stringify(strings).replace(/</g, '\\u003c')
  return `<script nonce="${nonce}">window.__l10n = ${json};</script>`
}
