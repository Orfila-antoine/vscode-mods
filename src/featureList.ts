// The feature list, shared with the webview: no VS Code import here.

export const FEATURES = {
  'backstage.prompts': 'Rewrite, Refine, Write prompt and Undo',
  'backstage.suggestions': 'Three next prompts after every answer (one model call per answer)',
  'backstage.verify': 'Verify and Refute (read-only scout)',
  'backstage.handoff': 'Handoff → new chat from 50 % of context',
  'cues.next': 'The Next: step in the status bar and the view',
  'cues.startLine': 'Start-of-session line (weeks in a row, bead to resume)',
  'cues.pushSparks': 'Sparks on git push',
  'cues.context': 'Cues context in the hooks (the agent ends answers with Next:, options state consequences)',
  'eta.countdown': 'Time left in the turn, in the status bar and the view',
  'eta.agents': 'One line per sub-agent',
  'eta.meanwhile': 'Meanwhile line from your open beads (one model call per duration range every 30 min)',
  'eta.alert': 'A notice when a turn runs longer than usual',
  'mirror.spiral': 'Spot a spiral (the same request, answer or failing tool three times) and offer to break the loop',
  'wipe.onNewSession': 'Wipe when a new session starts',
} as const

export type Feature = keyof typeof FEATURES
export type FeatureFlags = Record<Feature, boolean>
export const MODS = ['backstage', 'cues', 'eta', 'mirror', 'wipe'] as const
export type Mod = (typeof MODS)[number]
