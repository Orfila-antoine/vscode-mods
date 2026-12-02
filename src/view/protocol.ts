// Messages between the extension host and the Backstage webview.

import type { FeatureFlags } from '../featureList'

export type Verdict = { claim: string; line: string; detail: string; kind: 'CONFIRMED' | 'REFUTED' | 'INCONCLUSIVE' | 'ERROR' }

export type EtaAgentView = { mark: '●' | '!' | '✓' | '✗'; name: string; detail: string; model: string; time: string }
export type EtaView = { line: string; tone: 'normal' | 'late' | 'plain' | 'waiting'; agents: EtaAgentView[]; meanwhile: string | null }

export type ViewState = {
  session: string | null
  isWorking: boolean
  backend: string | null
  busy: string | null
  canUndo: boolean
  suggestions: string[]
  isSuggesting: boolean
  verdict: Verdict | null
  isVerifying: boolean
  contextPercent: number
  showHandoff: boolean
  handoffSummary: boolean
  next: string | null
  startLine: string | null
  eta: EtaView | null
  features: FeatureFlags | null
}

export const EMPTY_VIEW: ViewState = {
  session: null,
  isWorking: false,
  backend: null,
  busy: null,
  canUndo: false,
  suggestions: [],
  isSuggesting: false,
  verdict: null,
  isVerifying: false,
  contextPercent: 0,
  showHandoff: false,
  handoffSummary: false,
  next: null,
  startLine: null,
  eta: null,
  features: null,
}

export type Action =
  | 'rewrite'
  | 'refine'
  | 'write'
  | 'verify'
  | 'refute'
  | 'undo'
  | 'handoff'
  | 'carry'
  | 'suggest'
  | 'useSuggestion'
  | 'useNext'
  | 'wipe'
  | 'dismissVerdict'
  | 'features'
  | 'sendDraft'

export type HostMessage =
  | { type: 'state'; state: ViewState }
  | { type: 'draft'; text: string }
  | { type: 'wipe'; effect: string; text: string }
  | { type: 'sparks'; label: string }

export type ViewMessage =
  | { type: 'ready' }
  | { type: 'draft'; text: string }
  | { type: 'action'; action: Action; arg?: string; draft?: string }
