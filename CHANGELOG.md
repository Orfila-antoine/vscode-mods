# Changelog

## 0.4.0

First Marketplace release (0.1 to 0.3 were internal builds).

- mirror, ported from claude-mods: spots a spiral (the same request, answer or failing tool three times) and offers to break the loop with a diagnostic prompt put in the chat input.
- A progress notification while a rewrite runs, a log (**Agent Mods: Show the log**, Output › Agent Mods) of every command, chat input read and write, and model reply, and an error message instead of silence when a command fails.
- ↗ Handoff and ⏱ time-left buttons under the chat input; a notice once a turn runs longer than its estimate (`agentMods.eta.alert`).
- No more activity bar icon or side bar view: Agent Mods lives in the buttons under the chat input and the status bar; Backstage opens as an editor tab on request. The 💡 button is always there.
- Releases from Conventional Commits and branches: `main` publishes releases (even minors), `next` pre-releases (odd minors); the workflow tags and creates the GitHub release itself.

- Flagged as Preview on the Marketplace.
- Renamed **Agent Mods — Copilot & Claude Code** (`orfila-antoine.agent-mods`); settings and commands move from `claudeMods.*` to `agentMods.*`. The Copilot hooks file becomes `~/.copilot/hooks/agent-mods.json` (the old one is removed), and the old cues hook in `~/.claude/settings.json` is still recognised for removal.
- Marketplace-ready: README with screenshots and a section on what the extension changes on your machine, gallery banner, homepage and bugs links.
- Release workflow: a `v*` tag publishes to the VS Code Marketplace (Trusted Publishing), to Open VSX (with an `OVSX_PAT` secret) and as a GitHub release.
- A switch per feature (`agentMods.<mod>.<feature>`) and per mod (`agentMods.<mod>.enabled`), grouped by mod in the Settings editor; **Turn features on or off…** checklist and a settings gear at the top of the Backstage view. A feature that is off makes no model call and leaves the Command Palette.
- Agents window: Agent Mods declares support (`capabilities.agentsWindow`), and Backstage shows there as an **Agent Mods Backstage canvas** — a Copilot extension installed in `~/.copilot/extensions/agent-mods/`, served by the VS Code extension from a token-protected loopback server, where suggestions and the draft are sent into the session — or as an editor tab (**Open Backstage in an editor tab**, `agentMods.agentsWindow.openBackstage`).
- On the chat input: ✨ rewrite, 🪄 refine, ✏️ write prompt, 💡 next prompts and 🔍 Verify buttons in the toolbar under it (`chat/input/status`), and `Ctrl+Alt+R/I/W/N` while it has focus. Rewrites read what is typed there and put the result back in place.
- `agentMods.insertMode` `auto` (new default) types into the composer in the Agents window, where opening the chat with a query does not reach it, guarded: typing that lands in a file is undone.
- French translation of commands, settings, messages, the Backstage view and the canvas (`package.nls.fr.json`, `l10n/bundle.l10n.fr.json`), with a test that every string is translated with its placeholders.
- Fixed: **Set up hooks…** and **Remove hooks** were missing from the Command Palette (the manifest still declared the 0.1 cues commands). A test now checks declared against registered commands.
- eta-band: each sub-agent on two lines, so names and tools stay readable in a narrow view.

## 0.2.0

- GitHub Copilot Chat: follows Copilot sessions in the VS Code chat (live transcript under the Copilot Chat workspace storage) and Copilot CLI / Agents window sessions (`~/.copilot/session-state`), converted to the same session model as Claude Code.
- `~/.copilot/hooks/claude-mods.json`, offered on first start: hooks that make Copilot write its transcript live, and carry the cues as session context. **Set up hooks…** and **Remove hooks** replace the cues hook commands.
- Handoff gauge for Copilot from VS Code's chat storage (`contextUsage`).
- `auto` backend now prefers Copilot through the Language Model API; the view shows the model a call used. Unmatched model settings fall back to a Claude model, then the first one.

## 0.1.0

- First VS Code version of claude-mods: backstage (rewrite, Refine, Write prompt, Verify scout, three next prompts, handoff), cues (Next: step, start-of-session line, push sparks, optional UserPromptSubmit hook), eta-band (turn and sub-agent countdown, meanwhile line) and wipe (five effects on a new session).
- Follows Claude Code sessions from their transcripts; model calls through the claude CLI or a VS Code language model.
