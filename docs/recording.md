# Pictures and recordings of rexdeck

The shot list for the README's pictures, for the person who presses the keys. Everything the views show is made up: `examples/demo.sh --stage` builds a small world and opens it in a Rex session of its own. What Rex and macOS draw around it is real, so [check each frame](#check-every-frame) before you publish it.

## Set the stage

```sh
sh examples/demo.sh --stage          # builds the world, opens the session "rexdeck demo" in the background
sh examples/demo.sh --stage --show   # the same, and goes to it in every Rex app that is connected
sh examples/demo.sh --stage --live   # the same with one more tab, work: your own Claude Code, on your account
sh examples/demo.sh --stage --stop   # closes it
```

Run them from another session, never from the stage. `--stage` again gives you a fresh one: do that when something on it was closed or changed by accident.

| Tab | What is in it |
|---|---|
| `work` | Only with `--live`. On the left your own Claude Code, in a session named `atlas`, in the made-up project `shop`. On the right, a little wider, the files view, following it, with `reports/weekly-signups.md` open. |
| `files` | On the left a shell in a made-up project, `shop`. On the right the files view, with `reports/weekly-signups.md` open. |
| `boards` | The builders board, the hub `atlas` and a context view, one over the other. |

### The live stage

`--stage --live` starts the `claude` on your `PATH` as you have it: your account, your settings, your plugins. It opens in `/tmp/rexdeck-demo/code/shop` with `--permission-mode acceptEdits`, so it edits files there without asking and asks for the rest as usual. Without `claude` on the `PATH` you get the plain stage and a message.

- **The first time,** Claude Code asks whether you trust the folder. Say yes before you record: the question shows the folder's real path.
- **What it costs** is what your requests cost on your account. Nothing runs before you type.
- **The model** is Claude Code's own choice. For another, `REXDECK_DEMO_MODEL=<model> sh examples/demo.sh --stage --live`.
- **What it does** with a plain request is in the project's `CLAUDE.md`: a report is a chart and a file, not an answer in the chat.
- **The tab must stay named `work`.** A web page finds its tab by the name, and in a tab without one it goes away while you record. If the name is lost: `rex window rename -s "rexdeck demo" WINDOW work`.

Before you record it, besides the steps below: **record a portion of the screen that starts under Claude Code's header.** The header shows the name of your plan, the model and the folder's path. Don't type `/status`, `/config` or `/usage` there: they are about your account.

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

The recording needs `--stage --live`. The numbered shots need only the plain stage. Each starts from a fresh `--stage`, or from where the shot before it ended when that is said. Keys go to the files view: click its name line first, not its text. In a shot, `⏎` is Enter.

### The recording. A real session at work · `docs/demo-files.mp4`, `docs/demo-files.gif`

What it shows: a plain request becomes a report that opens by itself, is edited in place, and is seen as a page in a pane. This is the take the README has. It needs [the web pane](../webpane/README.md) built before the stage is opened.

- Tab: `work`
- In order:
  1. Click into the session, type `Write a short report on lost carts, with a chart.` and `⏎`. Touch nothing: the chart and then the report open by themselves in the files view.
  2. When the session is done, click the files view's name line. `e`, change a sentence of the report, `ctrl+s`, `Esc`.
  3. `o`: the report as a page in a pane. `q` in that pane closes it.
  4. Open `site/index.html` in the tree, then `o`: the shop's landing page in a pane.
  5. Back in the files view, `e`, change the colour after `--accent:` near the top, `ctrl+s`: the page changes colour.
  6. Open a picture, `reports/signups-by-channel.png`, then the moving one, `reports/onboarding.gif`.
- The session's words and the report's name differ from take to take.
- While you use the files view it doesn't follow. For another request leave the pane alone, and look for `following` in its header.

**Another take:** `/clear` in the session, then, from another Rex session, `sh examples/demo.sh --play --reset`. It takes away what the session and you wrote, changes to `site/index.html` too, and leaves the project's four changes.

**The cut.** Two commands made the README's files from the recording:

