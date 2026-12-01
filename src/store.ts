import * as vscode from 'vscode'

import { EMPTY_VIEW, type HostMessage, type ViewState } from './view/protocol'

/** The state the Backstage view renders, and the one-off messages it plays. */
export class Store implements vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<ViewState>()
  private readonly posted = new vscode.EventEmitter<HostMessage>()
  readonly onChange = this.changed.event
  readonly onPost = this.posted.event
  state: ViewState = { ...EMPTY_VIEW }
  /** The draft typed in the view, the prompt to rewrite. */
  draft = ''

  set(patch: Partial<ViewState> | ((state: ViewState) => Partial<ViewState>)) {
    const change = typeof patch === 'function' ? patch(this.state) : patch
    this.state = { ...this.state, ...change }
    this.changed.fire(this.state)
  }

  post(message: HostMessage) {
    this.posted.fire(message)
  }

  setDraft(text: string) {
    this.draft = text
    this.post({ type: 'draft', text })
  }

  dispose() {
    this.changed.dispose()
    this.posted.dispose()
  }
}
