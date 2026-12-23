# rexdeck

Terminal cockpits for [Claude Code](https://claude.com/claude-code) agents running in [Rex](https://www.superlogical.com/rex), built with [vercel-labs/tui](https://github.com/vercel-labs/tui).

When you run several Claude Code sessions at once (a chief that hands work out, builders in their own git worktrees, background agents), the hard part is knowing which one needs you. rexdeck reads what Claude Code and git already write to disk and shows it as live boards in a Rex pane. It shows who is waiting on you, who is working, what came back, what never got reported, and how full each session's context is. The boards are read-only: they never push, merge or change your files. The files view is the one place you can change a file: press `e` to edit it in the pane and save, or run a command you set for it.

![rexdeck in Rex: a Claude Code session working on the agents board, a builder return read in place, a builder card turning GOAL DONE live, the hub cockpit and the context view](docs/demo.gif)

![The builders board: one card per packet, triaged into needs you, working and not launched](docs/builders.png)

## Requirements

- [Rex](https://www.superlogical.com/rex), the terminal rexdeck runs in and jumps between panes of
- Node 24 or newer (rexdeck runs its TypeScript directly, with no build step)
- [Claude Code](https://claude.com/claude-code)
- Optional: the GitHub CLI `gh`, signed in, for PR state on the builders board
- macOS is what it is built and tested on. Linux should work wherever Rex runs; Windows is untested.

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

New to this setup? `rexdeck init` writes a starter config to `~/.config/rexdeck/config.json` (only if there is none), makes a returns folder (`~/.local/share/rexdeck/returns`, or `--returns DIR`), copies three templates to `~/.config/rexdeck/templates/` and prints the next steps. `--dry-run` shows what it would write.

The templates (also in [`templates/`](templates/)) are the formats the builders board reads:

- [`packet.md`](templates/packet.md): one task for one builder, saved in a repo as `packets/<run>/<nn>-<name>.md`. Add that repo's `packets` folder to `builders.packets` in the config.
- [`return.md`](templates/return.md): what a builder writes into the returns folder when it finishes.
- [`CLAUDE-snippet.md`](templates/CLAUDE-snippet.md): paste it into a repo's `CLAUDE.md` so builder sessions write that return file.

## The five views

| Key | Command | What it shows |
|---|---|---|
| `ctrl+b a` | `rexdeck agents [--session NAME]` | One card per Claude Code pane across every Rex session: needs you, working, done or idle, with task name, project and a live context gauge. Enter jumps to the pane. Opens as a split on the right. |
| `ctrl+b b` | `rexdeck builders` | A chief's triage board for parallel builders in git worktrees. **Needs you**: the builder can't go on without you: it waits on a prompt, its checks fail, or its return says the goal was not met (a `## What is left` section). **Goal done**: the builder finished; open questions in its return show as a count and in YOUR MOVE ("answer 1 question, then merge"), and its decisions and deviations are notes to skim. **Ready**: only your merge is left; "no review on record" is a note, since GitHub can't show a chief's own review (a `*review*.md` with a `## Verdict` heading in the returns folder records one). **Working**: a live session is in the worktree. **Silent**: no session and no return for hours. **Clean up**: the worktree can go. With packets, it adds **Not launched** and **Merged**, and `l` launches a packet in a new tab. `y` shows the command that starts a packet's builder, launched or not, and copies it: the line its chief printed in chat (found again in the chief's transcript, so it survives the chat scrolling on), else the packet's `launch:` line. When the worktree already exists it also gives the part to run inside it. In that view ⏎ copies the selected command (↑↓ picks), and the board lets go of the mouse so a plain drag selects the text; long commands are drawn over several lines that paste back as one command. The detail panel says whose move it is, what the packet is about, the builder session and what its return holds. `p` shows a packet overview (`r` for the raw file), `a` the clean-up view of every worktree on the machine, and `?` every key. The footer shows only the keys that fit the selected card. Opens in a new tab. |
| `ctrl+b c` | `rexdeck context [pid\|session-id]` | The context and token use of the Claude session in the pane you are in: a verdict on how many more messages fit, what is eating the context (tool results by tool, biggest results, events) and tips you can send to the session. |
| `ctrl+b m` | `rexdeck hub [name]` (or `cockpit`) | A cockpit for an all-day hub session, showing only what the hub owns. **NEEDS YOU**: the hub asking you something, finished agents it never reported, waiting tasks, and your own open tasks that are overdue, due within 2 days or open 7+ days (the rest fold into "+N more of yours"). **IN PROGRESS**: running agents and active tasks by owner. **DONE TODAY**: finished agents with the first line of their result, tasks done today. Enter opens a task's overview (what, done when, dated history) or an agent's result. Item keys type a message into the hub's pane, pressed twice: `g` hand it to the hub, `d` done, `w` status, `k` snooze, `o` recap (what was done, decisions it needs from you, next steps), `t` report an agent (wording from `itemCommands`); A task the ledger says was closed ("closed <id> + <id>") moves to DONE TODAY before the task list is regenerated. `g`, `w`, `d`, `k` and `o` also work on a ledger line (`lg`, `lw`, `ld`, `lk`, `lo` in `itemCommands`). `g` types without pressing Enter and jumps you to the hub's prompt so you can add to it (keys listed in `draftKeys`, default `["g"]`). `s` hands the task or ledger line to another session instead: pick one of the live Claude sessions, the text is typed into its prompt (not sent) and you land there; `m` opens the hub menu of your config `commands`. The footer shows the selected item's keys; `?` lists them all. Other sessions live on `rexdeck agents`. |
| `ctrl+b f` | `rexdeck files [--recent] [PATH]` | A project's files on the left and the selected file on the right, for reading what agents write without leaving the terminal. Move through the list with the arrows and the file you stop on shows beside it; Enter or `→` goes into it, and `J` and `K` (or `shift+↓` and `shift+↑`) go to the next and previous file from there, skipping closed folders. Markdown is rendered (headings, lists, tables, code, frontmatter as a short dim block; HTML comments are left out), also at a phone's width: a table that doesn't fit becomes a list of `header: value` lines, and a long code line goes on after a `↪`. HTML pages are shown as text (one that is mostly layout says so on top), code gets syntax colours and line numbers, other text is shown as it is; `r` switches to the raw text or the page's source. Text up to 20 MB opens (`files.maxSize`); over 2 MB it is shown raw, without colours or markdown, and a line on top says so. A picture (PNG, JPEG, GIF, WebP, BMP, AVIF, HEIC, TIFF, ICO) is drawn in the pane, scaled to fit and never larger than it is, over a line with its name, kind, pixels and size: as the picture itself where the terminal answers that it has the kitty graphics protocol (Rex, kitty, Ghostty), in half blocks elsewhere. `+` and `-` zoom, `0` fits it again, `1` is its real size, the arrows move one that is larger than the pane, and `r` shows its details. A GIF plays: Space pauses it, `,` and `.` go a frame back or on; a very large one shows its first frame, and an animated PNG or WebP always does. PNG, GIF and BMP are read by rexdeck itself, the others by `sips` (part of macOS), `magick` or `ffmpeg`; without one of those only the line shows. An SVG shows its source. `o` opens a picture in the browser, `c` copies its path, and `i` in a markdown page lists the page's images to open one. `o` opens a markdown or HTML file as a page in the browser: markdown laid out as HTML, HTML as it is, loaded again when the file changes, for as long as the view is open; `O` copies that page's address. What you copy from a markdown page takes its structure along (headings, lists, tables, code, links) and none of its colours, so it looks like the document you paste it into, also when the page is dark; `Copy page` at the top right copies all of it, `Copy as markdown` its source. The page is light or dark as your system is; the button beside those two switches it, and so does `?theme=light` or `?theme=dark` at the end of the address. An HTML page of your own is left alone: only with `?clean=1` at the end of its address are copies from it cleaned the same way, and not if it handles copying itself. The preview is served from this machine only, under an address with a random token, and stays off the network unless you set `files.preview.bind`. Any other file opens in its own app with `o`. `e` edits the file in the reader's place, at the line it was showing: type, click and drag as in any editor, `ctrl+s` saves and Esc goes back to the reader, at the line the cursor was on. `ctrl+z` and `ctrl+y` undo and redo, `ctrl+c` and `ctrl+x` copy and cut what is selected. `shift+tab` or a click goes to the tree while the file stays open there (`w` goes back). With something not saved, Esc asks first, and so does all that would close the editor: `q`, `b`, `v`, another file, a link. A file that changed on disk since you opened it is not overwritten without asking. A file over 2 MB has no colours there either; files over 10 MB, binary files and files that aren't UTF-8 can't be edited here. If you set `files.editor`, `e` opens that editor in a new pane below, which closes when the editor exits, and `E` edits in the view; `$VISUAL` and `$EDITOR` alone don't change what `e` does. `t` switches the left side between the tree and the newest markdown, HTML and image files in the same folders, with their ages; `--recent` starts there. `l` lists a page's links: Enter opens a file in the view (at its heading, or at the line for `cli.ts:42`) and a web address in the browser; a link to a file that isn't there is dimmed. `h` lists its headings, `]` and `[` go to the next and previous one (its row is in colour for two seconds, and the footer says which one it is), and Backspace goes back to the file before, where you left it. Your own keys (`files.commands`) run a command on the open file or type its path into a Claude session. The open file is redrawn when it changes on disk, at the same scroll position. `PATH` is a folder or a file; without it the view opens the folders in `files.roots`, or the project (the nearest folder up with a `.git`) of the pane you pressed the key in, with every folder closed but the ones down to that pane's. `-` starts the tree one folder higher (so does `←` on its top row), up to the folder your home folder is in, `.` starts it at the folder under the cursor and `~` at your home folder; what was open stays open, and the header says where the tree starts. `` ` `` goes back to where it started before, as you left it (the folders that were open, the cursor and the file), and pressed again it comes back; the footer names the folder it goes to. `P` lists the last 20 places the tree started at, also before this view was opened, and Enter goes to one with the file that was open there. When that changes while the preview is running, the preview restarts for the new folders: pages already open in the browser stop following their files, and `o` opens them again. `z` closes every folder and `Z` opens the ones down to the open file again. Tab or `w` switches between the tree and the reader, `/` filters the opened folders by file name and `y` copies the file's path. Drag over the page to select text; it is copied when you let go, without the margin and with lines that were cut to fit put back together. A double click takes a word, a triple click a line, and dragging past the edge scrolls. `a` selects the whole page and copies it as it is shown (a key of your own on `a` comes first), Esc clears the selection, `c` copies the file as it is on disk and `C` one of the page's code blocks. Every copy goes to this machine's clipboard and, through the terminal (OSC 52), to the one of the device you are attached from. `s` is select mode, for a phone's long press or when you prefer the terminal's own selection: only the page shows and the terminal has the mouse; `s` or Esc leaves. Under 90 columns (`files.narrow`) it shows one side at a time: the header says `1/2` for the list and `2/2` for the page, the footer starts with what `w` brings, and a file opens with Enter, not by moving onto it. Keys that are awkward on a phone have a letter too: `n` and `p` for the headings, `b` for back, `u` and `d` for a page up and down (in the tree: up to the folder, and into it or the file), `x` to clear the filter. |

![The context view of one session](docs/context.png)

![The hub cockpit: needs you, in progress, done today](docs/hub.png)

### Where views open

Each view opens next to the pane you pressed the key in. Inside any view, press `v` to move it: right → below → left → above → new tab → right. The place you leave it in is remembered per view (`~/.local/state/rexdeck/places.json`), so it opens there next time. Every view shows its keys in the footer, and `?` lists them all. `q` closes a view (`Q` in the cockpit).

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
| `itemCommands` | Text the cockpit types into the hub for the selected item (press the key twice): `d` done, `w` status, `k` snooze, `o` recap (what was done, decisions it needs from you, next steps), `t` report an agent result. `{id}` and `{text}` are filled in. `lg` and `lw` are `g` and `w` on a ledger line (no task id; `{text}` is the line). Defaults: `"{id} is done, close it"`, `"what's the status of {id}?"`, `"snooze {id} until tomorrow"`, `"report the result of agent {text} ({id})"`. |

### `files`

| Key | Default | Meaning |
|---|---|---|
| `roots` | `[]` | Folders `rexdeck files` shows when it gets no `PATH`. Empty means the project of the pane the key was pressed in: the nearest folder up that holds `.git`, or the pane's folder when there is none. |
| `ignore` | `[]` | File and folder names to leave out of the tree and of the newest files (`t`, `--recent`). Dotfiles and `node_modules` are always left out. |
| `narrow` | `90` | Under this many columns the list and the page show one at a time and `w` swaps them. `0` always shows both. |
| `maxSize` | `20` | Text files over this many MB aren't shown (at most 500). Over 2 MB a file is shown raw, whatever this says. Pictures have their own limit, 64 MB. |
| `editor` | none | An editor of your own for `e`: the command it runs in a new pane, for example `"nvim {file}"`. `{file}` is the open file's path; without it the path goes at the end. It isn't run through a shell: quotes keep words together and a leading `~/` works, but variables and pipes don't. Without it, `e` edits the file in the view, as `E` always does. `$VISUAL` and `$EDITOR` are not looked at: name your editor here to use it. |
| `browser` | `rex open` | Command `o` opens a markdown or HTML file's page with, for example one that opens a browser pane beside the terminal. `{url}` is the page's address; without it the address goes at the end. It is split into words the way `editor` is, with no shell. |
| `preview` | `{ "bind": "127.0.0.1" }` | The server behind `o` and `O`; it starts with the first of them and stops when the view closes. `bind` is the address it listens on: set a private network address (a VPN's, say) to open pages on your phone, and anyone on that network who has a page's address can read the files in the view's folders. `host` is the name used in the links, by default `bind`; requests under any other name are refused, so set it when `bind` is `0.0.0.0`. |
| `commands` | `{}` | Your own keys: one character → `{ "label": ..., "run": ... }` or `{ "label": ..., "send": ... }`. They show in the footer and in `?`. |

```json
"files": {
  "roots": ["~/notes"], "ignore": ["dist", "build"], "editor": "nvim {file}",
  "commands": {
    "a": { "label": "to a session", "send": "Read {file} and " },
    "m": { "label": "read later", "run": "echo {file} >> ~/notes/read-later.txt" }
  }
}
```

- `run` is a shell command, started in the open file's folder. `{file}` is the file's path, already quoted, so a space or a `$` in a name is safe. The footer shows the label while it runs, then "done" or the first line of its error output. It has no terminal, so it can't ask you anything.
- `send` is text for a Claude session: pick one from the list, and the text is typed into its prompt with `{file}` filled in, not sent. You land there to add to it and press Enter. A session that is waiting for your answer gets nothing typed.
- A key the view uses itself can't be taken: `` b c d e g h i j k l n o p q r s t u v w x y z C E G J K O P Z 0 1 [ ] / ? + - ~ ` , . `` and space. Such an entry is ignored, and `rexdeck doctor` names it.

## Try it on demo data

`examples/demo.sh` builds a made-up world in `examples/demo/` (gitignored). It has a fake `$HOME` with five Claude sessions, a hub called `atlas` with three background agents, a small git repo with three packets, and a config for all of it. The screenshots above come from it. Your own sessions and files are not read.

```sh
sh examples/demo.sh          # builds the world and prints the commands to view it
# run the printed builders / hub / context commands in a Rex pane
sh examples/demo.sh --stop   # stops the background processes that stand in for live sessions
```

The fake sessions are `sleep` processes, so they look alive to rexdeck until you run `--stop`. `rexdeck agents` reads real Rex panes, so it has no demo.

`npm test` runs the smoke test; `npm run typecheck` checks the types with `tsc` (CI runs both).

## License

MIT
