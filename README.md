# Claude Mods for VS Code

[claude-mods](https://github.com/Orfila-antoine/claude-mods) rebuilt as a VS Code extension: **backstage**, **cues**, **eta-band** and **wipe**, for **GitHub Copilot Chat** (the VS Code chat and the Agents window) as well as Claude Code. Model calls go through Copilot by default.

The terminal mods hook into Claude Code's own interface. VS Code exposes no such API: an extension cannot draw inside the chat, read its input box or rewrite its messages. So this extension follows the session from its live transcript and draws in VS Code's own surfaces: a **Backstage** view in the activity bar, two status bar items, and the chat input, which it can fill but never send.

## How it follows a chat

| Agent | Transcript it reads |
|---|---|
| Copilot Chat in VS Code | `workspaceStorage/<hash>/GitHub.copilot-chat/transcripts/<session>.jsonl` |
| Copilot CLI, Agents window | `~/.copilot/session-state/<session>/events.jsonl` |
| Claude Code | `~/.claude/projects/<project>/<session>.jsonl` |

It follows whichever of this workspace's sessions moved last. Copilot Chat writes its transcript **only while chat hooks are set**, and flushes it each time a hook runs. So on first start, the extension offers to add `~/.copilot/hooks/claude-mods.json`: hooks that just `exit 0` on prompt, tool, sub-agent and stop events, plus the cues as session context. **Claude Mods: Set up hooks…** installs or removes it later. VS Code's `chat.useHooks` must stay on (the default).

The model and context used (for the handoff gauge) come from VS Code's own chat storage, `chatSessions/<session>.jsonl`, which VS Code writes about once a minute.

```
● working · 63 % context                     claude CLI
▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
Week 3 in a row, rest days are free.  Resume: Registration filters
[✨✏️] [Refine…] [Write prompt…] [Verify] [Undo] [Handoff → new chat]
┌──────────────────────────────────────────────────┐
│ the export button stopped working on registrations│
└──────────────────────────────────────────────────┘
[1] Run the auth spec alone and paste the first failing line
[2] Should expired tokens return 401 or redirect to /login?
[3] Check that refreshToken is still called on the mobile client
00:07:08 left · tasks 1/3
  ● Explore documents   Read    haiku 5.5  00:01:38 left
  meanwhile: Review the documents filter PR
```

## Install

Download `claude-mods-<version>.vsix` from the [releases](https://github.com/Orfila-antoine/vscode-mods/releases) (or the build artifact of the latest commit), then:

```
code --install-extension claude-mods-0.2.0.vsix
```

or **Extensions** › `…` › **Install from VSIX…**. Requires VS Code 1.95 or later.

## backstage

**A sharp prompt in one key.** Type a draft in the Backstage view. `✨✏️` (`Ctrl+Enter` in the draft, `r` in the view, `Ctrl+Alt+R` anywhere) rewrites it clear and precise from the recent conversation. `Refine…` rewrites it in a direction (Clarify, Simplify, Distill, Focus, Harden, Expand, Overdrive), `Write prompt…` writes one as a type (Question, UI change, Bug fix, Feature / ticket, Code review, Investigation, Tooling / config), from scratch when the draft is empty. The result replaces the draft and fills the chat input; you press Enter. `Undo` brings the draft back until you edit it.

**Catch Claude bluffing.** `Verify` sends a read-only scout (Read, Grep and Glob only) to check the sentence selected in the editor; with nothing selected, it first picks the weakest claim of Claude's last answer. The verdict, `CONFIRMED`, `REFUTED` or `INCONCLUSIVE` with its evidence, shows in the view and as a notification. `Refute…` checks a sentence you type.

**Three next prompts, not one.** After every answer, three distinct moves rain in as random letters and decode: the next step, the open point, a check. Click one or press `1` `2` `3` in the view (`Ctrl+Alt+1..3` anywhere) to put it in the chat input. Nothing is ever sent for you.

**Hand off before the context fills up.** From 50 % of context, `Handoff → new chat` appears, coloured like the gauge. It puts `/session-handoff` in the chat; when the answer starting with `# Session Handoff` arrives, a new chat opens with the summary in its input. It needs a `session-handoff` skill, prompt file or command in your setup.

Keys in the view: `r` rewrite · `i` Refine… · `w` Write prompt… · `v` Verify · `u` Undo · `p` Handoff · `1` `2` `3` suggestions.

## cues

- The status bar shows `→ next: …` from the `Next:` line the agent ends each answer with; click it to put it in the chat input.
- A new session opens with `Week 3 in a row, rest days are free.` and `Resume: <your bead in progress>` (from `.beads/issues.jsonl` when there is one), in the view and the status bar for 20 s.
- A successful `git push` plays eight sparks and `pushed 9199dfc -> main` at the top of the view when the turn ends, and in the status bar for 3 s.

The `Next:` line and the option consequences come from two lines of context. For Copilot they ride on the `sessionStart` hook of `~/.copilot/hooks/claude-mods.json` while `claudeMods.cues.enabled` is on; for Claude Code, **Set up hooks…** can add them as a `UserPromptSubmit` hook in `~/.claude/settings.json`. Both ask first; **Claude Mods: Remove hooks** takes them out.

## eta-band

While Claude works, the status bar shows the time left (`00:07:08 left · tasks 1/3`), and the view one line per running sub-agent with its current tool, its model and its own countdown, plus something to do meanwhile.

The estimator is the original one, unchanged: tasks left in Claude's task list times how long a task takes you, the sub-agents still running each estimated from past runs of its type (parallel agents end when the last one does), and the shape of the prompt alone only once it has proven close on your own turns (ten of them, seven in ten within a factor of two). Without either, it reads `working` with the time elapsed. The countdown only moves earlier unless new tasks or agents appear; once past, it reads `longer than usual`. Time waiting for your answer to a question is not counted. History keeps the shape of each prompt, never its text, in VS Code's global storage. The `meanwhile` line asks the scout model for one of your open beads that fits the time left, at most once per duration range every 30 minutes.

## wipe

When a new session starts (a new chat, `/clear`, `/new`), the Backstage view replays the previous conversation as text and plays one effect for 1.5 s: `blackhole`, `fall`, `dust`, `fade` or `tv`, random by default (`claudeMods.wipe.effect`). **Claude Mods: Play a wipe…** plays one without clearing anything. The chat itself cannot be animated: the wipe plays in the view, when it is visible, as soon as the new session writes its first line.

## Model calls

| When | Call |
|---|---|
| After every answer (and once for a resumed session, then cached) | 1 writer call for the three next prompts (`claudeMods.backstage.suggestions` turns it off) |
| `✨✏️`, `Refine…`, `Write prompt…` | 1 writer call per click |
| `Verify` | 1 scout run; with nothing selected, also 1 writer call to pick the weakest claim |
| `meanwhile` line | 1 scout call per duration range every 30 minutes, only with a `.beads/issues.jsonl` |

`claudeMods.backend` picks where they go:

- `vscode-lm`: a Copilot model (or any VS Code language model provider), through VS Code's Language Model API. `claudeMods.models.writer` (default `opus`) and `claudeMods.models.scout` (default `haiku`) are matched against the model names, so `opus` picks Copilot's Claude Opus; with no match, a Claude model, otherwise the first one. The scout gets read-only `read_file`, `grep` and `glob` tools confined to the workspace. VS Code asks once to let the extension use Copilot. The view shows the model each call used.
- `claude-cli`: `claude -p` on your Claude account (`--no-session-persistence`, no tools for the writer, `Read,Grep,Glob` only for the scout), with the same model settings as CLI aliases.
- `auto` (default): Copilot when VS Code offers a model, otherwise the CLI.

## Settings

| Setting | Default | |
|---|---|---|
| `claudeMods.backend` | `auto` | `auto` (Copilot first), `vscode-lm` or `claude-cli` |
| `claudeMods.claudePath` | `claude` | Path of the claude CLI |
| `claudeMods.models.writer` / `.scout` | `opus` / `haiku` | Models for each role |
| `claudeMods.insertMode` | `chat` | Fill the chat input, or copy to the clipboard |
| `claudeMods.transcriptsDir` | | Transcripts folder; empty: `$CLAUDE_CONFIG_DIR/projects` or `~/.claude/projects` |
| `claudeMods.sessionScope` | `workspace` | Follow this workspace's latest session (subfolders and worktrees included), or the latest anywhere; Copilot Chat sessions are always this window's |
| `claudeMods.contextWindow` | `0` | Tokens for the handoff gauge; 0: the limit Copilot reports, else 200,000 (1,000,000 for a `[1m]` model) |
| `claudeMods.backstage.suggestions` | `true` | Three next prompts after every answer |
| `claudeMods.eta.enabled` / `.meanwhile` | `true` | Countdown, and its meanwhile line |
| `claudeMods.cues.enabled` | `true` | Next step, start line, push sparks, and the cues context in the Copilot hooks |
| `claudeMods.wipe.effect` | `random` | Effect on a new session, or `off` |

## Limits

- The extension reads what the agents write to their transcripts. Copilot Chat writes none without hooks, and Copilot cloud sessions none locally; **Claude Mods: Show the followed session** says which file it follows.
- The Copilot transcript formats are internal to Copilot and VS Code, read as of VS Code 1.11x and Copilot Chat late 2026; a format change can break the following until the extension is updated.
- Copilot transcripts carry no token counts: the handoff gauge for a Copilot chat lags by up to a minute, the time VS Code takes to write its chat storage.
- Each hook is a process start per prompt, tool call and stop (a few milliseconds).
- The chat input is filled with `workbench.action.chat.open`. Where a chat does not take it (some agent windows), set `claudeMods.insertMode` to `clipboard`.
- Verify reads the selection of the text editor, not of the chat, which VS Code does not expose.
- Older Claude Code versions write no end-of-turn marker: a turn then counts as done 6 s after an answer with no pending tool.
- Copilot reads the cues once per session (`sessionStart`); a session started before the hooks were installed has none.

## Develop

```
npm install
npm run build        # dist/extension.js and dist/webview.js
npm test             # vitest: Claude and Copilot transcripts, chat storage, estimator, cues, backstage, hooks
npm run package      # typecheck, test, production build, claude-mods-<version>.vsix
```

`F5` with this folder open starts an Extension Development Host. The estimator, the backstage prompts, the cues logic and the wipe effects are copied from claude-mods unchanged, with their tests.

## License

MIT
