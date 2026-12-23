# Changelog

## 0.2.0 (unreleased)

### Files view

- New: `rexdeck files`, on `ctrl+b f`, shows a project's files beside the one you are reading. The guide is [docs/files.md](docs/files.md).
- It lays out markdown, colours code, shows HTML as text and draws pictures and GIFs in the pane. A page fits a phone's width too.
- The tree starts at the project. You can start it a folder higher, at your home folder or at any folder in it, go back to where it was, and pick from the places used lately. `t` lists the newest files.
- Select with the mouse, and it is copied when you let go. One key each copies the page, the file, a code block or the path.
- `e` edits the file in the pane. It asks before unsaved text is lost, or a file that changed on disk is overwritten.
- Links and headings have lists of their own, and Backspace goes back.
- `ctrl+f` finds text in the page, also while you edit, and `S` in all the files of the tree. Whole words and regular expressions work in both.
- In a git project the tree marks what changed, `M` lists the changed files alone, and `D` shows a file's diff. It compares with the last commit, or with a branch you name.
- `F` follows a session: a file it writes opens by itself, but not while you are using the page.
- Pictures in a markdown page are drawn in it.
- In a narrow pane the header names the open file beside the list too.

### Preview

- New: `o` opens a markdown or HTML file, or a picture, in the browser. A page loads again when its file changes.
- What you copy from a markdown page keeps its structure and leaves the page's look behind.
- The preview is served to this machine only, unless you set an address for it.

### Web pane

- New and optional, for macOS 14 or newer: a small program that shows a web page over a Rex pane. You build it yourself; see [webpane/README.md](webpane/README.md).

### Config

- New: `files`, for the folders to show, names to leave out, your own editor and browser commands, size limits, following, pictures in pages, what changes are compared with, the preview's address and keys of your own.
- New: `webpane`, for where a page opens, its size and its margins.
- `rexdeck keys` also adds `ctrl+b f`. Run it again to get the key.
- `rexdeck doctor` names a key of your own that the files view already uses.

### Fixes

- A builder's return and an agent's result are laid out as markdown in the boards, so tables and code keep their shape.
- `v` works in a view that was not opened with a `ctrl+b` key: it moves round the pane beside it.

## 0.1.0

The first version: the agents, builders, context and hub views, with `keys`, `doctor`, `init` and `close-run`.
