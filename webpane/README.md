# rexdeck-webpane: a web page over a Rex pane

A terminal pane can't draw a web page. This small Mac program lays one over the pane it runs in: a borderless WebKit
window with a thin strip on top (back, reload, the address, close) that follows the pane as you move, resize, zoom or
switch tabs, and goes away with it. It is optional, macOS only (14 or later), and nothing else in rexdeck needs it.

The page shows **only on the screen of the Mac it runs on**. A phone or another computer attached to the same session sees
the pane's text (the address and the keys), not the page.

## Build and run

```sh
sh webpane/build.sh       # needs swiftc: xcode-select --install
rex split -b "$REX_BLOCK" -- "$PWD/webpane/build/rexdeck-webpane" http://127.0.0.1:8000/
```

| Where | Keys |
| --- | --- |
| In the pane | `q` close, `r` reload (also reads the insets again), `o` open in the browser (`rex open`) |
| In the page | a click gives it the keyboard; `esc` twice, or a click on any Rex pane, gives it back to Rex |

## From the files view

`o` in `rexdeck files` opens a page with the command in `files.browser`. In `~/.config/rexdeck/config.json`, with the full path
of your checkout (`~` isn't filled in inside the quotes):

```json
{
  "files": { "browser": "sh -c 'exec rex split -b \"$REX_BLOCK\" -- /path/to/rexdeck/webpane/build/rexdeck-webpane \"$0\"' {url}" }
}
```

The short form, `rex split -- /path/to/rexdeck-webpane {url}`, wasn't tried: without `-b`, Rex splits the focused pane, and
`-b "$REX_BLOCK"` is always the files view's own.

## Which Rex window

Rex names each of its windows `<tab> - <session>`, and the page is shown only over the window that has this pane's tab in its
name. When that can't be told, nothing is shown and the pane says why:

- **Another tab has the same name, or this one has none.** Give it its own. A tab without a name is called after its focused
  pane, which mostly works.
- **Window names can't be read.** macOS gives them only to apps with Screen Recording permission, and a program in a pane has
  Rex's. This helper reads names and positions, takes no pictures, and never asks for the permission.

## Insets

Where a pane's text is inside the Rex window, in points. The defaults were measured on Rex 1.0.1 in full screen with the sidebar
open. If the page sits off its pane, change them and press `r`:

```json
{ "webpane": { "insets": { "left": 182, "top": 8, "right": 8, "bottom": 8, "header": 36, "gap": 8 } } }
```

`left` is the sidebar: set it again when you hide the sidebar or change its width. `header` is the line with a pane's name and buttons, which
the page leaves free, and `gap` is the space between two panes. A window that isn't in full screen wasn't measured and may need another `top`.

`rexdeck-webpane --where` prints the frame it would use for the pane you run it in, `--selftest` checks the geometry, and
`~/Library/Logs/rexdeck-webpane.log` has each frame beside the one the window really got (addresses without their path).

## What a page can't do

Only `http:` and `https:` addresses load. Cookies and storage are kept in memory and gone at the end; none are imported. Links that
want a new window load in the same view. Downloads, the camera, the microphone and saved passwords are refused. The helper opens no
port and never becomes your default browser.

The idea of a native web view over a Rex pane comes from the rexweb project; this is a separate, smaller program with none of its code.
