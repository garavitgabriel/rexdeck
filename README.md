# rexdeck

Terminal cockpits for Claude Code agents running in [Rex](https://www.superlogical.com/rex), built with [vercel-labs/tui](https://github.com/vercel-labs/tui).

> Status: early, private preview. Public release coming.

| Command | What it shows |
|---|---|
| `rexdeck agents` | One card per agent pane across every Rex session: status (needs you / working / done / idle), task name, project, live context gauge. Click or Enter jumps to the pane. |
| `rexdeck builders` | A chief's triage board for parallel builder worktrees: who needs you (open questions, waiting on a prompt, failing checks, unreviewed PRs), who is silent, what can be cleaned up. |
| `rexdeck context [pid]` | Live context and token view of one Claude Code session. |
| `rexdeck cockpit [hub]` | Your all-day hub session's ledger, delegated work and controls. *(in progress)* |
| `rexdeck keys` | Installs `ctrl+b a/b/c/m` bindings into Rex. |
| `rexdeck doctor` | Checks node, rex, gh and your config. |

## Install

```sh
git clone <repo> && cd rexdeck && npm install && npm link   # needs Node 24+
rexdeck doctor
rexdeck keys            # ctrl+b a agents · b builders · c context · m cockpit
```

Settings live in `~/.config/rexdeck/config.json` (see `examples/config.json`). Nothing personal is hard-coded: hubs, their files and their commands are all config.
