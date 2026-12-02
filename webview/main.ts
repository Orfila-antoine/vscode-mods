import { DEFAULT, EFFECTS, EFFECT_NAMES, glyphsOf } from '../src/mods/wipe/effects'
import type { Feature } from '../src/featureList'
import { EMPTY_VIEW, type Action, type HostMessage, type ViewMessage, type ViewState } from '../src/view/protocol'

declare function acquireVsCodeApi(): { postMessage(message: ViewMessage): void }

const vscode = acquireVsCodeApi()

/** The display-language strings the host injects (window.__l10n), keyed by their English text. */
const STRINGS: Record<string, string> = (window as unknown as { __l10n?: Record<string, string> }).__l10n ?? {}
const t = (text: string, ...args: (string | number)[]) => (STRINGS[text] ?? text).replace(/\{(\d+)\}/g, (match, i: string) => String(args[Number(i)] ?? match))
/** Served to the Agent Mods canvas rather than a VS Code webview: clicks send into the session. */
const isCanvas = document.documentElement.classList.contains('canvas')
const post = (message: ViewMessage) => vscode.postMessage(message)

const IDEAS: [string, string][] = [
  ['clarify', 'Clarify'],
  ['simplify', 'Simplify'],
  ['distill', 'Distill'],
  ['focus', 'Focus'],
  ['harden', 'Harden'],
  ['expand', 'Expand'],
  ['overdrive', 'Overdrive'],
]
const TYPES: [string, string][] = [
  ['question', 'Question'],
  ['ui', 'UI change'],
  ['bug', 'Bug fix'],
  ['feature', 'Feature / ticket'],
  ['review', 'Code review'],
  ['investigate', 'Investigation'],
  ['tooling', 'Tooling / config'],
]

const ALNUM = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
const TRAIL = 7
const FRAME_MS = 100
const REVEAL_FRAMES = 10
const glyph = () => ALNUM[Math.floor(Math.random() * ALNUM.length)] ?? ' '

let state: ViewState = { ...EMPTY_VIEW }
/** A feature is on unless the host says otherwise. */
const on = (feature: Feature) => state.features?.[feature] !== false
const isBackstageOn = () => on('backstage.prompts') || on('backstage.suggestions') || on('backstage.verify') || on('backstage.handoff')
let picker: 'idea' | 'type' | null = null
let reveal: { lines: string[]; since: number } | null = null
let rainSince: number | null = null
let animation: number | undefined

const app = document.getElementById('app') as HTMLDivElement
const fx = document.getElementById('fx') as HTMLCanvasElement

// ---------- DOM helpers ----------

type Props = { class?: string; title?: string; onClick?: () => void; disabled?: boolean; style?: string; key?: string }
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: (Node | string | null | false)[]) {
  const node = document.createElement(tag)
  if (props.class) node.className = props.class
  if (props.title) node.title = props.title
  if (props.style) node.setAttribute('style', props.style)
  if (props.key) node.dataset.key = props.key
  if (props.onClick) node.addEventListener('click', props.onClick)
  if (props.disabled && node instanceof HTMLButtonElement) node.disabled = true
  for (const child of children) if (child !== null && child !== false) node.append(child)
  return node
}

const act = (action: Action, arg?: string) => post({ type: 'action', action, arg, draft: draft.value })
const button = (label: string, onClick: () => void, options: { hotkey?: string; title?: string; class?: string; disabled?: boolean } = {}) =>
  el(
    'button',
    { class: `btn ${options.class ?? ''}`, title: options.title ?? (options.hotkey ? t('{0} ({1})', label, options.hotkey) : label), onClick, disabled: options.disabled },
    label,
  )

// ---------- draft (kept outside render so typing is never interrupted) ----------

const draft = el('textarea', { class: 'draft', title: t('Draft your prompt, then ✨✏️ (Ctrl+Enter). The result also goes to the chat input.') }) as HTMLTextAreaElement
draft.placeholder = isCanvas ? t('Draft a prompt… (✨✏️ rewrites it, Ctrl+Enter sends it)') : t('Draft a prompt… (Ctrl+Enter: ✨✏️)')
draft.rows = 3
const sendRow = el('div', { class: 'send-row' }, button(t('Send ↵'), () => act('sendDraft'), { title: t('Send the draft into this session (Ctrl+Enter)') }))
let draftTimer: number | undefined
draft.addEventListener('input', () => {
  window.clearTimeout(draftTimer)
  draftTimer = window.setTimeout(() => post({ type: 'draft', text: draft.value }), 150)
})
draft.addEventListener('keydown', event => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    act(isCanvas ? 'sendDraft' : 'rewrite')
  }
})

