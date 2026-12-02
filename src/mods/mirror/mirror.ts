import * as vscode from 'vscode'

import { deliver } from '../../chat'
import { readComposer } from '../../composer'
import { isOn } from '../../features'
import type { TranscriptWatcher } from '../../transcript/watcher'
import { BREAK, spiralOf, type Spiral } from './logic'

const reasonOf = (spiral: Spiral) =>
  spiral.kind === 'request'
    ? vscode.l10n.t('The same request came back {0} times.', 3)
    : spiral.kind === 'answer'
      ? vscode.l10n.t('The last {0} answers say the same thing.', 3)
      : vscode.l10n.t('{0} failed {1} times in the last turn.', spiral.tool ?? '', spiral.count ?? 3)

const detailOf = (spiral: Spiral) =>
  spiral.kind === 'tool' ? vscode.l10n.t('Last failing call: {0}', spiral.detail) : vscode.l10n.t('Repeated: "{0}"', spiral.detail)

/** mirror: after each answer, names a spiral and offers to break the loop. */
export class Mirror implements vscode.Disposable {
  private readonly disposables: vscode.Disposable[] = []
  private shown: string | null = null

  constructor(private readonly watcher: TranscriptWatcher) {
    this.disposables.push(
      watcher.onSession(() => (this.shown = null)),
      watcher.onEvents(events => {
        if (events.some(event => event.kind === 'turnComplete' && !event.turn.isNotification)) void this.look()
      }),
    )
  }

  dispose() {
    this.disposables.forEach(item => item.dispose())
  }

  private async look() {
    const model = this.watcher.model
    if (!model || !isOn('mirror.spiral')) return
    const spiral = spiralOf(model.history)
    // A spiral is named once, until the conversation moves out of it.
    if (!spiral) return void (this.shown = null)
    if (spiral.reason === this.shown) return
    this.shown = spiral.reason
    const breakLoop = vscode.l10n.t('Break the loop')
    const repeats = vscode.l10n.t('What repeats')
    const choice = await vscode.window.showWarningMessage(`🪞 ${vscode.l10n.t('Spiral: {0}', reasonOf(spiral))}`, breakLoop, repeats)
    if (choice === breakLoop) return this.breakLoop()
    if (choice === repeats) {
      const again = await vscode.window.showWarningMessage(`🪞 ${detailOf(spiral)}`, breakLoop)
      if (again === breakLoop) return this.breakLoop()
    }
  }

  /** Puts the break-the-loop prompt in the chat input, after what is already typed there. */
  async breakLoop() {
    const draft = ((await readComposer()) ?? '').trim()
    await deliver(draft ? `${draft}\n${BREAK}` : BREAK, 'composer')
  }
}
