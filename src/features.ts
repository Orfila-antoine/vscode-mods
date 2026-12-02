import * as vscode from 'vscode'

// One switch per feature, under agentMods.<mod>.<feature>. A feature is on only when its mod's
// `enabled` switch is on too, so a whole mod can be turned off without losing the detail.

import { FEATURES, MODS, type Feature, type FeatureFlags, type Mod } from './featureList'

export { FEATURES, MODS, type Feature, type FeatureFlags, type Mod }

const config = () => vscode.workspace.getConfiguration('agentMods')

export const isModOn = (mod: Mod) => config().get<boolean>(`${mod}.enabled`) !== false

export function isOn(feature: Feature): boolean {
  const mod = feature.split('.')[0] as Mod
  return isModOn(mod) && config().get<boolean>(feature) !== false
}

export const flags = (): FeatureFlags => Object.fromEntries(Object.keys(FEATURES).map(key => [key, isOn(key as Feature)])) as FeatureFlags

/** Writes a switch where it is already set (workspace or user), else in user settings. */
async function write(key: string, value: boolean) {
  const inspected = config().inspect<boolean>(key)
  const target = inspected?.workspaceFolderValue !== undefined
    ? vscode.ConfigurationTarget.WorkspaceFolder
    : inspected?.workspaceValue !== undefined
      ? vscode.ConfigurationTarget.Workspace
      : vscode.ConfigurationTarget.Global
  await config().update(key, value, target)
}

type Item = vscode.QuickPickItem & { key: string }

/** One checklist for every feature; a mod turns off when none of its features is picked. */
export async function pickFeatures() {
  const items: Item[] = []
  for (const mod of MODS) {
    items.push({ key: '', label: mod === 'eta' ? 'eta-band' : mod, kind: vscode.QuickPickItemKind.Separator })
    for (const [key, description] of Object.entries(FEATURES)) {
      if (!key.startsWith(`${mod}.`)) continue
      items.push({ key, label: key.slice(mod.length + 1), detail: vscode.l10n.t(description), picked: isOn(key as Feature) })
    }
  }
  const chosen = await vscode.window.showQuickPick(items, { canPickMany: true, title: vscode.l10n.t('Agent Mods: features'), placeHolder: vscode.l10n.t('Checked features are on'), ignoreFocusOut: true })
  if (!chosen) return
  const picked = new Set(chosen.map(item => item.key))
  for (const mod of MODS) {
    const keys = Object.keys(FEATURES).filter(key => key.startsWith(`${mod}.`))
    const anyOn = keys.some(key => picked.has(key))
    if (isModOn(mod) !== anyOn) await write(`${mod}.enabled`, anyOn)
    // A mod turned off keeps its features' own switches, ready for when it comes back.
    if (anyOn) for (const key of keys) if ((config().get<boolean>(key) !== false) !== picked.has(key)) await write(key, picked.has(key))
  }
}