const top = el('div', { class: 'top' })
const suggest = el('section', { class: 'suggest' })
const bottom = el('div', { class: 'bottom' })
app.append(top, draft, ...(isCanvas ? [sendRow] : []), suggest, bottom)

// ---------- render ----------

function gauge() {
  const percent = state.contextPercent
  const color = percent > 80 ? 'red' : percent > 50 ? 'yellow' : 'green'
  return el(
    'div',
    { class: 'gauge', title: t('Context used: {0} %', percent) },
    el('div', { class: `fill ${color}`, style: `width:${Math.min(100, percent)}%` }),
  )
}

function renderTop() {
  const status = state.session ? (state.isWorking ? t('● working') : t('○ idle')) : t('no agent session found')
  const header = el(
    'header',
    {},
    el('span', { class: state.isWorking ? 'live' : 'dim', title: state.session ?? '' }, status),
    state.session ? el('span', { class: 'dim' }, t(' · {0} % context', state.contextPercent)) : null,
    state.backend ? el('span', { class: 'dim right' }, state.backend) : null,
  )
  const children: (Node | null)[] = [header, state.session ? gauge() : null]
  if (state.startLine) children.push(el('div', { class: 'start' }, state.startLine))
  if (!isBackstageOn()) {
    // Nothing of backstage left: only the header and the start line.
  } else if (state.busy) children.push(el('div', { class: 'busy' }, el('span', { class: 'spinner' }), state.busy))
  else if (picker) {
    const items = picker === 'idea' ? IDEAS : TYPES
    children.push(
      el(
        'div',
        { class: 'band' },
        el('span', { class: 'dim' }, picker === 'idea' ? t('Refine: ') : t('Prompt type: ')),
        ...items.map(([kind, label], i) =>
          button(t(label), () => {
            const action: Action = picker === 'idea' ? 'refine' : 'write'
            picker = null
            act(action, kind)
            render()
          }, { hotkey: String(i + 1) }),
        ),
        button(t('Cancel'), () => ((picker = null), render()), { hotkey: 'c' }),
      ),
    )
  } else {
    const handoffColor = state.contextPercent > 80 ? 'red' : state.contextPercent > 50 ? 'yellow' : 'green'
    children.push(
      el(
        'div',
        { class: 'band' },
        on('backstage.prompts') ? button('✨✏️', () => act('rewrite'), { hotkey: 'r', title: t('Rewrite the draft clear and precise (r)') }) : null,
        on('backstage.prompts') ? button(t('Refine…'), () => ((picker = 'idea'), render()), { hotkey: 'i' }) : null,
        on('backstage.prompts') ? button(t('Write prompt…'), () => ((picker = 'type'), render()), { hotkey: 'w' }) : null,
        on('backstage.verify')
          ? button(state.isVerifying ? t('Verifying…') : t('Verify'), () => act('verify'), {
              hotkey: 'v',
              disabled: state.isVerifying,
              title: t('A read-only scout checks the selected sentence, or the weakest claim of the last answer (v)'),
            })
          : null,
        state.canUndo && on('backstage.prompts') ? button(t('Undo'), () => act('undo'), { hotkey: 'u' }) : null,
        state.showHandoff && !state.handoffSummary ? button(t('Handoff → new chat'), () => act('handoff'), { hotkey: 'p', class: `handoff ${handoffColor}` }) : null,
        state.handoffSummary ? button(t('Carry → new chat'), () => act('carry'), { class: 'handoff green', title: t('Open a new chat with the handoff summary') }) : null,
      ),
    )
  }
  top.replaceChildren(...children.filter((child): child is Node => child !== null))
}

