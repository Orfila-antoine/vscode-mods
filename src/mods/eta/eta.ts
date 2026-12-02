import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import * as vscode from 'vscode'

import { isModOn, isOn } from '../../features'
import { backend } from '../../model/backend'
import type { Store } from '../../store'
import type { AgentRun, SessionEvent, Turn } from '../../transcript/parse'
import type { TranscriptWatcher } from '../../transcript/watcher'
import type { EtaAgentView, EtaView } from '../../view/protocol'
import { candidates, hold, shortModel, type Run } from './band'
import {
  MIN_SIMILAR,
  bucketOf,
  estimate,
  extract,
  hms,
  isReliable,
  isUserTurn,
  median,
  remaining,
  remainingOfMax,
  taskRemaining,
  type Bucket,
  type Remaining,
  type TurnRecord,
  type Unit,
} from './estimate'

const HISTORY_KEY = 'eta.history'
const AGENTS_KEY = 'eta.agents'
const TASKS_KEY = 'eta.tasks'
const SEEN_KEY = 'eta.seen'
const SUGGESTIONS_KEY = 'eta.suggestions'
const HISTORY_CAP = 600
const TASKS_CAP = 300
const SEEN_CAP = 400
const SUGGESTION_TTL_MS = 30 * 60_000
const SUGGESTION_RETRY_MS = 60_000
const ENDED_SHOWN_MS = 10_000
const AGENT_ROWS = 4
const TICK_MS = 1000
const GUIDANCE: Record<Bucket, string> = {
  short: 'under 5 minutes: a review, some triage or a short reply',
  medium: '5 to 20 minutes: a small bounded task',
  long: '20 to 60 minutes: a ticket that really moves forward',
  'very-long': 'over an hour: a deep ticket, the highest priority one',
}

type Main = Run & { turnId: string; isReliable: boolean; tailS: number; plan: string; lastAgentEndAt: number | null; hadAgents: boolean }
type Suggestion = { text: string; at: number; mtime: number }

/** The language the meanwhile line is written in: VS Code's display language. */
const replyLanguage = () => (vscode.env.language.toLowerCase().startsWith('fr') ? 'French' : 'English')

const round1 = (n: number) => Math.round(n * 10) / 10




