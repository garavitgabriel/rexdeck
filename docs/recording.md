# Pictures and recordings of rexdeck

The shot list for the README's pictures, for the person who presses the keys. Everything in the frame is made up: `examples/demo.sh --stage` builds a small world and opens it in a Rex session of its own. What Rex and macOS draw around it is real, so [check each frame](#check-every-frame) before you publish it.

## Set the stage

```sh
sh examples/demo.sh --stage          # builds the world, opens the session "rexdeck demo" in the background
sh examples/demo.sh --stage --show   # the same, and goes to it in every Rex app that is connected
sh examples/demo.sh --stage --live   # the same with one more tab, work: a real Claude Code session, on your account
sh examples/demo.sh --stage --stop   # closes it
```

Run them from another session, never from the stage. `--stage` again gives you a fresh one: do that when something on it was closed or changed by accident.

| Tab | What is in it |
|---|---|
| `work` | Only with `--live`. On the left a real Claude Code session, `atlas`, in the made-up project `shop`. On the right the builders board, and under it the files view, following. |
| `files` | On the left a shell in a made-up project, `shop`. On the right the files view, with `reports/weekly-signups.md` open. |
| `boards` | The builders board, the hub `atlas` and a context view, one over the other. |

### The real session

It needs a sign-in of its own, once. Yours isn't used or read:

```sh
sh examples/demo.sh --stage --login
```

Go to `rexdeck demo` and follow what its pane says: your browser opens and you say yes. Then `--stage --live`. The sign-in is Claude Code's, kept in `examples/demo/claude`, which git ignores, until `--logout`; a fresh stage keeps it. Don't show that pane in a picture.

What it costs: every request you type is a few small requests to Claude Haiku on your account. Nothing runs before you type.

What keeps you out of its screen: a config folder of its own (none of your settings, plugins, skills or status line), `IS_DEMO`, which hides the e-mail address and the organisation, no connectors from your account, and a home that really is in `/tmp/rexdeck-demo`, so that no path has your name in it. One thing stays, and you **cover it before publishing** if you mind it: the line under `Claude Code` at the top, which has the model and may have your plan. `/clear` doesn't take it away.

Don't type `/status`, `/config`, `/usage` or `/login` there while you record: they are about your account.

### Before the first shot

1. **For the web page shot only,** run `sh webpane/build.sh` first. `--stage` then sets `o` to open pages in the [web pane](../webpane/README.md). Without it, `o` opens your own browser, with your tabs and bookmarks in the frame.
2. **Dark.** Choose Dark in System Settings › Appearance. The views and the charts are dark in either, and so are the README's other pictures.
3. **The window.** Take Rex out of full screen and give it 1600 × 1000 points:

   ```sh
   osascript -e 'tell application "System Events" to tell process "Rex" to set {position, size} of front window to {{60, 40}, {1600, 1000}}'
   ```

   macOS asks once for the Accessibility permission for the app you run it in. Use the same size for every shot.
4. **Hide Rex's sidebar.** It has the names of your other sessions in it. In the command palette: `Toggle Sidebar`.
5. **Text size.** Make it larger (`Increase Font Size` in the palette) for as long as the files view shows the tree and the page side by side. Under 90 columns it shows one of them: then go back a step.
6. **Quiet.** Turn on a Focus, so that no notification comes in. The hub's board sends one of its own when the stage opens; let it go first.

For a still, press `cmd+shift+4`, then `space`, hold `option` and click the window: that is the window alone, without its shadow, the desktop or the menu bar. The file has twice the points in pixels on a Retina screen; keep it so.

## The shots

The README should lead with A, B and C, in that order: a session at work, what it wrote, what it changed. They need `--stage --live`. The numbered ones need only the plain stage. Each of those starts from a fresh `--stage`, or from where the shot before it ended when that is said. Keys go to the files view: click its name line first, not its text. In a shot, `⏎` is Enter.

### A to C. A real session at work · tab `work`

You type, the session works, the views beside it show what happens. Click into the session, type one of these requests, `⏎`. Its words differ from take to take, so the shots say what to wait for, not what it will say.

