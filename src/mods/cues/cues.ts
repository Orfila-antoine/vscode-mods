import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import * as vscode from 'vscode'

import { fillChat, toast } from '../../chat'
import type { Store } from '../../store'
import type { SessionChange, TranscriptWatcher } from '../../transcript/watcher'
import { installHook, isHookInstalled, settingsPath, uninstallHook } from './hook'
import { isoWeek, nextStepOf, startLine, weeksInARow } from './logic'

const START_LINE_MS = 20_000
const PUSH_MS = 3_000

const enabled = () => vscode.workspace.getConfiguration('claudeMods').get<boolean>('cues.enabled') !== false

/** cues: the Next: step under the prompt, a start-of-session line, sparks on git push. */
export class Cues implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem('claudeMods.next', vscode.StatusBarAlignment.Left, 99)
  private readonly disposables: vscode.Disposable[] = [this.item]
  private next: string | null = null
  private flash: { text: string; until: number } | null = null
  private flashTimer: NodeJS.Timeout | undefined
  private noticed = new Set<string>()

  constructor(
    private readonly store: Store,
    private readonly watcher: TranscriptWatcher,
    private readonly context: vscode.ExtensionContext,
  ) {
    this.item.name = 'Claude Mods: next step'
    this.item.command = 'claudeMods.useNext'
    this.disposables.push(
      watcher.onSession(change => void this.onSession(change)),
      watcher.onEvents(events => {
        if (!enabled()) return
        for (const event of events) {
          if (event.kind === 'turnComplete' && !event.isAborted && !event.turn.isNotification) this.setNext(nextStepOf(event.turn.answer))
          if (event.kind === 'push') this.onPush(event.label)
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
    this.store.set({ next: step })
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
    if (!enabled()) return this.item.hide()
    if (this.flash && this.flash.until > Date.now()) {
      this.item.text = this.flash.text
      this.item.tooltip = undefined
      return this.item.show()
    }
    const isWorking = this.watcher.model?.isWorking ?? false
    if (!this.next || isWorking) return this.item.hide()
    this.item.text = `$(arrow-right) next: ${this.next}`
    this.item.tooltip = 'Put this step in the chat input'
    this.item.show()
  }

  private onPush(label: string) {
    this.store.post({ type: 'sparks', label })
    this.showFor(`$(rocket) ${label}`, PUSH_MS)
  }

  async useNext() {
    if (!this.next) return toast('No Next: step yet. Install the cues hook so Claude ends each answer with one.')
    await fillChat(this.next)
  }

  private async onSession({ model, file }: SessionChange) {
    const last = model.lastAnswer
    this.setNext(last ? nextStepOf(last) : null)
    if (!enabled() || this.noticed.has(file)) return
    this.noticed.add(file)
    const now = Date.now()
    const stored = this.context.globalState.get<unknown>('cues.weeks')
    const weeks = Array.isArray(stored) ? stored.filter((week): week is number => typeof week === 'number') : []
    const week = isoWeek(now)
    if (!weeks.includes(week)) await this.context.globalState.update('cues.weeks', [...weeks, week].slice(-60))
    const streak = weeksInARow([...weeks, week], now)
    const root = model.cwd ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
    const beads = root ? await fs.readFile(path.join(root, '.beads', 'issues.jsonl'), 'utf8').catch(() => '') : ''
    const line = [streak >= 2 ? `Week ${streak} in a row, rest days are free.` : null, beads ? startLine(beads) : null].filter(Boolean).join('  ')
    this.store.set({ startLine: line || null })
    if (line) this.showFor(`$(calendar) ${line}`, START_LINE_MS)
  }

  async install() {
    const file = settingsPath()
    if (await isHookInstalled(file)) return toast('The cues hook is already installed')
    const choice = await vscode.window.showWarningMessage(
      'Add a UserPromptSubmit hook to your Claude Code settings?',
      { modal: true, detail: `It edits ${file} and adds two lines of context to every prompt: end each answer with a Next: line, and state each option's consequence in questions. Remove it with "Claude Mods: Uninstall the cues hook".` },
      'Install',
    )
    if (choice !== 'Install') return
    try {
      await installHook(file)
      toast('cues hook installed: it applies to the next prompt you send')
    } catch (error) {
      void vscode.window.showErrorMessage(`Could not install the cues hook: ${String(error)}`)
    }
  }

  async uninstall() {
    try {
      await uninstallHook()
      toast('cues hook removed')
    } catch (error) {
      void vscode.window.showErrorMessage(`Could not remove the cues hook: ${String(error)}`)
    }
  }
}