/** eta-band: the time left in the turn and per sub-agent, learnt from your own history. */
export class Eta implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem('agentMods.eta', vscode.StatusBarAlignment.Left, 100)
  private readonly disposables: vscode.Disposable[] = [this.item]
  private main: Main | null = null
  private alerted: string | null = null
  private readonly runs = new Map<string, Run>()
  private timer: NodeJS.Timeout | undefined
  private readonly pending = new Set<string>()
  private readonly lastTry = new Map<string, number>()

  constructor(
    private readonly store: Store,
    private readonly watcher: TranscriptWatcher,
    private readonly context: vscode.ExtensionContext,
  ) {
    this.item.name = vscode.l10n.t('Agent Mods: time left')
    this.item.command = 'agentMods.showBackstage'
    this.disposables.push(
      watcher.onSession(({ model }) => {
        this.main = null
        this.runs.clear()
        if (model.turn) this.startMain(model.turn)
        this.render()
      }),
      watcher.onEvents(events => void this.onEvents(events)),
      watcher.onChange(() => this.render()),
    )
  }

  dispose() {
    if (this.timer) clearInterval(this.timer)
    this.disposables.forEach(item => item.dispose())
  }

  private records(key: string): TurnRecord[] {
    const value = this.context.globalState.get<unknown>(key)
    return Array.isArray(value) ? (value as TurnRecord[]) : []
  }

  private async remember(key: string, id: string, record: TurnRecord) {
    const seen = this.context.globalState.get<string[]>(SEEN_KEY) ?? []
    // Several windows can follow one session: each turn is learnt once.
    if (seen.includes(id)) return
    await this.context.globalState.update(SEEN_KEY, [...seen, id].slice(-SEEN_CAP))
    await this.context.globalState.update(key, [...this.records(key), record].slice(-HISTORY_CAP))
  }

  private startRun(unit: Unit, past: readonly TurnRecord[], now: number): Run {
    const est = estimate(unit, past, now / 1000)
    return { startedAt: now, deadline: null, unit, sample: est.sample, p50Raw: est.p50Raw, similar: est.similar }
  }

  private startMain(turn: Turn) {
    if (turn.isNotification) return
    const past = this.records(HISTORY_KEY).filter(isUserTurn)
    const unit: Unit = { f: extract(turn.prompt), project: this.watcher.model?.cwd ?? undefined, model: turn.model ?? undefined }
    const tails = past.flatMap(r => (r.tailS === undefined ? [] : [r.tailS])).slice(-50)
    this.main = {
      ...this.startRun(unit, past, turn.startedAt),
      turnId: turn.id,
      isReliable: isReliable(past),
      tailS: tails.length >= MIN_SIMILAR ? (median(tails) ?? 0) : 0,
      plan: '',
      lastAgentEndAt: null,
      hadAgents: false,
    }
  }

  private runOf(agent: AgentRun): Run {
    let run = this.runs.get(agent.id)
    if (!run) {
      const past = this.records(AGENTS_KEY).filter(r => r.agent === agent.subagentType)
      run = this.startRun({ f: extract(agent.description), agent: agent.subagentType }, past, agent.startedAt)
      this.runs.set(agent.id, run)
      if (this.main) this.main.hadAgents = true
    }
    return run
  }

  private async onEvents(events: SessionEvent[]) {
    const now = Date.now()
    for (const event of events) {
      if (event.kind === 'turnStart') this.startMain(event.turn)
      if (event.kind === 'agentEnd') {
        if (this.main) this.main.lastAgentEndAt = event.agent.endedAt ?? now
        if (!event.agent.isError) {
          await this.remember(AGENTS_KEY, `agent:${event.agent.id}`, {
            f: extract(event.agent.description),
            agent: event.agent.subagentType,
            model: event.model ?? undefined,
            durS: round1(event.durS),
            endedAt: (event.agent.endedAt ?? now) / 1000,
          })
        }
      }
      if (event.kind === 'taskDone' && event.durS > 0) {
        const learnt = this.context.globalState.get<number[]>(TASKS_KEY) ?? []
        await this.context.globalState.update(TASKS_KEY, [...learnt, round1(event.durS)].slice(-TASKS_CAP))
      }
      if (event.kind === 'turnComplete') {
        const m = this.main
        this.main = null
        if (!m || event.turn.isNotification || event.isAborted || m.turnId !== event.turn.id) continue
        await this.remember(HISTORY_KEY, `turn:${m.turnId}`, {
          ...m.unit,
          durS: round1(event.durS),
          endedAt: event.endedAt / 1000,
          predP50: m.p50Raw > 0 ? round1(m.p50Raw) : undefined,
          tailS: m.hadAgents && m.lastAgentEndAt !== null ? round1(Math.max(0, event.endedAt - m.lastAgentEndAt) / 1000) : undefined,
        })
      }
    }
    this.render()
  }

  private view(now: number): { view: EtaView; remS: number | null } | null {
    const model = this.watcher.model
    if (!model) return null
    const turn = model.turn
    const elapsedOf = (startedAt: number, pausedMs = 0, waitingSince: number | null = null) =>
      Math.max(0, (now - startedAt - pausedMs - (waitingSince === null ? 0 : now - waitingSince)) / 1000)

    const shown = [...model.agents.values()]
      .filter(agent => agent.endedAt === null || now - agent.endedAt < ENDED_SHOWN_MS)
      .sort((a, b) => Number(a.endedAt !== null) - Number(b.endedAt !== null) || b.startedAt - a.startedAt)
    const running = shown.filter(agent => agent.endedAt === null)
    const hasEta = (agent: AgentRun) => Math.round(this.runOf(agent).similar) >= MIN_SIMILAR
    const agentsMax =
      running.length > 0 && running.every(hasEta) ? remainingOfMax(running.map(agent => ({ sample: this.runOf(agent).sample, elapsedS: elapsedOf(agent.startedAt) }))) : null

    let line: string | null = null
    let tone: EtaView['tone'] = 'plain'
    let remS: number | null = null
    const m = this.main
    if (turn && turn.waitingSince !== null) {
      line = vscode.l10n.t('waiting for your answer · {0} elapsed', hms(elapsedOf(turn.startedAt, turn.pausedMs, turn.waitingSince)))
      tone = 'waiting'
    } else if (turn && m) {
      const elapsedS = elapsedOf(turn.startedAt, turn.pausedMs)
      const todos = model.todos
      const total = todos.length
      const done = todos.filter(todo => todo.status === 'completed').length
      const current = todos.find(todo => todo.status === 'in_progress')
      const learnt = (this.context.globalState.get<number[]>(TASKS_KEY) ?? []).slice(-50)
      const taskRem = total > done ? taskRemaining(learnt, todos.filter(todo => todo.status === 'pending').length, current ? (now - current.since) / 1000 : null) : null
      const evidence = [taskRem, agentsMax === null ? null : agentsMax.p50 + m.tailS].filter((item): item is number => item !== null)
      const longest = evidence.length ? Math.max(...evidence) : null
      let r: Remaining | null = null
      if (longest !== null) r = { p10: longest, p50: longest, p90: longest, overdue: false }
      else if (m.isReliable && Math.round(m.similar) >= MIN_SIMILAR) r = remaining(m.sample, elapsedS)
      const plan = `${total}|${model.agents.size}`
      if (plan !== m.plan) {
        m.plan = plan
        m.deadline = null
      }
      const held = r === null ? null : hold(m, now, r)
      const tasks = total > 0 ? vscode.l10n.t(' · tasks {0}/{1}', done, total) : ''
      if (held === null) line = vscode.l10n.t('working · {0} elapsed', hms(elapsedS)) + tasks
      else if (held.overdue) {
        line = vscode.l10n.t('longer than usual · {0} elapsed', hms(elapsedS)) + tasks
        tone = 'late'
      } else {
        line = vscode.l10n.t('{0} left', hms(held.p50)) + tasks
        tone = 'normal'
        remS = held.p50
      }
    } else if (turn) {
      line = vscode.l10n.t('working · {0} elapsed', hms(elapsedOf(turn.startedAt, turn.pausedMs)))
    }

    const agents: EtaAgentView[] = (isOn('eta.agents') ? shown : []).slice(0, AGENT_ROWS).map(agent => {
      const run = this.runOf(agent)
      const activity = this.watcher.activity.get(agent.id)
      const isRunning = agent.endedAt === null
      const r = isRunning && hasEta(agent) ? hold(run, now, remaining(run.sample, elapsedOf(agent.startedAt))) : null
      const elapsed = hms(((agent.endedAt ?? now) - agent.startedAt) / 1000)
      return {
        mark: isRunning ? '●' : agent.isError ? '✗' : '✓',
        name: agent.description.slice(0, 40),
        detail: isRunning ? (activity?.tool ?? vscode.l10n.t('starting')) : agent.isError ? vscode.l10n.t('failed') : vscode.l10n.t('done'),
        model: shortModel(activity?.model ?? null),
        time: r === null ? vscode.l10n.t('{0} elapsed', elapsed) : r.overdue ? vscode.l10n.t('longer than usual') : vscode.l10n.t('{0} left', hms(r.p50)),
      }
    })
    if (!isOn('eta.countdown')) line = null
    if (line === null && agents.length === 0) return null
    return { view: { line: line ?? (running.length === 1 ? vscode.l10n.t('1 agent running') : vscode.l10n.t('{0} agents running', running.length)), tone, agents, meanwhile: this.meanwhile(remS, now) }, remS }
  }

  private meanwhile(remS: number | null, now: number): string | null {
    if (remS === null || !isOn('eta.meanwhile')) return null
    const bucket = bucketOf(remS)
    const root = this.watcher.model?.cwd ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
    if (!bucket || !root) return null
    const key = `${root}|${bucket}`
    if (!this.pending.has(key) && now - (this.lastTry.get(key) ?? 0) >= SUGGESTION_RETRY_MS) {
      this.lastTry.set(key, now)
      void this.suggest(root, bucket, Math.max(1, Math.round(remS / 60)), key)
    }
    const cached = (this.context.globalState.get<Record<string, Suggestion>>(SUGGESTIONS_KEY) ?? {})[key]
    return cached && now - cached.at < SUGGESTION_TTL_MS ? cached.text : null
  }

  private async suggest(root: string, bucket: Bucket, minutes: number, key: string) {
    this.pending.add(key)
    try {
      const file = path.join(root, '.beads', 'issues.jsonl')
      const stat = await fs.stat(file).catch(() => null)
      if (!stat) return
      const all = this.context.globalState.get<Record<string, Suggestion>>(SUGGESTIONS_KEY) ?? {}
      const cached = all[key]
      if (cached && cached.mtime === stat.mtimeMs && Date.now() - cached.at < SUGGESTION_TTL_MS) return
      const list = candidates(await fs.readFile(file, 'utf8'))
      if (list.length === 0) return
      const lines = list.map(b => `- [P${b.priority}, ${b.status}] ${b.title.slice(0, 110)}`).join('\n')
      const reply = await (await backend()).complete({
        role: 'scout',
        timeoutMs: 30_000,
        prompt:
          `A developer is waiting about ${minutes} minutes for their agent to finish. ` +
          `These are their open tickets (P0 = urgent):\n${lines}\n\n` +
          `Pick ONE ticket from this list to do or move forward in ${GUIDANCE[bucket]}. ` +
          `Reply with a single line in ${replyLanguage()}, 60 characters at most, starting with an imperative verb ` +
          'and naming the ticket by a few words of its title. No preamble.',
      })
      const text = reply.ok ? (reply.text.trim().split('\n')[0] ?? '').slice(0, 80) : ''
      if (!text) return
      await this.context.globalState.update(SUGGESTIONS_KEY, { ...all, [key]: { text, at: Date.now(), mtime: stat.mtimeMs } })
      this.render()
    } catch {
      // A missing or unreadable beads file: no meanwhile line.
    } finally {
      this.pending.delete(key)
    }
  }

  /** The ⏱ button under the chat input: the time left and the sub-agents, on demand. */
  async show() {
    const view = this.store.state.eta
    if (!view) return void vscode.window.showInformationMessage(vscode.l10n.t('No turn in progress'))
    const items: vscode.QuickPickItem[] = [
      { label: `$(watch) ${view.line}` },
      ...view.agents.map(agent => ({ label: `${agent.mark} ${agent.name}`, description: agent.time, detail: [agent.detail, agent.model].filter(Boolean).join(' · ') })),
      ...(view.meanwhile ? [{ label: `$(lightbulb) ${view.meanwhile}`, description: vscode.l10n.t('meanwhile:') }] : []),
    ]
    await vscode.window.showQuickPick(items, { title: vscode.l10n.t('Agent Mods: time left') })
  }

  render() {
    const result = isModOn('eta') && (isOn('eta.countdown') || isOn('eta.agents')) ? this.view(Date.now()) : null
    this.store.set({ eta: result?.view ?? null })
    if (!result) {
      this.item.hide()
      if (this.timer) clearInterval(this.timer)
      this.timer = undefined
      return
    }
    const { view } = result
    // Once per turn, say when it runs past its estimate: the Agents window has no status bar to show it.
    const turnId = this.watcher.model?.turn?.id ?? null
    if (view.tone === 'late' && turnId && this.alerted !== turnId && isOn('eta.alert')) {
      this.alerted = turnId
      void vscode.window.showInformationMessage(`⏱ ${vscode.l10n.t('This turn is taking longer than usual: {0}', view.line)}`)
    }
    const icon = view.tone === 'late' ? '$(warning)' : view.tone === 'waiting' ? '$(question)' : view.tone === 'normal' ? '$(watch)' : '$(sync~spin)'
    this.item.text = `${icon} ${view.line}`
    const tooltip = new vscode.MarkdownString(undefined, true)
    tooltip.appendMarkdown(`**${view.line}**\n\n`)
    for (const agent of view.agents) tooltip.appendMarkdown(`${agent.mark} ${agent.name} · ${agent.detail} · ${agent.model} · ${agent.time}  \n`)
    if (view.meanwhile) tooltip.appendMarkdown(`\n*${vscode.l10n.t('meanwhile:')}* ${view.meanwhile}`)
    this.item.tooltip = tooltip
    this.item.show()
    this.timer ??= setInterval(() => this.render(), TICK_MS)
  }
}