| | Type this | What the views then show |
|---|---|---|
| 1 | `Write a short report on lost carts, with a chart: carts saved at the first try, and with one more try.` | The board's `CHIEF` line has `atlas · working`. In the files view a chart opens, then the report, with the chart in it. The tree has both under `reports`. |
| 2 | `Add one retry to saving the cart, with a test, and say what changed.` | `src/cart.ts` opens as it is changed, then its test, `src/cart.test.ts`. `M` and `D` show the difference. |
| 3 | `Explain in docs/guides/coupons.md how coupons work, and link it from the docs index.` | The new page opens, then `docs/index.md` with one more link. `l` steps through its links. |
| 4 | `Which channel grew most this week? Add a section about it to the weekly report.` | `reports/weekly-signups.md` is open already: the new section comes into the page, which stays where it is. |

- **A · `docs/live-work.png`**: request 1, while the session works: its steps on the left, `atlas · working` on the board, the chart in the files view.
- **B · `docs/live-report.png`**: the same take, when it is done: the report with its chart on the right, the session's last two sentences on the left.
- **C · `docs/live-changes.png`**: request 2. When it is done, click the files view's name line, then `M`, the arrows to `src/cart.ts`, `D`: the diff beside the session that made it. `check the keys against ? before shooting`
- **A recording · `docs/live.gif`**: request 1 from the first letter to the last sentence. Cut the waiting, to under a minute.

While you use the files view it doesn't follow. For the next request leave the pane alone, and look for `following` in its header.

The board lists builders in worktrees. This session works in the main folder, so it has no card there, only the `CHIEF` line; the cards are the stand-ins'.

**Another take:** `/clear` in the session, then, from another Rex session, `sh examples/demo.sh --play --reset`. It puts the project back to how it was built.

**If a step is refused:** the session may edit only the shop, and runs its commands in a sandbox without network. It doesn't ask, it says no. Type the request again in other words, or start a fresh stage.

### 1. Reading a report · `docs/files-reading.png`

What it shows: a report as a laid-out page, with its chart in it, beside the project's tree.

- Tab: `files`
- Keys: none. It opens like this.
- At the end: the tree with `reports` open and a dot at `weekly-signups.md`; on the right the title, the bar chart and the start of the table.

### 2. Following a session's work · `docs/demo-files.gif`

What it shows: files opening by themselves while something writes them. This one is a recording, about 30 seconds.

- Tab: `files`
- Keys, in order:
  1. `F` in the files view. The header says `following`.
  2. Click into the shell, type `clear` and `⏎`.
  3. Start recording, and wait two seconds.
  4. Type `play` and `⏎`, and touch nothing until it says `done`.
  5. Wait three seconds, then stop recording.
- On screen: `reports/retention.md` opens, its table grows, then the chart `retention.png` opens, then `out/digest.md`, from a folder git ignores.
- At the end: the digest on the right, `done: 2 reports, 1 chart` in the shell.
- Again: `play --reset` in the shell puts the project back. Turn following off with `F` before it, or the view follows that too.

### 3. What a session changed · `docs/files-changes.png`

`check the keys against ? before shooting`

What it shows: the changed files alone, and the difference in one of them.

- Tab: `files`
- Keys: `M` (the changed files), the arrows to `src/pricing.ts`, `D` (its diff).
- At the end: `4 changed` over the list on the left: one changed, one new, one deleted, one renamed. On the right the diff of `discountOf`, with old and new line numbers.

### 4. Editing in place · `docs/files-edit.png`

What it shows: the editor in the reader's place, with colours and a change that isn't saved yet.

- Tab: `files`
- Keys, in order:
  1. `Tab`, `↓`, `⏎`, `↓`, `↓`, `↓`: to `src/pricing.ts` in the tree.
  2. `⏎`, `e`: into the file, and into the editor.
  3. `↓` 19 times, then `End`: the end of line 20.
  4. Type ` // half at most`.
- At the end: `editing pricing.ts` in the header, the words you typed on line 20, `modified` in the footer.
- Afterwards: `Esc`, `d`. Nothing is saved.

### 5. A picture · `docs/files-picture.png`

What it shows: a moving chart, played in the pane.

- Tab: `files`
- Keys: `K`, `K` (to `onboarding.gif`), then `space` when the bars are about half grown. `,` and `.` go a frame back and on.
- At the end: the bars at different lengths, and under them `onboarding.gif · GIF · 480×270 · 93 KB · frame 12/24 · paused`, or a frame near it.

### 6. A page over a pane · `docs/files-webpane.png`