function renderSuggest() {
  if (!on('backstage.suggestions')) return suggest.replaceChildren()
  const isAnimating = state.isSuggesting || reveal !== null
  if (state.isWorking && !isAnimating) return suggest.replaceChildren()
  if (isAnimating) {
    const rows = [0, 1, 2].map(row => el('div', { class: 'row' }, el('span', { class: 'key dim' }, `[ ${row + 1} ]`), el('pre', { class: 'matrix', key: `m${row}` })))
    suggest.replaceChildren(...rows)
    startAnimation()
    return
  }
  if (state.suggestions.length === 0) {
    suggest.replaceChildren(
      state.session && !state.isWorking ? el('div', { class: 'dim small' }, button(t('Suggest next prompts'), () => act('suggest'), { class: 'link' })) : '',
    )
    return
  }
  suggest.replaceChildren(
    ...state.suggestions.map((line, i) =>
      el('div', { class: 'row' }, button(String(i + 1), () => act('useSuggestion', String(i)), { hotkey: String(i + 1), class: 'key', title: isCanvas ? t('Send to this session ({0})', i + 1) : t('Put in the chat input ({0})', i + 1) }), el('span', { class: 'line', title: line, onClick: () => act('useSuggestion', String(i)) }, line)),
    ),
  )
}

function renderBottom() {
  const children: Node[] = []
  const v = state.verdict
  if (v) {
    children.push(
      el(
        'section',
        { class: `verdict ${v.kind.toLowerCase()}` },
        el('div', { class: 'claim' }, `“${v.claim}”`),
        el('div', { class: 'line' }, v.line.replace(/^(CONFIRMED|REFUTED|INCONCLUSIVE)\b/, word => (word === 'CONFIRMED' ? t('CONFIRMED') : word === 'REFUTED' ? t('REFUTED') : t('INCONCLUSIVE')))),
        v.detail ? el('div', { class: 'detail' }, v.detail) : null,
        button(t('Dismiss'), () => act('dismissVerdict'), { class: 'link' }),
      ),
    )
  }
  if (state.next && !state.isWorking) {
    children.push(el('section', { class: 'next', title: t('Put this step in the chat input'), onClick: () => act('useNext') }, el('span', { class: 'dim' }, t('next: ')), state.next))
  }
  const eta = state.eta
  if (eta) {
    children.push(
      el(
        'section',
        { class: 'eta' },
        el('div', { class: `main ${eta.tone}` }, eta.line),
        ...eta.agents.map(agent =>
          el(
            'div',
            { class: `agent ${agent.mark === '●' ? 'running' : agent.mark === '✗' ? 'failed' : 'done'}` },
            el('span', { class: 'mark' }, agent.mark),
            el('span', { class: 'name', title: agent.name }, agent.name),
            el('span', { class: 'time' }, agent.time),
            el('span', { class: 'detail' }, [agent.detail, agent.model].filter(Boolean).join(' · ')),
          ),
        ),
        eta.meanwhile ? el('div', { class: 'meanwhile' }, el('span', { class: 'dim' }, t('meanwhile: ')), eta.meanwhile) : null,
      ),
    )
  }
  children.push(
    el(
      'footer',
      {},
      on('backstage.verify') ? button(t('Refute…'), () => act('refute'), { class: 'link' }) : null,
      button(t('Wipe'), () => act('wipe'), { class: 'link', title: t('Play a wipe') }),
      button(t('Features…'), () => act('features'), { class: 'link', title: t('Turn features on or off') }),
    ),
  )
  bottom.replaceChildren(...children)
}

function render() {
  draft.hidden = !on('backstage.prompts')
  sendRow.hidden = !on('backstage.prompts')
  renderTop()
  renderSuggest()
  renderBottom()
}

// ---------- suggestion rain and decode (ported from backstage) ----------

function charsWide(node: HTMLElement) {
  const probe = el('span', { class: 'probe' }, 'MMMMMMMMMM')
  node.append(probe)
  const width = probe.getBoundingClientRect().width / 10 || 7
  probe.remove()
  return Math.max(10, Math.floor(node.getBoundingClientRect().width / width) - 1)
}