```sh
ffmpeg -ss 12 -i IN.mov -an -vf "fps=30,drawbox=x=316:y=37:w=116:h=24:color=0x121417:t=fill:enable='lt(t,31.8)',mpdecimate=hi=64*40:lo=64*12:frac=0.02:max=14,setpts=N/30/TB" -r 30 -c:v libx264 -crf 21 -pix_fmt yuv420p -movflags +faststart OUT.mp4
ffmpeg -i OUT.mp4 -vf "fps=8,scale=880:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle" OUT.gif
```

`mpdecimate` drops the frames where nothing moves, which is most of the waiting. `drawbox` covers the name of the plan for as long as Claude Code's header is on the screen. Where the box is, how long it stays (`31.8`) and where the cut starts (`-ss 12`) belong to that one recording: measure yours, or leave `drawbox` out if you recorded below the header.

### 1. Reading a report · `docs/files-reading.png`

What it shows: a report as a laid-out page, with its chart in it, beside the project's tree.

- Tab: `files`
- Keys: none. It opens like this.
- At the end: the tree with `reports` open and a dot at `weekly-signups.md`; on the right the title, the bar chart and the start of the table.

### 2. Following a session's work · `docs/files-following.gif`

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
  1. `Tab`, `↓`, `↓`, `⏎`, `↓`, `↓`, `↓`: to `src/pricing.ts` in the tree.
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
- **The session's pane**, on the live stage. It is your own Claude Code, so nothing here keeps you out of it: the header with your plan and the folder's path, your status line, any path or name in an answer, and the notices over its prompt.
- **Rex's sidebar, tabs and session switcher.** Your other sessions and hosts are named there. The sidebar is hidden, and the switcher and the command palette never opened while recording.
- **The names over the panes.** `atlas`, `shell`, `files`, `builders`, `hub`, `context`. A pane made with `v` or `o` gets a name from Rex: read it.
- **The menu bar and the Dock.** The clock, a calendar entry, your name, a network. They aren't in a picture of the window alone, but are in one of an area or of the screen.
- **Notifications** in the top right corner.
- **What you typed.** The shell has no user, host or history in it, but `ls -l`, `id` and `whoami` show who you are, and `type play` shows the real path of this folder.
- **Going up.** `-` in the tree goes to the folders over the project; stop at `~`.
- **Rex's own keys.** `ctrl+b f` and the others from `rexdeck keys` open a view on your real home, and so does any new pane or tab. `rexdeck agents` shows your real sessions.

To look for your name in the text of the views, from another session:

```sh
sh -c 'for b in $(rex block ls -s "rexdeck demo" --json | node -p "JSON.parse(require(\"fs\").readFileSync(0)).blocks.filter((b) => b.label !== \"atlas\").map((b) => b.block_id).join(\" \")"); do rex capture -s "rexdeck demo" -b "$b"; done | grep -iF -e "$(id -un)" -e "$HOME" -e "$(hostname -s)" || echo clean'
```

It leaves out the pane `atlas`, where your own Claude Code runs. That one has your real paths in it and may have your plan and your name: `clean` says nothing about it, look at it yourself.

It reads text only. A picture, a web page and what Rex draws are for your eyes.

## From a recording to a small GIF

`cmd+shift+5`, `Record Selected Portion`, around the window. Keep the `.mov` in `media/`, which git ignores. Then, with `ffmpeg`:

```sh
ffmpeg -i media/files-following.mov -vf "fps=12,scale=1200:-1:flags=lanczos,palettegen=max_colors=128:stats_mode=diff" media/colors.png
ffmpeg -i media/files-following.mov -i media/colors.png -lavfi "fps=12,scale=1200:-1:flags=lanczos[v];[v][1:v]paletteuse=dither=none:diff_mode=rectangle" docs/files-following.gif
```

The first finds the 128 colours that matter, the second makes the GIF with them. In both, before `fps=12`:

- `trim=2:32,setpts=PTS-STARTPTS,` keeps seconds 2 to 32.
- `crop=3200:2000:0:0,` keeps a part: width, height, and where it starts, in the recording's pixels.
- `setpts=PTS/1.5,` makes it faster.

The README's first GIF is 1100 pixels wide at 10 frames a second and has 4 MB. If yours is over 5 MB, take `fps=10`, then `scale=1000:-1`. The first one needed `crop` to cut the sidebar off and `drawbox` to cover two names (`media/2026-12-11-demo-cut.ffmpeg.txt`, where it is there to read). On the plain stage neither should be needed. If one is, take the shot again.
