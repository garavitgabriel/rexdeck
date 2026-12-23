# rexdeck

Terminal cockpits for [Claude Code](https://claude.com/claude-code) agents running in [Rex](https://www.superlogical.com/rex), built with [vercel-labs/tui](https://github.com/vercel-labs/tui).

When you run several Claude Code sessions at once (a chief that hands work out, builders in their own git worktrees, background agents), the hard part is knowing which one needs you. rexdeck reads what Claude Code and git already write to disk and shows it as live boards in a Rex pane. It shows who is waiting on you, who is working, what came back, what never got reported, and how full each session's context is. The boards never push, merge or change your files. A fifth view, for files, is where you read, copy and edit what the sessions write ([docs/files.md](docs/files.md)).

![rexdeck in Rex: a Claude Code session working on the agents board, a builder return read in place, a builder card turning GOAL DONE live, the hub cockpit and the context view](docs/demo.gif)

![The builders board: one card per packet, triaged into needs you, working and not launched](docs/builders.png)

## Requirements

- [Rex](https://www.superlogical.com/rex), the terminal rexdeck runs in and jumps between panes of
- Node 24 or newer (rexdeck runs its TypeScript directly, with no build step)
- [Claude Code](https://claude.com/claude-code)
- Optional: the GitHub CLI `gh`, signed in, for PR state on the builders board
- Optional, for pictures in the files view other than PNG, GIF and BMP: `sips` (part of macOS), `magick` or `ffmpeg`
- Optional, for a web page over a Rex pane: macOS 14 or newer and `swiftc` (from Xcode or its command line tools), to build the [web pane](webpane/README.md)
- macOS is what it is built and tested on. Linux should work wherever Rex runs, but the picture converters haven't been tried there. Windows is untested.

rexdeck reads what Claude Code writes to `~/.claude` (sessions, transcripts, the context status file). Other agents that report their status to Rex (Codex, for example) appear on the agents board with their state, but without names, context gauges or the other Claude-specific details.

## Install

```sh
git clone https://github.com/garavitgabriel/rexdeck rexdeck
cd rexdeck
npm install
npm link            # puts `rexdeck` on your PATH
rexdeck keys        # adds ctrl+b a/b/c/f/m to Rex's init.lua (a backup is written first)
rexdeck doctor      # checks node, rex, gh and your config
```

`rexdeck keys --remove` takes the bindings out again. `rexdeck keys --prefix ctrl+a` uses another prefix. More keys come from config `"keys"`; `"{block}"` in a key's `args` is the pane the key was pressed in. A chief's own builders board on `ctrl+b shift+c`:

```json
"keys": { "shift+c": { "view": "builders", "open": "right", "size": 50, "args": ["--chief-of", "{block}"] } }
```

## Start here

To read a project's files, press `ctrl+b f`, or run `rexdeck files` in it. That needs no setup.

The boards need to know where your work is. `rexdeck init` writes a starter config to `~/.config/rexdeck/config.json` (only if there is none), makes a returns folder (`~/.local/share/rexdeck/returns`, or `--returns DIR`), copies three templates to `~/.config/rexdeck/templates/` and prints the next steps. `--dry-run` shows what it would write.

The templates (also in [`templates/`](templates/)) are the formats the builders board reads:

- [`packet.md`](templates/packet.md): one task for one builder, saved in a repo as `packets/<run>/<nn>-<name>.md`. Add that repo's `packets` folder to `builders.packets` in the config.
- [`return.md`](templates/return.md): what a builder writes into the returns folder when it finishes.
- [`CLAUDE-snippet.md`](templates/CLAUDE-snippet.md): paste it into a repo's `CLAUDE.md` so builder sessions write that return file.

## The five views

| Key | Command | What it shows |
|---|---|---|
| `ctrl+b a` | `rexdeck agents [--session NAME]` | One card per Claude Code pane across every Rex session: needs you, working, done or idle, with task name, project and a live context gauge. Enter jumps to the pane. Opens as a split on the right. |
| `ctrl+b b` | `rexdeck builders` | A chief's triage board for parallel builders in git worktrees. **Needs you**: the builder can't go on without you: it waits on a prompt, its checks fail, or its return says the goal was not met (a `## What is left` section). **Goal done**: the builder finished; open questions in its return show as a count and in YOUR MOVE ("answer 1 question, then merge"), and its decisions and deviations are notes to skim. **Ready**: only your merge is left; "no review on record" is a note, since GitHub can't show a chief's own review (a `*review*.md` with a `## Verdict` heading in the returns folder records one). **Working**: a live session is in the worktree. **Silent**: no session and no return for hours. **Clean up**: the worktree can go. With packets, it adds **Not launched** and **Merged**, and `l` launches a packet in a new tab. `y` shows the command that starts a packet's builder, launched or not, and copies it: the line its chief printed in chat (found again in the chief's transcript, so it survives the chat scrolling on), else the packet's `launch:` line. When the worktree already exists it also gives the part to run inside it. In that view ⏎ copies the selected command (↑↓ picks), and the board lets go of the mouse so a plain drag selects the text; long commands are drawn over several lines that paste back as one command. The detail panel says whose move it is, what the packet is about, the builder session and what its return holds. `p` shows a packet overview (`r` for the raw file), `a` the clean-up view of every worktree on the machine, and `?` every key. The footer shows only the keys that fit the selected card. Opens as a split on the right. |
| `ctrl+b c` | `rexdeck context [pid\|session-id]` | The context and token use of the Claude session in the pane you are in: a verdict on how many more messages fit, what is eating the context (tool results by tool, biggest results, events) and tips you can send to the session. |
| `ctrl+b m` | `rexdeck hub [name]` (or `cockpit`) | A cockpit for an all-day hub session, showing only what the hub owns. **NEEDS YOU**: the hub asking you something, finished agents it never reported, waiting tasks, and your own open tasks that are overdue, due within 2 days or open 7+ days (the rest fold into "+N more of yours"). **IN PROGRESS**: running agents and active tasks by owner. **DONE TODAY**: finished agents with the first line of their result, tasks done today. Enter opens a task's overview (what, done when, dated history) or an agent's result. Item keys type a message into the hub's pane, pressed twice: `g` hand it to the hub, `d` done, `w` status, `k` snooze, `o` recap (what was done, decisions it needs from you, next steps), `t` report an agent (wording from `itemCommands`); A task the ledger says was closed ("closed <id> + <id>") moves to DONE TODAY before the task list is regenerated. `g`, `w`, `d`, `k` and `o` also work on a ledger line (`lg`, `lw`, `ld`, `lk`, `lo` in `itemCommands`). `g` types without pressing Enter and jumps you to the hub's prompt so you can add to it (keys listed in `draftKeys`, default `["g"]`). `s` hands the task or ledger line to another session instead: pick one of the live Claude sessions, the text is typed into its prompt (not sent) and you land there; `m` opens the hub menu of your config `commands`. The footer shows the selected item's keys; `?` lists them all. Other sessions live on `rexdeck agents`. |
| `ctrl+b f` | `rexdeck files [--recent] [--follow] [PATH]` | A project's files: the tree on the left, the open file on the right, as laid-out markdown, coloured code or a picture. You can find text, see what changed, copy, edit in place and open a page in the browser. Every key and setting is in [docs/files.md](docs/files.md). |

![The context view of one session](docs/context.png)

![The hub cockpit: needs you, in progress, done today](docs/hub.png)

### Reading and editing files

`ctrl+b f` opens the project of the pane you are in. The guide is [docs/files.md](docs/files.md).

![The files view beside a Claude Code session: a report the session wrote opens by itself with its chart, is edited in place, opens as a page in a pane, and a landing page changes colour as its source is edited and saved](docs/demo-files.gif)

![A report a session just wrote, open in the files view with its chart drawn in the page](docs/files-reading.png)

![Editing a page's source in the files view, with the page itself in a pane beside it](docs/files-edit.png)

![The same page a moment after its accent colour was changed and saved](docs/files-webpane.png)

- **Read**: markdown is laid out, code has colours, HTML shows as text, and the open file is drawn again when it changes. `t` lists the newest files.
- **Move**: the arrows show each file you stop on, `J` and `K` go to the next and previous one, `h` and `l` list a page's headings and links, and `P` lists the places you used lately.
- **Find**: `ctrl+f` finds text in the page, `S` in all the files of the tree.
- **Review**: in a git project the tree marks what changed. `M` lists the changed files alone, and `D` shows a file's diff.
- **Follow**: with `F` on, a file that a session writes opens by itself, but not while you are using the page.
- **Copy**: drag to select, and it is copied when you let go. `c` copies the file, `C` a code block. Copies also reach the device you are attached from, if its terminal allows it.
- **Edit**: `e` edits the file in the pane, `ctrl+s` saves. It asks before unsaved text is lost, or a file that changed on disk is overwritten.
- **See**: pictures and GIFs show in the pane, and a markdown page shows its pictures where they stand. `o` opens a page or picture in the browser, where a page follows its file; on a Mac it can open over a Rex pane instead ([web pane](webpane/README.md)).
- **Add your own**: a key that runs a command on the open file, or types its path into a Claude session.

### Where views open

Each view opens next to the pane you pressed the key in. Inside any view, press `v` to move it: right → below → left → above → new tab → right. The place you leave it in is remembered per view (`~/.local/state/rexdeck/places.json`), so it opens there next time. Every view shows its keys in the footer. `?` lists them all on the builders board, in the cockpit and in the files view. `q` closes a view (`Q` in the cockpit).

## A builder run, start to finish

1. **The chief writes packets**: one file per builder in `packets/<run>/`, each with a branch, a worktree and a `launch:` line that starts Claude in the worktree with the task (see [Packets](#packets)).
2. **Launch**: paste each launch line into a new tab, or select the card on `ctrl+b b` and press `l` twice. Lost the line the chief printed? Select the card and press `y`: it finds the line in the chief's transcript, shows it and copies it. If a launch stalls after the worktree is made, the card turns red and `l` restarts the builder inside its worktree.
3. **Watch**: cards go NOT LAUNCHED → WORKING → GOAL DONE (returned: answer its questions if any, review and merge) or NEEDS YOU (a permission prompt, failing checks, or a return that says what is left). A return's questions, decisions and deviations do not stop a finished goal. A card is named after its builder's Claude session, in the session's `/color`, while one runs; otherwise after the packet's title. The YOUR MOVE line says what to do; ⏎ jumps to the builder, `c` to the chief.
4. **Review**: the builder writes a return file (and can message the chief directly). `e` reads it; `x` marks it handled.
5. **Merge**: the chief merges. The card turns MERGED.
6. **Close**: `rexdeck close-run <run>` (or `--chief "<name>"`, or `--chief-of self` from inside the chief's own session) removes each worktree and branch that is merged (an ancestor of main, or its PR was merged, which covers squash merges), clean and has no session running, marks its packet closed, and keeps and explains everything else. A packet that was never launched stays open. `--dry-run` shows what it would do. The finished run then leaves the board.

## Config

Settings live in `~/.config/rexdeck/config.json`, or in the file `$REXDECK_CONFIG` names. Every key is optional. `examples/config.json` is a full example. rexdeck keeps its own small state (handled returns, read results) in `~/.local/state/rexdeck` (or under `$XDG_STATE_HOME`).

`examples/config.notes-vault.json` is a whole setup kept in a notes vault: a hub over a markdown ledger, a task snapshot the hub writes from its task app (the pipe format), notes packets and returns in one handoffs folder, and a key for one chief's board.

### `builders`

| Key | Default | Meaning |
|---|---|---|
| `returns` | `[]` | Folders of builder return files (`*return*.md`, see below). |
| `repos` | `[]` | Repos to scan for worktrees. Empty means every repo under `scanRoot` that has more than one worktree. |
| `scanRoot` | `~/Projects` | Where to look for repos when `repos` is empty. |
| `packets` | none | Folders of packet files (see below). With packets, the board shows one card per packet; `a` toggles the clean-up view (every worktree on the machine). |
| `days` | `14` | How far back returns count. |
| `silentHours` | `3` | Quiet time before a worktree with no session and no return is marked silent. |
| `every` | `30` | Rescan interval in seconds. |

Command-line flags override these: `--repo PATH`, `--returns DIR`, `--packets DIR`, `--hours N`, `--days N`, `--every SECONDS`.

**Return headings and the schema.** Builders title a return's sections in their own words, so sections are picked by regex (case-insensitive) on their `## ` heading. `questionPattern` (default `question|needs? you|to decide|blocked on`) decides which sections hold questions: their bullets show on the card and in YOUR MOVE. A `## What is left` (or "Not done", "Unfinished") section is what puts a returned card in NEEDS YOU. `headings` sets the others: `decisions` (default `decision|unilateral|\bcalls?\b`), `deviations` (default `deviation`) and `shipped` (default `shipped`; read from returns but not shown on the board yet); `headings.questions` is the same as `questionPattern`. Every config key is described in `config.schema.json` at the repo root: point your editor at it with `"$schema"`, and `rexdeck doctor` checks your config against it, printing each unknown key, wrong type or unknown `kind` with its JSON path (it exits 1 only when the file is not valid JSON).

**One chief's board.** `rexdeck builders --chief-of TARGET` shows only one chief's packets, with that chief's name and status on the CHIEF row. `TARGET` is a Rex block, a pid, a Claude session id or `self`. A packet is the chief's when the session's own tool calls named the packet or one of its returns (read from its transcript, so it survives renaming the session), or when the packet's `chief:`/`from:` line contains the session's name without a trailing relay number (`"Shop Chief 2"` matches `Shop Chief`), which covers a fresh session that has not touched anything yet. With no match it shows every packet and says so. Bind it to a key with `"args": ["--chief-of", "{block}"]` (see Install above).

### Packets

A packet is a markdown file a chief writes for one builder: one task, one branch. It sits in a folder inside the repo, one subfolder per run (for example `packets/r1/02-search-index.md`). Its frontmatter joins it to the builder's worktree, session and return:

```md
---
packet: r1-02                       # id; a return file's `packet:` field matches it (default: file name)
run: r1                             # the run it belongs to (default: its folder name)
branch: r1/02-search-index          # the builder's branch; required, files without it are skipped
worktree: ../shop-wt/r1-02-search-index   # where the worktree goes, relative to the repo
chief: atlas                        # the chief's Claude session name; its status shows on the card
status: merged                      # optional; `merged` marks it done by hand
launch: git worktree add ../shop-wt/r1-02-search-index -b r1/02-search-index && cd ... && claude ...
---
# Search: nightly product index rebuild
```

`launch` is the shell line `l` runs in a new Rex tab. The `# heading` becomes the card's title.

**Notes packets.** Packets can also live in one flat notes folder outside the repos, beside the builders' returns (for example a notes vault's `handoffs/` folder that serves every repo). A configured packets folder that also holds return files is read this way. Such a packet names its repo in `repo:`, `repos:` or `target_project:` (a path, `owner/name`, or a folder name under `scanRoot`), and its values may carry notes, as a person writes them:

```md
---
from: Shop Chief ("Shop Chief")
repo: ~/code/shop (worktree ../shop-wt/r2-docs, the launch line makes it)
branches: r2/docs (shop), r2/docs (shop-web)
---
```

A one-word parenthesis names the repo a branch belongs to; any other parenthesis is a note. What the packet leaves out comes from its return (`branch`, `origin_cwd` for the worktree, `origin_project` for the repo). Only notes packets from the last `days` count, each one is its own run, `main` is never a builder branch, and closing one is recorded in the state folder (`closed-packets.txt`): notes are never edited.

A **return file** is what a builder writes when it finishes: markdown with frontmatter (`title`, `returned_at`, `branch`, `packet`, `repo`) and sections named `## What is left`, `## Open questions`, `## Unilateral decisions` and `## Deviations`. Bullets under What is left make a card say "needs you"; the rest show on a GOAL DONE card. A `none` bullet counts as empty.

### `hubs`

A hub is a long-running chief session. Each key under `hubs` is one hub; `defaultHub` names the one `ctrl+b m` opens.

| Key | Meaning |
|---|---|
| `label` | Display name. |
| `sessionMatch` | Regex tested against Claude session names to find the hub (default: the hub's key). |
| `state` | `{ "kind": "kv", "path": ... }`: a `key: value` file (`day`, `tick_job` as a cron line, `last_rollup`, `quiet`, `relay_file`, `pending_for_rollup` as items separated by `;;`). Or `{ "kind": "markdown-ledger", "path": ... }`: `## Heading` sections of bullets, picked by `sections`. |
| `sections` | For a markdown ledger: which headings count as `waiting`, `running`, `elsewhere` and `done` (loose, case-insensitive). |
| `tasks` | `{ "kind": "pipe", "path": ... }`: lines like `- id \| status \| owner \| area \| due DATE \| added DATE \| text`. `waitingStatuses`, `activeStatuses`, `yourOwner` and `yourStatuses` say which tasks show as waiting, running or yours. |
| `relays` | `{ "dir": ..., "glob": "relay-*.md" }`: the newest relay file is shown in the status strip. |
| `returns` | Folders of builder returns, as for `builders`. |
| `relayAt` | `[warn, urgent]` context percentages for the hub's gauge. |
| `commands` | Keys typed into the hub's pane when it is idle, for example `{ "s": { "label": "status", "send": "/hub status" } }`. |
| `itemCommands` | Text the cockpit types into the hub for the selected item (press the key twice): `d` done, `w` status, `k` snooze, `o` recap (what was done, decisions it needs from you, next steps), `t` report an agent result. `{id}` and `{text}` are filled in. `lg` and `lw` are `g` and `w` on a ledger line (no task id; `{text}` is the line). Defaults: `w` is `"what's the status of {id}?"`, `k` is `"snooze {id} until tomorrow"`, `t` is `"report the result of agent {text} ({id})"`; `d` asks the hub to look for evidence that the task is unfinished, and to close it if there is none. |

### `files`

Nothing here is needed. The settings most people change:

```json
"files": {
  "roots": ["~/notes"], "ignore": ["dist", "build"], "editor": "nvim {file}",
  "commands": {
    "f": { "label": "to a session", "send": "Read {file} and " },
    "m": { "label": "read later", "run": "echo {file} >> ~/notes/read-later.txt" }
  }
}
```

- `roots` are the folders it opens without a `PATH`, in place of the pane's project. `ignore` are names to leave out.
- `changes.since` is a branch or commit to compare the changed files with, in place of the last commit.
- `editor` is what `e` opens in a pane below. Without it, `e` edits in the view.
- `commands` are your own keys: `run` is a shell command, `send` is text typed, not sent, into a Claude session you pick.

The rest, for narrow panes, large files, the browser, the preview and the web pane, is in [docs/files.md](docs/files.md#every-setting), with every default.

## Try it on demo data

`examples/demo.sh` builds a made-up world in `examples/demo/` (gitignored). It has a fake `$HOME` with five Claude sessions, a hub called `atlas` with three background agents, a small git repo with three packets, and a config for all of it. The screenshots above come from it. Your own sessions and files are not read.

For the files view, the repo has a weekly report with a chart, a moving GIF and an HTML dashboard, docs that link to each other, some TypeScript and Python, uncommitted changes of four kinds, and an output folder that git ignores.

```sh
sh examples/demo.sh                 # builds the world and prints the commands to view it
# run the printed files / builders / hub / context commands in a Rex pane
sh examples/demo.sh --stop          # stops the background processes that stand in for live sessions

sh examples/demo.sh --stage         # builds it and lays it out in a Rex session of its own, "rexdeck demo" (--show goes to it)
sh examples/demo.sh --play          # writes a few files there, some seconds apart: press F in the files view first
sh examples/demo.sh --play --reset  # takes them away again
sh examples/demo.sh --stage --stop  # closes the session too
```

The plain stage has stand-ins for Claude Code and costs nothing. `--live` adds a tab, `work`, with a real Claude Code session in the made-up project, the builders board and the files view beside it:

```sh
sh examples/demo.sh --stage --login   # once: Claude Code's own sign-in, for the demo alone, in a pane
sh examples/demo.sh --stage --live    # then type a request to the session, "write a short report with a chart" for one
sh examples/demo.sh --logout          # signs the demo out again (close the stage first)
```

Each request you type there is a few small requests to the smallest model on your own Claude account. The session has a config folder of its own, with none of your settings or plugins. Its settings let it edit only the made-up project and run commands only in Claude Code's sandbox, without network.

[docs/recording.md](docs/recording.md) says how to take pictures of it.

The fake sessions are `sleep` processes, so they look alive to rexdeck until you run `--stop`. `rexdeck agents` reads real Rex panes, so it has no demo.

`npm test` runs the smoke test; `npm run typecheck` checks the types with `tsc` (CI runs both).

## License

MIT