function startAnimation() {
  if (animation !== undefined) return
  rainSince ??= Date.now()
  animation = window.setInterval(() => {
    const rows = [...suggest.querySelectorAll<HTMLPreElement>('pre.matrix')]
    if (rows.length === 0 || (!state.isSuggesting && reveal === null)) {
      window.clearInterval(animation)
      animation = undefined
      rainSince = null
      return
    }
    const width = charsWide(rows[0]!)
    const now = Date.now()
    rows.forEach((pre, row) => {
      let html = ''
      if (reveal) {
        const step = Math.floor((now - reveal.since) / FRAME_MS)
        const visible = (reveal.lines[row] ?? '').slice(0, width)
        const resolved = Math.max(0, Math.floor((step / REVEAL_FRAMES) * visible.length * 1.3) - row * 3)
        html = [...visible].map((ch, x) => (x < resolved ? `<b>${escape(ch)}</b>` : `<i>${glyph()}</i>`)).join('')
      } else {
        const frame = Math.floor((now - (rainSince ?? now)) / FRAME_MS)
        const head = ((frame + row * 9) % (width + TRAIL)) - 1
        const trailStart = Math.max(0, head - TRAIL)
        html = Array.from({ length: width }, (_, x) => {
          const ch = glyph()
          return x === head ? `<b>${ch}</b>` : x >= trailStart && x < head ? `<s>${ch}</s>` : `<i>${ch}</i>`
        }).join('')
      }
      pre.innerHTML = html
    })
    if (reveal && now - reveal.since > REVEAL_FRAMES * FRAME_MS * 2) {
      reveal = null
      render()
    }
  }, FRAME_MS)
}

const escape = (ch: string) => (ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '&' ? '&amp;' : ch)

// ---------- canvas effects: wipe and sparks ----------

const FONT_PX = 12
let fxBusy = false

function canvasGrid() {
  const ratio = window.devicePixelRatio || 1
  const { innerWidth: width, innerHeight: height } = window
  fx.width = Math.round(width * ratio)
  fx.height = Math.round(height * ratio)
  const ctx = fx.getContext('2d')!
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
  const font = getComputedStyle(document.body).getPropertyValue('--vscode-editor-font-family') || 'monospace'
  ctx.font = `${FONT_PX}px ${font}`
  const cellW = ctx.measureText('M').width || 7
  const cellH = Math.round(FONT_PX * 1.35)
  return { ctx, width, height, cellW, cellH, columns: Math.max(10, Math.floor(width / cellW)), rows: Math.max(5, Math.floor(height / cellH)) }
}

const hex = (color: number) => `#${color.toString(16).padStart(6, '0')}`
const themeColor = (name: string, fallback: string) => getComputedStyle(document.body).getPropertyValue(name).trim() || fallback

function playWipe(effectName: string, text: string) {
  if (fxBusy) return
  const name = EFFECTS[effectName] ? effectName : (EFFECT_NAMES[Math.floor(Math.random() * EFFECT_NAMES.length)] ?? 'fade')
  const effect = EFFECTS[name]!
  const { ctx, width, height, cellW, cellH, columns, rows } = canvasGrid()
  // Top-aligned: the view reads from the top, unlike the terminal the original wiped.
  const body = text.trim() || 'new session'
  const wrapped = body.split('\n').reduce((count, line) => count + Math.max(1, Math.ceil(line.length / columns)), 0)
  const glyphs = glyphsOf(body, columns, Math.min(rows, wrapped))
  const background = themeColor('--vscode-sideBar-background', '#1e1e1e')
  const foreground = themeColor('--vscode-foreground', '#cccccc')
  const duration = 1500
  const started = performance.now()
  fxBusy = true
  fx.classList.add('on')
  app.classList.add('hidden')
  const frame = (time: number) => {
    const t = Math.min(1, (time - started) / duration)
    const cells = effect(glyphs, columns, rows, t)
    ctx.fillStyle = background
    ctx.fillRect(0, 0, width, height)
    ctx.textBaseline = 'top'
    for (let i = 0; i < columns * rows; i++) {
      const code = cells[i * 3]!
      const fg = cells[i * 3 + 1]!
      const bg = cells[i * 3 + 2]!
      const x = (i % columns) * cellW
      const y = Math.floor(i / columns) * cellH
      if (bg !== DEFAULT) {
        ctx.fillStyle = hex(bg)
        ctx.fillRect(x, y, cellW + 0.5, cellH + 0.5)
      }
      if (code !== 32) {
        ctx.fillStyle = fg === DEFAULT ? foreground : hex(fg)
        ctx.fillText(String.fromCodePoint(code), x, y)
      }
    }
    if (t < 1) requestAnimationFrame(frame)
    else {
      fx.classList.remove('on')
      app.classList.remove('hidden')
      ctx.clearRect(0, 0, width, height)
      fxBusy = false
    }
  }
  requestAnimationFrame(frame)
}

