# The files view

The files view shows a project's files in a terminal pane: the tree on the left, the open file on the right. It is for reading what agents write while they work, for seeing what they changed, for finding and copying text, for a quick edit, and for opening a page in the browser when it has to look right. It changes a file only when you edit and save it, or run a command of your own on it.

- [Open it](#open-it)
- [Moving around](#moving-around)
- [Reading](#reading)
- [Finding text](#finding-text)
- [What changed](#what-changed)
- [Following a session](#following-a-session)
- [Selecting and copying](#selecting-and-copying)
- [Editing](#editing)
- [Pictures and GIFs](#pictures-and-gifs)
- [A page in the browser](#a-page-in-the-browser)
- [The web pane](#the-web-pane)
- [Your own keys](#your-own-keys)
- [On a phone](#on-a-phone)
- [Every setting](#every-setting)
- [Every key](#every-key)

## Open it

| | |
|---|---|
| `ctrl+b f` | in Rex, for the project of the pane you are in (`rexdeck keys` adds the key) |
| `rexdeck files` | the same, for the project of the folder you are in |
| `rexdeck files PATH` | a folder, or a file with its folder's tree beside it |
| `rexdeck files --recent [PATH]` | starts with the newest files in place of the tree |
| `rexdeck files --follow [PATH]` | starts [following](#following-a-session): files open as they are written |

Without a `PATH` it shows the folders in `files.roots`, if you set any. Otherwise it shows the project: the nearest folder up that has a `.git`, opened down to the folder you are in.

```text
  FILES  ~/fixtures/docs › plan.md                                                            31 lines · changed 5m ago
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 ▾ docs                        │  owner: sam
   ▸ notes                     │  status: draft
     brief.md                  │  review: monday
   ● plan.md                   │
     sample.ts                 │  Quarterly plan
                               │  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
                               │  This quarter has three goals and one rule: ship small. The long version of each goal
                               │  lives in the goals page (notes/second.md).
                               │
                               │  Goals
                               │  ────────────────────────────────────────────────────────────────────────────────────
                               │  • Move search to the nightly index
                               │  • Cut checkout from five steps to three
                               │    ◦ guest checkout first
 ↑↓ scroll · J K next file · ctrl+f find · l links · h headings · r raw · o browser · e edit · ? keys        1–14 of 29
```

The footer shows the keys that fit, and `?` lists them all. `q` closes the view. `v` moves it: right of the pane it was opened from, then below, left, above, then a tab of its own. It opens where you left it the next time. Rex 1.0.1 opens a new split at half size for a moment in the tab on screen.

## Moving around

**In the tree**, use the arrows. The file you stop on shows on the right. `Enter` or `→` goes into it, and `Tab` or `w` goes back to the tree. `J` and `K` open the next and previous file, also while you are reading; they skip closed folders. `/` filters by file name, in the folders opened so far. `z` closes every folder, and `Z` opens the ones down to the open file again.

Dotfiles and `node_modules` are always left out. `files.ignore` adds names of your own.

**Start the tree somewhere else:**

- `-` starts it one folder higher. It stops at the folder your home folder is in.
- `~` starts it at your home folder.
- `.` starts it at the folder the cursor is on.
- `` ` `` goes back to where it started before, as you left it. Press it again to come back here. On a Spanish or Latin American keyboard the backtick is a dead key and may take a second press.
- `P` lists the places used lately, also from before this view was opened. `Enter` goes to one, with the file that was open there. The last 20 are kept.

If you set several folders in `files.roots`, the first three keys leave one in place of all of them. `` ` `` or `P` brings them back.

**The newest files.** `t` switches the left side between the tree and the 50 newest markdown, HTML and image files in the same folders, with their ages. It looks six folders deep, and at 20,000 files and folders at most.

**Back.** `Backspace` or `b` returns to the file you had open before, where you left it. Files you only passed with the arrows don't count.

**In a narrow pane**, under 90 columns, one side shows at a time and `w` swaps them. The header says `1/2` for the list and `2/2` for the page. Beside the list it also names the open file, because `o`, `e` and `c` work on that one. A file opens with `Enter` there, not by moving onto it. `files.narrow` sets the width.

```text
  FILES  1/2 ~/fixtures/docs › plan.md
──────────────────────────────────────────────────────
 ▾ docs
   ▸ notes
     brief.md
   ● plan.md
     sample.ts


 w page · ↑↓ move · ⏎ open · ← collapse · ? keys
```

## Reading

**Markdown** is laid out: headings, lists, tables, quotes, code. Frontmatter shows as a few dim lines, and HTML comments are left out. A table that doesn't fit becomes a list of `header: value` lines, and a code line that doesn't fit goes on after a `↪`.

```text
  FILES  2/2 ~/fixtures/docs/plan.md
──────────────────────────────────────────────────────
  owner: sam
  status: draft
  review: monday

  Quarterly plan
  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  This quarter has three goals and one rule: ship
  small. The long version of each goal lives in the
  goals page (notes/second.md).

  Goals
  ──────────────────────────────────────────────────
  • Move search to the nightly index
  • Cut checkout from five steps to three
    ◦ guest checkout first
 w files · ↑↓ scroll · ? keys              1–15 of 31
```

**Pictures** in a markdown page are drawn where they stand; [more on them below](#pictures-and-gifs).

**HTML** is shown as text. When a page is mostly layout, a line on top says so; `o` shows it as it is meant to look. **Code** has colours and line numbers. Any other text is shown as it is. `r` switches between the page and its raw text or source.

**Headings and links.** `h` lists the headings and `l` the links; `Enter` goes to one. `]` and `[` (or `n` and `p`) step through the headings. A link to a file opens here, at its heading or at the line in `cli.ts:42`. A web address opens in the browser. A link to a file that isn't there is dimmed.

**When the file changes on disk** it is drawn again, at the same place.

**Large files.** Over 2 MB, a file is shown raw, without colours or markdown, and a line on top says so. Text over 20 MB isn't shown; `files.maxSize` changes that, up to 500. Binary files aren't shown.

## Finding text

**In the open page.** `ctrl+f` opens a line in the footer to type in. The matches are marked as you type, and the footer says which one you are at.

```text
  FILES  ~/shop/docs › berths.md                                                               5 lines · changed 1m ago
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 ▾ docs                        │  Berths
   ● berths.md                 │  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
     old.md -                  │▸ The harbour has two piers.
                               │
                               │  The north pier is for the harbour master.
                               │
 find: harbour▏   ⏎ next · ⇧⏎ previous · esc ends · ⇥ to the page · alt+w whole word · alt+r regular expression  1 of 2
```

- `Enter` or `↓` goes to the next match and `shift+Enter` or `↑` to the previous one. After the last it starts again at the first.
- `Tab` goes to the page and leaves the matches marked. There `n` goes to the next one, and `N` or `p` to the previous. `]` and `[` still go by headings.
- `alt+w` looks for whole words only. `alt+r` takes what you type as a regular expression. The line says when either is on.
- `Esc` ends the search.

Upper and lower case are the same, until you type a capital. A regular expression that takes more than two seconds is stopped, and the footer says so.

It searches the text of the file, not what is drawn. So `**bold**` can be found, stars and all; a match that isn't on the page as it is written marks its whole row. It works in the raw view, in a diff, in files over 2 MB, and while you edit, where it selects the match.

**In all the files.** `S` asks for text to find in the files under the folders the tree starts at. The matches are listed in the tree's place, by file.

```text
  FILES  ~/shop › README.md                                                                    3 lines · changed 7s ago
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 “harbour”                     │▸ Harbour shop
 3 matches in 2 files          │  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
   docs/berths.md 2            │  Open from six.
     3  The harbour has two pi │
     5  …or the harbour master │
 ● README.md 1                 │
     1  # Harbour shop         │
                               │
 find in ~/shop: harbour▏   ↑↓ move · ⏎ go there · esc tree · ⇥ to the list · alt+w whole word     3 matches in 2 files
```

Move with the arrows, and each match shows in its page. `Enter` goes there. `J` and `K` go from file to file. `Esc` or `t` shows the tree again, and `R` brings the results back; they stay until the next search.

It looks where the tree looks: not in dotfiles, `node_modules`, the names in `files.ignore`, or text over `files.maxSize`. It also leaves out what git ignores, binary files and linked folders. The list ends at 2,000 matches, 50 in one file.

## What changed

In a git project, a changed file has a mark after its name. In a pane that is wide enough, the lines added and removed are at the right. A closed folder has the number of changed files in it.

| Mark | |
|---|---|
| `+` | new |
| `~` | modified |
| `-` | deleted: it is shown dimmed, where it was |
| `→` | renamed |
| `!` | in conflict |

`M` lists only the changed files, the one written last first; `M` again shows the tree. `J` and `K` go through them. `D` shows the open file's diff in its place, and `D` again the file.

```text
  FILES  ~/shop › src/fee.ts                                                                 diff · +2 −1 · uncommitted
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 3 changed · +3 −2             │  ── lines 1–7 ───────────────────────────────────────────────────────────────────────
 uncommitted                   │▸ 1   - export const piers = 2
   src/hours.ts +              │    1 + export const piers = 3
 ● src/fee.ts ~                │  2 2
   docs/old.md -               │  3 3   export function fee(days: number) {
                               │  4 4     const base = 20
                               │    5 +   if (days > 7) return base * days * 0.9
                               │  5 6     return base * days
                               │  6 7   }
                               │
 ↑↓ scroll · n p next hunk · D file · e edit there · J K next file · s select · y copy path · ? keys      hunk 1 of 1
```

- The two numbers are the line's old and new one. In a changed line, the words that changed stand out.
- `n` and `p` go to the next and previous hunk: changes that are close together, with three lines around them.
- `e` edits the file at the marked line (`▸`). `n`, `p` and a click mark one.
- What you copy has no numbers and no signs.
- Of a deleted file, what was removed shows. A binary file has no lines to compare.
- While a diff is open, the next file you open from the list of changed files shows its diff too.

**Compared with what.** The last commit, so what shows is what isn't committed. For a session that commits as it goes, name a branch or commit in `files.changes.since`, for example `main`. Then everything since that shows, and `B` in the list switches between the two.

Files git ignores aren't listed, unless they were written after you opened the view. A project without a first commit has no marks: every file in it would be new.

The marks are brought up to date when git does something, when the open file is written or a folder's contents change, and otherwise every 10 seconds (the list: every 5).

## Following a session

`F` turns following on: a file that is written or changed under the folders the tree starts at opens by itself, with the tree open down to it. The header says `following`. `F` again turns it off. `--follow` starts the view that way, and so does `files.follow`.

It doesn't take a page away from you. For 5 seconds after a key or a click, and for 30 seconds on a page you opened and scrolled, the footer names the new file and waits. It also waits while you edit, select or search, or have a diff open. `Enter` or `F` opens it at once; `b` goes back to the page before.

- It opens markdown, HTML and pictures. `files.followTypes` can add `code` and `text`.
- What git ignores, `files.ignore` and dotfiles are left out. Name a folder in `files.followAlso` to follow it anyway, an output folder for example.
- When the open file grows and you are at its end, the page goes on to the new end.

## Selecting and copying

- **Drag** over the page to select text. It is copied when you let go, without the margin and the line numbers, and lines that were cut to fit are joined again. Drag past the edge to scroll. `Esc` clears the selection.
- **Double click** takes a word, or a whole path. **Triple click** takes a line.
- `a` selects the whole page and copies it as it is shown.
- `c` copies the whole file as it is on disk. Of a picture it copies the path.
- `C` lists the page's code blocks and copies the one you choose.
- `y` copies the file's path.

Every copy goes to two clipboards: the one of the machine rexdeck runs on, and, through the terminal (OSC 52), the one of the device you are attached from. The second works only if that terminal allows it.

`s` is **select mode**: only the page shows, and the mouse belongs to the terminal. Use it for a long press on a phone, or when you prefer the terminal's own selection. Only the scrolling keys work there. `s` or `Esc` leaves.

## Editing

`e` opens the file in an editor in the reader's place, at the line you were reading.

```text
  FILES  ~/fixtures/docs › editing plan.md                                                    31 lines · changed 6m ago
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 ▾ docs                        │   1  ---
   ▸ notes                     │   2  owner: sam
     brief.md                  │   3  status: draft
   ● plan.md                   │   4  review: monday
     sample.ts                 │   5  ---
                               │   6  # Quarterly plan
                               │   7
                               │   8  This quarter has **three goals** and one rule: *ship small*. The long version
                               │      of each goal lives in [the goals page](notes/second.md).
 ctrl+s save · esc close · ⇧tab tree · ctrl+z undo · ctrl+f find                                       line 1, column 1
```

Type, click and drag as in any editor. `ctrl+s` saves (`ctrl+o` too), and `Esc` goes back to the reader. While you are in the text, every letter is text: `shift+tab` or a click goes to the tree, where `q` and the other keys work again, and `w` comes back.

- **Something isn't saved.** `Esc` asks first, and so does everything that would close the editor: `q`, `b`, `v`, another file, a link. Answer `s` to save, `d` to discard or `Esc` to go on editing.
- **The file changed on disk while you were editing.** Saving asks before it overwrites: `o` overwrites, `r` loads the file as it is now and drops your edits, `Esc` goes back to the text.
- **What it won't edit:** files over 10 MB, binary files, files that aren't UTF-8, and pictures (an SVG is text, so it can be edited). Over 2 MB there are no colours.
- **An HTML page shown as text** opens at line 1, because its lines there aren't the ones in its source.

**Another editor.** Set `files.editor`, for example to `nvim {file}`, and `e` opens that one in a pane below, which closes when the editor exits. `E` always edits in the view. `$VISUAL` and `$EDITOR` are not used.

## Pictures and GIFs

PNG, JPEG, GIF, WebP, BMP, AVIF, HEIC, TIFF and ICO files are drawn in the pane, scaled down to fit. A small one is not enlarged unless you zoom. The line under a picture has its name, kind, pixels and size. An SVG shows its source, and `o` draws it in the browser.

- **How it is drawn.** A terminal that has the kitty graphics protocol (Rex, kitty, Ghostty) gets the real picture. Any other, and any inside tmux, gets coarse coloured blocks.
- **Zoom.** `+` and `-` zoom, `0` fits it again and `1` is its real size. The arrows move a picture that is larger than the pane. `r` shows its details.
- **GIFs play.** `space` pauses, and `,` and `.` step a frame back or on. A very large GIF (over 250 million pixels, all frames together) shows only its first frame, and so does any animated PNG or WebP: `o` plays them in the browser.
- **Converters.** rexdeck reads PNG, GIF and BMP itself. For the other formats, and for a PNG over 40 million pixels, it uses the first of `sips` (part of macOS), `magick` or `ffmpeg` that it finds. Without one, only the line under the picture shows. The converters have been tried on macOS only.
- **Limit.** Pictures over 64 MB aren't drawn.

**In a markdown page**, a line that holds only images shows them in the page, each over its text. One takes at most 40% of the pane's height; `files.inlineImages.maxRows` sets another limit, and `"inlineImages": false` leaves the text alone. An image inside a sentence or a table stays text, and so do images from the web, SVGs and pictures outside the tree's folders. A GIF stands still there. `i` lists a page's images, and `Enter` opens one, where a GIF plays.

## A page in the browser

`o` opens a markdown file as a laid-out page, an HTML file as it is, and a picture. The page loads again when its file changes, for as long as the view is open. `O` copies its address. Any other file opens with `o` in its own app; when Rex won't open a file for an app on the same computer, the system's own opener does it. `o` uses `rex open`, so it opens on the computer you are using Rex from; `files.browser` can name another command.

**Copying into a document.** What you copy from a markdown page takes its headings, lists, tables, code and links along, and leaves the page's look behind. `Copy page` at the top right copies all of it, and `Copy as markdown` copies the source.

- Images are copied as their description, and links to other files won't work in the document.
- WebKit (Safari and the web pane) writes a text colour of its own into everything it copies. It is always the one for a light page, black, also when the page is dark. Chrome adds none.
- An HTML page of your own is copied as the browser does it. Add `?clean=1` to its address to have it cleaned the same way, unless the page handles copying itself.

**Light or dark.** A markdown page follows your system. The button beside the two copy buttons switches it, for as long as the server runs. `?theme=light` or `?theme=dark` at the end of the address does the same.

**What the server serves.** It starts with the first `o` or `O` and stops when the view closes. It only reads, and only files in the folders the tree shows. It refuses dotfiles, `node_modules`, the names in `files.ignore`, and links that lead out of those folders. Each address has a random token in it. A markdown file over 2 MB comes as plain text. An HTML file runs its own scripts, as it would if you opened it yourself.

When you start the tree somewhere else, the server restarts for the new folders. Pages already open stop following their files; `o` opens them again.

**On your phone.** The server listens on this machine only. Set `files.preview.bind` to a private network address, a VPN's for example, and pages open on your phone too: `O` copies the address. Anyone on that network who has a page's address can then read the files in the view's folders.

## The web pane

On a Mac, a small optional program can lay the page over a Rex pane, beside the view, in place of opening the browser. It shows only on that Mac's own screen, and it needs Rex to have the Screen Recording permission, because macOS shows window names only to apps that have it. How to build it and set `files.browser` for it is in [webpane/README.md](../webpane/README.md).

## Your own keys

`files.commands` gives a key of one character a command that works on the open file:

```json
"files": {
  "commands": {
    "f": { "label": "to a session", "send": "Read {file} and " },
    "m": { "label": "read later", "run": "echo {file} >> ~/notes/read-later.txt" }
  }
}
```

- **`run`** is a shell command, started in the file's folder. `{file}` is the file's path, already quoted, so a space or a `$` in a name is safe. The footer says "done", or the first line of its error output. It has no terminal, so it can't ask you anything.
- **`send`** is text for a Claude session. Pick one from the list, and the text is typed into its prompt, not sent. You land there to add to it and press Enter. A session that is waiting for your answer gets nothing typed.

A key the view uses can't be taken: such an entry is ignored, and `rexdeck doctor` names it. The one exception is `a`: yours replaces the built-in one. Free are `f`, `m`, the digits from `2` to `9`, about half of the capitals, and most signs.

## On a phone

A phone attached to the session gets the whole view, one side at a time. Every key that is awkward there has a letter: `w` swaps the sides, `u` and `d` page up and down, `n` and `p` step through headings, `b` goes back, `x` clears the filter, `S` finds text in all the files. Use `s` and a long press to select. A copy reaches the phone's clipboard if its terminal allows it. Pictures are drawn as blocks unless the terminal can do better.

The web pane doesn't show on a phone. For pages in its browser, see `files.preview.bind` [above](#a-page-in-the-browser).

## Every setting

They go in `~/.config/rexdeck/config.json`, all optional. `rexdeck doctor` checks their names and types, not whether a number is in its range. The `webpane` ones are read by the web pane only.

| Setting | Default | Meaning |
|---|---|---|
| `files.roots` | `[]` | Folders to show when there is no `PATH`. Empty: the project of the pane you are in. |
| `files.ignore` | `[]` | File and folder names to leave out, besides dotfiles and `node_modules`. Names, not paths or patterns. The preview refuses them too. |
| `files.narrow` | `90` | Under this many columns one side shows at a time. `0` always shows both. |
| `files.maxSize` | `20` | Text over this many MB isn't shown. 500 is the most it can be. |
| `files.follow` | `false` | Start following: a file that is written opens by itself. |
| `files.followTypes` | `["markdown", "html", "pictures"]` | What following opens. `code` and `text` are the other two. |
| `files.followAlso` | `[]` | Names of folders to follow although git, `files.ignore` or a dot in front leaves them out. |
| `files.inlineImages.maxRows` | 40% of the pane | The most rows a picture in a markdown page takes. `false` in place of `files.inlineImages` shows no pictures in pages. |
| `files.changes.since` | none | A branch or commit to compare the changed files with. Without it: the last commit. |
| `files.editor` | none | Command `e` runs in a new pane, for example `nvim {file}`. Without it `e` edits in the view. |
| `files.browser` | `rex open` | Command `o` opens a page with. `{url}` is the page's address. |
| `files.preview.bind` | `127.0.0.1` | Address the preview listens on. |
| `files.preview.host` | same as `bind` | Name used in the links. Requests under any other name are refused, so set it when `bind` is `0.0.0.0`. |
| `files.commands.<key>.label` | the key | The name of a key of your own, for the footer and the `?` list. `rexdeck doctor` asks for one. |
| `files.commands.<key>.run` | none | Shell command for that key. It wins when `send` is set too. |
| `files.commands.<key>.send` | none | Text for that key to type into a Claude session. |
| `webpane.place` | `right` | Where a page opens beside its pane: `right`, `below`, `left` or `above`. |
| `webpane.size` | `45` | Its share of the split in percent, 1 to 99. |
| `webpane.insets.left` | `182` | Points from the Rex window's left edge to its panes, the sidebar included. |
| `webpane.insets.top` | `8` | The same at the top. |
| `webpane.insets.right` | `8` | The same on the right. |
| `webpane.insets.bottom` | `8` | The same at the bottom. |
| `webpane.insets.header` | `36` | Height of the line with a pane's name. |
| `webpane.insets.gap` | `8` | Space between two panes. |

`files.editor` and `files.browser` are split into words without a shell: quotes keep words together and a leading `~/` works, but variables and pipes don't. Without `{file}` or `{url}` in it, the path or address goes at the end.

## Every key

In the order of the view's own `?` list.

| Key | What it does |
|---|---|
| `Tab` / `w` | Switch between the tree and the reader. In a narrow pane: which one shows. `shift+tab` does it too. |
| `↑` `↓` / `j` `k` | Tree: move, and the file you stop on shows in the reader (not in a narrow pane). Reader: scroll. |
| `Enter` | Go to the reader with the file; open or close a folder. |
| `→` / `d` | Tree: go to the reader with the file; open a folder. |
| `←` / `u` | Tree: close the folder, or go up to it. On the top row the same as `-`. |
| `J` `K` / `shift+↓` `shift+↑` | Next and previous file in the list, also from the reader. |
| `-` | Start the tree one folder higher. |
| `.` | Start the tree at the folder the cursor is on. |
| `~` | Start the tree at your home folder. |
| `` ` `` | Back to where the tree started before; again to come back here. |
| `P` | The places used lately. |
| `z` `Z` | Close every folder; open the ones down to the open file again. |
| `/` | Filter by file name in the folders opened so far. `Enter` opens the match, `Tab` goes to the list with the filter on. |
| `x` | Clear the filter (`Esc` too). |
| `PgUp` `PgDn` `u` `d` | Reader: a page up or down. `space` is a page down too. |
| `g` `G` | Reader: start and end of the file. |
| `Home` `End` | The same. |
| `l` | The page's links. |
| `h` | The page's headings. |
| `i` | The images in a markdown page. |
| `]` `[` / `n` `p` | Next and previous heading. |
| `ctrl+f` | Find in the open page, or in the text you edit. |
| find `Enter` `shift+Enter` | The next and previous match (`↓` and `↑` too). In the search of all files, `Enter` goes to the match and the arrows move in the list. |
| find `alt+w` `alt+r` | Whole words only; a regular expression. |
| find `Tab` | Go to the page, or to the list, and keep the matches. |
| find `Esc` | End the search. |
| `n` `N` | While matches are marked: the next and previous one. `p` goes back too. |
| `S` | Find in all the files of the tree. `ctrl+shift+f` does it too, where the terminal tells it from `ctrl+f`. |
| `R` | The results of that search again, or the tree. |
| `M` | The changed files alone, or the tree again. |
| `B` | In the changed files: compare with the last commit, or with `files.changes.since`. |
| `D` | The open file's diff, or the file again. In a diff `n` and `p` go from hunk to hunk. |
| `Backspace` / `b` | Back to the file that was open before. |
| `+` `-` `0` `1` | On a picture, in the reader: larger, smaller, all of it, its real size. The arrows and the scrolling keys move one that is larger than the pane. |
| `space` `,` `.` | On a GIF, in the reader: pause or play; a frame back or on. `space` works from the tree too. |
| `r` | Rendered or raw. A web page: its text or its source. A picture: its details. |
| `o` | Open a markdown, HTML or image file in the browser, any other file in its own app (with the system's opener when Rex won't, on the same computer). |
| `O` | Copy the address of that page. It works for any file in these folders. |
| `e` | Edit the file, here or in the editor `files.editor` names. |
| `E` | Edit the file here, also when `files.editor` is set. |
| editing | In the editor every letter is text. These are its keys: |
| editing `ctrl+s` / `ctrl+o` | Save. |
| editing `Esc` | Close; asks first when something isn't saved. |
| editing `ctrl+z` `ctrl+y` | Undo and redo. |
| editing `ctrl+c` `ctrl+x` | Copy and cut what is selected. |
| editing `shift+arrows` | Select. |
| editing `ctrl+←` `ctrl+→` | A word back or on. `alt` with the arrows does it too. |
| editing `Home` `End` | Start and end of the line. `ctrl+a` and `ctrl+e` do it too. |
| editing `ctrl+w` `alt+d` | Delete the word before or after the cursor. |
| editing `ctrl+u` `ctrl+k` | Delete to the start or the end of the line. |
| editing `Tab` | Indent, as the file does. |
| editing `shift+tab` | Go to the tree; `w` comes back. |
| `t` | The tree, or the newest markdown, HTML and image files. From the results or the changed files: the tree. |
| `F` | Follow: open files as they are written; again to stop. When one waits, `F` or `Enter` opens it. |
| drag | Reader: select text, copied when you let go. A double click takes the word, a triple click the line. |
| `a` | Select the whole page and copy it. A key of your own on `a` comes first. |
| `Esc` | Clear the selection. Without one: end the search in the page, clear the filter, or go back to the tree. |
| `s` | Select mode: the mouse is the terminal's. `s`, `q` or `Esc` leaves. |
| `c` | Copy the whole file. Of a picture: its path. |
| `C` | Copy one of the page's code blocks. |
| `y` | Copy the open file's path. |
| click / wheel | Select and open; scroll the side under the pointer. |
| `v` | Move the view: right, below, left, above, then its own tab. |
| `?` | The list of keys. The arrows scroll it, any other key closes it. |
| `q` | Close the view, or the list that is open. |
| `ctrl+c` | Close the view. With unsaved text it asks first. |

In a list (links, headings, images, code blocks, places, sessions) the arrows, `j` `k`, `PgUp` `PgDn`, `u` `d`, `space`, `g` and `G` move, `Enter` or a click chooses, and `q` or `Esc` closes it.
