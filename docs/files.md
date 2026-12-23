# The files view

The files view shows a project's files in a terminal pane: the tree on the left, the open file on the right. It is for reading what agents write while they work, for copying from it, for a quick edit, and for opening a page in the browser when it has to look right. It changes a file only when you edit and save it, or run a command of your own on it.

- [Open it](#open-it)
- [Moving around](#moving-around)
- [Reading](#reading)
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
 ↑↓ scroll · J K next file · l links · h headings · r raw · o browser · e edit · s select · c copy · ? keys  1–14 of 29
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

**In a narrow pane**, under 90 columns, one side shows at a time and `w` swaps them. The header says `1/2` for the list and `2/2` for the page. A file opens with `Enter` there, not by moving onto it. `files.narrow` sets the width.

```text
  FILES  1/2 ~/fixtures/docs
──────────────────────────────────────────────────────
 ▾ docs
   ▸ notes
     brief.md
     plan.md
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

**HTML** is shown as text. When a page is mostly layout, a line on top says so; `o` shows it as it is meant to look. **Code** has colours and line numbers. Any other text is shown as it is. `r` switches between the page and its raw text or source.

**Headings and links.** `h` lists the headings and `l` the links; `Enter` goes to one. `]` and `[` (or `n` and `p`) step through the headings. A link to a file opens here, at its heading or at the line in `cli.ts:42`. A web address opens in the browser. A link to a file that isn't there is dimmed.

**When the file changes on disk** it is drawn again, at the same place.

**Large files.** Over 2 MB, a file is shown raw, without colours or markdown, and a line on top says so. Text over 20 MB isn't shown; `files.maxSize` changes that, up to 500. Binary files aren't shown.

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
 ctrl+s save · esc close · ⇧tab tree · ctrl+z undo                                                     line 1, column 1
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
- `i` lists the images in a markdown page, and `Enter` opens one.

## A page in the browser

`o` opens a markdown file as a laid-out page, an HTML file as it is, and a picture. The page loads again when its file changes, for as long as the view is open. `O` copies its address. Any other file opens with `o` in its own app. `o` uses `rex open`, so it opens on the computer you are using Rex from; `files.browser` can name another command.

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

A key the view uses can't be taken: such an entry is ignored, and `rexdeck doctor` names it. The one exception is `a`: yours replaces the built-in one. Free are `f`, `m`, the digits from `2` to `9`, and most capitals and signs.

## On a phone

A phone attached to the session gets the whole view, one side at a time. Every key that is awkward there has a letter: `w` swaps the sides, `u` and `d` page up and down, `n` and `p` step through headings, `b` goes back, `x` clears the filter. Use `s` and a long press to select. A copy reaches the phone's clipboard if its terminal allows it. Pictures are drawn as blocks unless the terminal can do better.

The web pane doesn't show on a phone. For pages in its browser, see `files.preview.bind` [above](#a-page-in-the-browser).

## Every setting

They go in `~/.config/rexdeck/config.json`, all optional. `rexdeck doctor` checks their names and types, not whether a number is in its range. The `webpane` ones are read by the web pane only.

| Setting | Default | Meaning |
|---|---|---|
| `files.roots` | `[]` | Folders to show when there is no `PATH`. Empty: the project of the pane you are in. |
| `files.ignore` | `[]` | File and folder names to leave out, besides dotfiles and `node_modules`. Names, not paths or patterns. The preview refuses them too. |
| `files.narrow` | `90` | Under this many columns one side shows at a time. `0` always shows both. |
| `files.maxSize` | `20` | Text over this many MB isn't shown. 500 is the most it can be. |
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
| `Backspace` / `b` | Back to the file that was open before. |
| `+` `-` `0` `1` | On a picture, in the reader: larger, smaller, all of it, its real size. The arrows and the scrolling keys move one that is larger than the pane. |
| `space` `,` `.` | On a GIF, in the reader: pause or play; a frame back or on. `space` works from the tree too. |
| `r` | Rendered or raw. A web page: its text or its source. A picture: its details. |
| `o` | Open a markdown, HTML or image file in the browser, any other file in its own app. |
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
| `t` | The tree, or the newest markdown, HTML and image files. |
| drag | Reader: select text, copied when you let go. A double click takes the word, a triple click the line. |
| `a` | Select the whole page and copy it. A key of your own on `a` comes first. |
| `Esc` | Clear the selection. Without one: clear the filter, or go back to the tree. |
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