// Ported from cues/hooks/sparks.ts: eight rays, then the push label.
const SPARK_COLORS = ['#f1fa8c', '#ffa500', '#3a3a3a']
const RAYS = [0.1, 0.9, 0.3, 0.7, 0.5, 0.2, 0.8, 0.4].map((jitter, i) => ({ angle: (i / 8) * Math.PI * 2 + jitter * 0.4, speed: 0.6 + jitter * 0.9 }))

function playSparks(label: string) {
  if (fxBusy) return
  const { ctx, width, height, cellW, cellH, columns } = canvasGrid()
  const rows = 7
  const cx = Math.floor(Math.min(60, columns) / 2)
  const cy = 3
  const life = 12
  const frames = 50
  let frame = 0
  fxBusy = true
  fx.classList.add('on')
  const background = themeColor('--vscode-sideBar-background', '#1e1e1e')
  const timer = window.setInterval(() => {
    ctx.clearRect(0, 0, width, height)
    ctx.fillStyle = background
    ctx.globalAlpha = frame > frames - 5 ? (frames - frame) / 5 : 1
    ctx.fillRect(0, 0, width, rows * cellH)
    ctx.textBaseline = 'top'
    if (frame <= life) {
      ctx.fillStyle = SPARK_COLORS[Math.min(2, Math.floor((frame / life) * 3))]!
      const ch = frame < 5 ? '*' : frame < 9 ? '+' : '.'
      for (const { angle, speed } of RAYS) {
        const x = Math.round(cx + Math.cos(angle) * speed * frame * 1.8)
        const y = Math.round(cy + Math.sin(angle) * speed * frame * 0.3)
        if (y >= 0 && y < rows) ctx.fillText(ch, x * cellW, y * cellH)
      }
    }
    if (frame > 4) {
      ctx.fillStyle = '#50fa7b'
      ctx.fillText(label, (cx - Math.floor(label.length / 2)) * cellW, cy * cellH)
    }
    frame += 1
    if (frame > frames) {
      window.clearInterval(timer)
      ctx.globalAlpha = 1
      ctx.clearRect(0, 0, width, height)
      fx.classList.remove('on')
      fxBusy = false
    }
  }, 60)
}

// ---------- messages and keys ----------

window.addEventListener('message', (event: MessageEvent<HostMessage>) => {
  // In the canvas, only the page's own bridge script posts state; the host frame does not.
  if (isCanvas && event.source !== window) return
  const message = event.data
  if (message.type === 'state') {
    const wasSuggesting = state.isSuggesting
    state = message.state
    if (wasSuggesting && !state.isSuggesting && state.suggestions.length > 0) reveal = { lines: state.suggestions, since: Date.now() }
    render()
  } else if (message.type === 'draft') {
    if (draft.value !== message.text) draft.value = message.text
  } else if (message.type === 'wipe') playWipe(message.effect, message.text)
  else if (message.type === 'sparks') playSparks(message.label)
})

window.addEventListener('keydown', event => {
  const target = event.target as HTMLElement | null
  if (target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT') || event.ctrlKey || event.metaKey || event.altKey) return
  const key = event.key
  if (picker) {
    const items = picker === 'idea' ? IDEAS : TYPES
    const index = Number(key) - 1
    if (key === 'c' || key === 'Escape') picker = null
    else if (items[index]) {
      const kind = items[index]![0]
      const action: Action = picker === 'idea' ? 'refine' : 'write'
      picker = null
      act(action, kind)
    } else return
    render()
    return
  }
  const prompts = on('backstage.prompts')
  if (['1', '2', '3'].includes(key) && on('backstage.suggestions') && state.suggestions[Number(key) - 1]) act('useSuggestion', String(Number(key) - 1))
  else if (key === 'r' && prompts) act('rewrite')
  else if (key === 'i' && prompts) ((picker = 'idea'), render())
  else if (key === 'w' && prompts) ((picker = 'type'), render())
  else if (key === 'v' && on('backstage.verify')) act('verify')
  else if (key === 'u' && prompts && state.canUndo) act('undo')
  else if (key === 'p' && state.showHandoff) act('handoff')
  else return
  event.preventDefault()
})

render()
post({ type: 'ready' })
