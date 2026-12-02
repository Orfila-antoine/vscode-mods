import * as vscode from 'vscode'

// One log for the whole extension, in Output › Agent Mods and on disk (Developer: Open Extension
// Logs Folder), so a button that seems to do nothing leaves a trace even in the Agents window,
// which has no Output panel of its own.
let channel: vscode.LogOutputChannel | undefined

export const log = (): vscode.LogOutputChannel => (channel ??= vscode.window.createOutputChannel('Agent Mods', { log: true }))

const describe = (error: unknown) => (error instanceof Error ? (error.stack ?? error.message) : String(error))

/** Registers a command that logs each run and never fails silently. */
export function command(id: string, run: (...args: unknown[]) => unknown): vscode.Disposable {
  return vscode.commands.registerCommand(id, async (...args: unknown[]) => {
    log().info(`▶ ${id}`)
    try {
      return await run(...args)
    } catch (error) {
      log().error(`${id} failed: ${describe(error)}`)
      const show = vscode.l10n.t('Show log')
      void vscode.window.showErrorMessage(vscode.l10n.t('Agent Mods: {0} failed: {1}', id, error instanceof Error ? error.message : String(error)), show).then(choice => {
        if (choice) log().show()
      })
    }
  })
}
