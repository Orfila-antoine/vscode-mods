// VS Code stores each chat in <workspaceStorage>/<hash>/chatSessions/<session>.jsonl, an
// append-only mutation log (src/vs/workbench/contrib/chat/common/model/objectMutationLog.ts):
// kind 0 = initial state, 1 = set at path k, 2 = push v at path k (truncating to i first),
// 3 = delete at path k. Older builds wrote the whole state as <session>.json.
// It is flushed about once a minute, so only slow-moving facts are read from it: the model and
// the context used by the latest request.

type Path = (string | number)[]
type LogEntry = { kind: number; v?: unknown; k?: Path; i?: number }

function parent(state: unknown, path: Path) {
  let current = state as Record<string | number, unknown>
  for (let i = 0; i < path.length - 1; i++) current = current?.[path[i]!] as Record<string | number, unknown>
  return current
}

export function replay(content: string): unknown {
  const trimmed = content.trim()
  if (!trimmed) return undefined
  if (!trimmed.startsWith('{"kind"')) {
    try {
      return JSON.parse(trimmed)
    } catch {
      return undefined
    }
  }
  let state: unknown
  for (const line of trimmed.split('\n')) {
    if (!line.trim()) continue
    let entry: LogEntry
    try {
      entry = JSON.parse(line) as LogEntry
    } catch {
      continue
    }
    if (entry.kind === 0) {
      state = entry.v
      continue
    }
    if (state === undefined || !entry.k?.length) continue
    const target = parent(state, entry.k)
    if (!target || typeof target !== 'object') continue
    const key = entry.k[entry.k.length - 1]!
    if (entry.kind === 1) target[key] = entry.v
    else if (entry.kind === 3) target[key] = undefined
    else if (entry.kind === 2) {
      const array = Array.isArray(target[key]) ? (target[key] as unknown[]) : []
      if (entry.i !== undefined) array.length = entry.i
      if (Array.isArray(entry.v)) array.push(...entry.v)
      target[key] = array
    }
  }
  return state
}

export type ChatFacts = { model: string | null; contextTokens: number | null; tokenLimit: number | null }

export function factsOf(state: unknown): ChatFacts {
  const requests = (state as { requests?: unknown[] } | undefined)?.requests
  const facts: ChatFacts = { model: null, contextTokens: null, tokenLimit: null }
  if (!Array.isArray(requests)) return facts
  for (const request of [...requests].reverse()) {
    const item = (request ?? {}) as { modelId?: unknown; contextUsage?: { currentTokens?: unknown; tokenLimit?: unknown }; promptTokens?: unknown }
    if (facts.model === null && typeof item.modelId === 'string') facts.model = item.modelId
    if (facts.contextTokens === null) {
      if (typeof item.contextUsage?.currentTokens === 'number') {
        facts.contextTokens = item.contextUsage.currentTokens
        if (typeof item.contextUsage.tokenLimit === 'number') facts.tokenLimit = item.contextUsage.tokenLimit
      } else if (typeof item.promptTokens === 'number') facts.contextTokens = item.promptTokens
    }
    if (facts.model !== null && facts.contextTokens !== null) break
  }
  return facts
}
