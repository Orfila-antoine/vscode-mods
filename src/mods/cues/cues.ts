import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import * as vscode from 'vscode'

import { deliver, toast, type Origin } from '../../chat'
import { isOn } from '../../features'
import type { Store } from '../../store'
import type { SessionChange, TranscriptWatcher } from '../../transcript/watcher'
import { isoWeek, nextStepOf, startLine, weeksInARow } from './logic'

const START_LINE_MS = 20_000
const PUSH_MS = 3_000

/** cues: the Next: step under the prompt, a start-of-session line, sparks on git push. */
/** The push label of cues/logic.ts, in the display language. */
export function localizePush(label: string): string {
  const range = /^pushed (\S+) -> (\S+)$/.exec(label)
  if (range) return vscode.l10n.t('pushed {0} -> {1}', range[1]!, range[2]!)
  const created = /^pushed new branch (\S+)$/.exec(label)
  if (created) return vscode.l10n.t('pushed new branch {0}', created[1]!)
  return vscode.l10n.t('pushed')
}

/** The bead line of cues/logic.ts ("Resume: …" or "Start: …"), in the display language. */
function localizeStart(line: string | null): string | null {
  if (!line) return null
  const found = /^(Resume|Start): (.*)$/.exec(line)
  if (!found) return line
  return found[1] === 'Resume' ? vscode.l10n.t('Resume: {0}', found[2]!) : vscode.l10n.t('Start: {0}', found[2]!)
}

export class Cues implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem('agentMods.next', vscode.StatusBarAlignment.Left, 99)
  private readonly disposables: vscode.Disposable[] = [this.item]
  private next: string | null = null
  private startLine: string | null = null
  private flash: { text: string; until: number } | null = null
  private flashTimer: NodeJS.Timeout | undefined
  private noticed = new Set<string>()

  constructor(
    private readonly store: Store,
    private readonly watcher: TranscriptWatcher,
    private readonly context: vscode.ExtensionContext,
  ) {
    this.item.name = vscode.l10n.t('Agent Mods: next step')
    this.item.command = 'agentMods.useNext'
    this.disposables.push(
      watcher.onSession(change => void this.onSession(change)),
      watcher.onEvents(events => {
        for (const event of events) {
          if (event.kind === 'turnComplete' && !event.isAborted && !event.turn.isNotification) this.setNext(nextStepOf(event.turn.answer))
          if (event.kind === 'push' && isOn('cues.pushSparks')) this.onPush(event.label)
        }
      }),
      watcher.onChange(() => this.render()),
    )
  }

  dispose() {
    if (this.flashTimer) clearTimeout(this.flashTimer)
    this.disposables.forEach(item => item.dispose())
  }

  private setNext(step: string | null) {
    this.next = step
    this.store.set({ next: isOn('cues.next') ? step : null })
    this.render()
  }

  onFeaturesChanged() {
    this.store.set({ next: isOn('cues.next') ? this.next : null, startLine: isOn('cues.startLine') ? this.startLine : null })
    this.render()
  }

  private showFor(text: string, ms: number) {
    this.flash = { text, until: Date.now() + ms }
    if (this.flashTimer) clearTimeout(this.flashTimer)
    this.flashTimer = setTimeout(() => {
      this.flash = null
      this.render()
    }, ms)
    this.render()
  }

  private render() {
    if (this.flash && this.flash.until > Date.now()) {
      this.item.text = this.flash.text
      this.item.tooltip = undefined
      return this.item.show()
    }
    const isWorking = this.watcher.model?.isWorking ?? false
    if (!this.next || isWorking || !isOn('cues.next')) return this.item.hide()
    this.item.text = `$(arrow-right) ${vscode.l10n.t('next: {0}', this.next)}`
    this.item.tooltip = vscode.l10n.t('Put this step in the chat input')
    this.item.show()
  }

  private onPush(label: string) {
    const shown = localizePush(label)
    this.store.post({ type: 'sparks', label: shown })
    this.showFor(`$(rocket) ${shown}`, PUSH_MS)
  }

  async useNext(origin: Origin = 'view') {
    if (!isOn('cues.next')) return toast(vscode.l10n.t('The Next: step is off (agentMods.cues.next).'))
    if (!this.next) return toast(vscode.l10n.t('No Next: step yet. Run "Agent Mods: Set up hooks" so the agent ends each answer with one.'))
    await deliver(this.next, origin)
  }

  private async onSession({ model, file }: SessionChange) {
    const last = model.lastAnswer
    this.setNext(last ? nextStepOf(last) : null)
    if (!isOn('cues.startLine') || this.noticed.has(file)) return
    this.noticed.add(file)
    const now = Date.now()
    const stored = this.context.globalState.get<unknown>('cues.weeks')
    const weeks = Array.isArray(stored) ? stored.filter((week): week is number => typeof week === 'number') : []
    const week = isoWeek(now)
    if (!weeks.includes(week)) await this.context.globalState.update('cues.weeks', [...weeks, week].slice(-60))
    const streak = weeksInARow([...weeks, week], now)
    const root = model.cwd ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
    const beads = root ? await fs.readFile(path.join(root, '.beads', 'issues.jsonl'), 'utf8').catch(() => '') : ''
    const line = [streak >= 2 ? vscode.l10n.t('Week {0} in a row, rest days are free.', streak) : null, beads ? localizeStart(startLine(beads)) : null].filter(Boolean).join('  ')
    this.startLine = line || null
    this.store.set({ startLine: this.startLine })
    if (line) this.showFor(`$(calendar) ${line}`, START_LINE_MS)
  }
}
