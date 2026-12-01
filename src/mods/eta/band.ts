import type { Point, Remaining, Unit } from './estimate'

export type Run = { startedAt: number; deadline: number | null; unit: Unit; sample: Point[]; p50Raw: number; similar: number }
type Bead = { id: string; title: string; status: string; priority: number; issue_type?: string; updated_at?: string; dependencies?: { type: string; depends_on_id: string }[] }

export function shortModel(model: string | null): string {
  const found = model?.match(/(fable|mythos|opus|sonnet|haiku)-(\d+)(?:-(\d+))?/)
  if (!found) return model ?? ''
  return `${found[1]} ${found[2]}${found[3] ? `.${found[3]}` : ''}`
}

export function hold(run: Run, now: number, r: Remaining): Remaining {
  const proposed = now + r.p50 * 1000
  if (run.deadline === null || proposed < run.deadline) run.deadline = proposed
  const left = (run.deadline - now) / 1000
  return r.overdue || left <= 0 ? { ...r, p50: 0, overdue: true } : { ...r, p50: left }
}

export function candidates(jsonl: string): Bead[] {
  const beads = jsonl.split('\n').flatMap(line => {
    try {
      return line.trim() ? [JSON.parse(line) as Bead] : []
    } catch {
      return []
    }
  })
  const closed = new Set(beads.filter(b => b.status === 'closed').map(b => b.id))
  return beads
    .filter(b => (b.status === 'open' || b.status === 'in_progress') && b.issue_type !== 'epic' && typeof b.title === 'string')
    .filter(b => !(b.dependencies ?? []).some(d => d.type === 'blocks' && !closed.has(d.depends_on_id)))
    .sort((a, b) => (a.priority ?? 9) - (b.priority ?? 9) || (b.updated_at ?? '').localeCompare(a.updated_at ?? ''))
    .slice(0, 30)
}