What it shows: the dashboard as a browser draws it, in a pane beside the view. Needs step 1 of [the stage](#set-the-stage), and the Screen Recording permission for Rex.

- Tab: `files`
- Keys: `K`, `K`, `K` (to `dashboard.html`), `o`.
- At the end: four tiles and a table with bars in the pane, its source as text beside it. The strip over the page has the address, which starts with `127.0.0.1` and goes on with `/tmp/rexdeck-demo`.
- If the page sits beside its pane, not on it: `webpane.insets` in `examples/demo/stage/config.json`, then `r` in the page's pane. The stage counts on a hidden sidebar; the defaults were measured in full screen, so `top` may need more here.
- The page is a window of its own: for this shot select the area with `cmd+shift+4`, a window alone won't have it.
- Afterwards: `q` in the page's pane.

### 7. Searching the project · `docs/files-search.png`

`check the keys against ? before shooting`

What it shows: one search over every file, with the match in its page.

- Tab: `files`
- Keys: `S`, type `declined card`, `⏎`, then the arrows to the match in `docs/guides/payments/retries.md`.
- At the end: the matches on the left, grouped by file, ten in seven files; on the right the page with the line marked.

### 8 to 10. The boards again · `docs/builders.png`, `docs/hub.png`, `docs/context.png`

Only when the pictures in the README are to be replaced.

- Tab: `boards`
- Keys: click the name line of the builders, hub or context pane, then `Zoom Pane` in the command palette. The same again brings the others back.
- At the end: that one view in the whole window, as in the README's picture of it.
- Don't press `l` or `y` on the builders board: `l` starts a real Claude session, and `y` shows a command with the real path of this folder.

## Check every frame

Look at the file at full size, not at the screen. For a recording, look at its first and last frame and at every place where something new came in.

- **The window's title.** It should be `work - rexdeck demo`, `files - rexdeck demo` or `boards - rexdeck demo`.
- **The session's screen**, on the live stage: the lines at its top, any path, any name it gives you, and the notices over its prompt.
- **Rex's sidebar, tabs and session switcher.** Your other sessions and hosts are named there. The sidebar is hidden, and the switcher and the command palette never opened while recording.
- **The names over the panes.** `atlas`, `shell`, `files`, `builders`, `hub`, `context`. A pane made with `v` or `o` gets a name from Rex: read it.
- **The menu bar and the Dock.** The clock, a calendar entry, your name, a network. They aren't in a picture of the window alone, but are in one of an area or of the screen.
- **Notifications** in the top right corner.
- **What you typed.** The shell has no user, host or history in it, but `ls -l`, `id` and `whoami` show who you are, and `type play` shows the real path of this folder.
- **Going up.** `-` in the tree goes to the folders over the project; stop at `~`.
- **Rex's own keys.** `ctrl+b f` and the others from `rexdeck keys` open a view on your real home, and so does any new pane or tab. `rexdeck agents` shows your real sessions.

To look for your name in all the text on the stage, from another session:

```sh
sh -c 'for b in $(rex block ls -s "rexdeck demo" --json | grep -o "block:[0-9a-f-]*" | sort -u); do rex capture -s "rexdeck demo" -b "$b"; done | grep -iF -e "$(id -un)" -e "$HOME" -e "$(hostname -s)" || echo clean'
```

It reads the panes' text only. A picture, a web page and what Rex draws are for your eyes.

## From a recording to a small GIF

`cmd+shift+5`, `Record Selected Portion`, around the window. Keep the `.mov` in `media/`, which git ignores. Then, with `ffmpeg`:

```sh
ffmpeg -i media/demo-files.mov -vf "fps=12,scale=1200:-1:flags=lanczos,palettegen=max_colors=128:stats_mode=diff" media/colors.png
ffmpeg -i media/demo-files.mov -i media/colors.png -lavfi "fps=12,scale=1200:-1:flags=lanczos[v];[v][1:v]paletteuse=dither=none:diff_mode=rectangle" docs/demo-files.gif
```

The first finds the 128 colours that matter, the second makes the GIF with them. In both, before `fps=12`:

- `trim=2:32,setpts=PTS-STARTPTS,` keeps seconds 2 to 32.
- `crop=3200:2000:0:0,` keeps a part: width, height, and where it starts, in the recording's pixels.
- `setpts=PTS/1.5,` makes it faster.

The README's first GIF is 1100 pixels wide at 10 frames a second and has 4 MB. If yours is over 5 MB, take `fps=10`, then `scale=1000:-1`. The first one needed `crop` to cut the sidebar off and `drawbox` to cover two names (`media/2026-12-11-demo-cut.ffmpeg.txt`, where it is there to read). On the stage neither should be needed. If one is, take the shot again.
