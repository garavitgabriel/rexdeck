// rexdeck files — a folder tree beside a reader for markdown, HTML and code. Built on vercel-labs/tui.
//
//   rexdeck files [--recent] [PATH]
//
// PATH is a folder (its tree) or a file (that file open, with the tree of its folder). Without PATH:
// the folders in config.json → files.roots, else the working directory of the pane the ctrl+b key was
// pressed in (REXDECK_FROM), else this process's own. Read-only: it never writes to the files it shows.
//
// Left: the tree. A folder is read when it is expanded, and again when its contents change. t (or --recent)
// shows the newest markdown and HTML files under the same folders instead, read again every 10 seconds.
// Right: the open file. Markdown is rendered; HTML is shown as text; code gets line numbers; other text is
// shown as it is. o opens the file in its own app (HTML in the browser), e in your editor in a new pane.
// The open file is checked once a second by path (time, size, inode), so a save that replaces the file
// is seen too. `--open FILE` is what v passes to the copy it starts, so the same file is open there.

import { execFile, execFileSync } from "node:child_process"
import { readFileSync, readdirSync, statSync } from "node:fs"
import { basename, dirname, extname, join, relative, sep } from "node:path"
import { createMarkdown, defaultTheme, drawLines, matchesShortcut, paint, runApp, scrollIntoView, split, text, truncate, widthOf, wrap, type Frame, type Key, type Line, type Rect, type StyleInput, type Theme } from "tui"
import { HOME, argv, expand, loadConfig, opt } from "../config.ts"
import { htmlToMarkdown } from "../html-md.ts"
import { moveSelf, paneCwd } from "../place.ts"
import { recentFiles, type RecentFile } from "../recent.ts"

// tui reads a plain number as a 256-palette index; truecolor must be "#rrggbb".
const hex = (n: number) => `#${n.toString(16).padStart(6, "0")}` as `#${string}`
const C = { bg: 0x0b0d10, card: 0x14171c, sel: 0x1c2633, text: 0xeceff4, sub: 0x9aa3ae, faint: 0x5b6470, rule: 0x232830, accent: 0x7cc4ff, badge: 0xb18cff, code: 0xffcf70 }

const CFG = loadConfig().files
const MAX = 2 * 1024 * 1024
const NARROW = 90 // columns under which one pane shows at a time
const FRONT = 6 // frontmatter lines shown above a page
const LONG = 20_000 // characters in a paragraph; tui's layout time grows with the square of it
const RECENT_EVERY = 10_000
const HIDE = new Set(["node_modules", ".git", ...CFG.ignore])
const MARKDOWN = new Set([".md", ".markdown"])
const HTML = new Set([".html", ".htm"])
const CODE = new Set((".ts .tsx .mts .cts .js .jsx .mjs .cjs .json .jsonc .jsonl .py .sh .bash .zsh .fish .lua .yml .yaml .toml .css .scss .less .sql .go .rs "
  + ".rb .java .kt .swift .c .h .cc .cpp .hpp .cs .php .pl .r .ex .exs .vue .svelte .graphql .proto .tf .ini").split(" "))
const CODE_NAMES = new Set(["Dockerfile", "Makefile", "Justfile", "Gemfile", "Rakefile"])

const stat = (p: string) => { try { return statSync(p) } catch { return undefined } }
const isDir = (p: string) => !!stat(p)?.isDirectory()
const tilde = (p: string) => (p === HOME ? "~" : p.startsWith(HOME + sep) ? "~" + p.slice(HOME.length) : p)
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))

// ── what to show ─────────────────────────────────────────────────────────────────────────
const PATH = argv().find((a, i, all) => !a.startsWith("--") && all[i - 1] !== "--open")
const TARGET = PATH ? expand(PATH) : ""
const FROM_CONFIG = !TARGET && CFG.roots.length > 0
const ROOTS: string[] = TARGET ? [isDir(TARGET) ? TARGET : dirname(TARGET)] : FROM_CONFIG ? [...new Set(CFG.roots)] : [startFolder()]
if (TARGET && !isDir(ROOTS[0]!)) { console.error(`rexdeck files: no such file or folder: ${TARGET}`); process.exit(2) }

function startFolder(): string {
  const cwd = process.env.REXDECK_FROM ? paneCwd(process.env.REXDECK_FROM) : ""
  return cwd && isDir(cwd) ? cwd : process.cwd()
}

// ── tree ─────────────────────────────────────────────────────────────────────────────────
type Row = { key: string; path: string; name: string; depth: number; dir: boolean; open: boolean; note: string }
type Listing = { at: number; entries: { name: string; dir: boolean }[]; err: string }
const listings = new Map<string, Listing>()
const expanded = new Set<string>()
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })
// The same folder can sit under two roots, so a row is known by its root and its path.
const keyOf = (root: number, path: string) => `${root}\0${path}`

/** Read a folder, unless nothing was added or removed since the last read. */
function list(dir: string) {
  const at = stat(dir)?.mtimeMs ?? -1
  if (listings.get(dir)?.at === at) return
  try {
    const entries = readdirSync(dir, { withFileTypes: true })
      .filter((e) => !e.name.startsWith(".") && !HIDE.has(e.name))
      .map((e) => ({ name: e.name, dir: e.isDirectory() || (e.isSymbolicLink() && isDir(join(dir, e.name))) }))
      .sort((a, b) => Number(b.dir) - Number(a.dir) || byName.compare(a.name, b.name))
    listings.set(dir, { at, entries, err: "" })
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    listings.set(dir, { at, entries: [], err: code === "ENOENT" ? "not there" : "can't be read" })
  }
}

/** The tree's visible rows. With a filter: files whose name matches, in the folders read so far, and the folders above them. */
function rows(): Row[] {
  const out: Row[] = []
  const q = state.filter.toLowerCase()
  if (state.recent) return newest.files.map((f) => ({ key: f.path, path: f.path, name: basename(f.path), depth: 0, dir: false, open: false, note: age(f.mtimeMs) }))
    .filter((r) => r.name.toLowerCase().includes(q))
  const folder = (root: number, path: string, name: string, depth: number) => {
    const key = keyOf(root, path)
    if (expanded.has(key) && !listings.has(path)) list(path)
    const l = listings.get(path)
    const row: Row = { key, path, name, depth, dir: true, open: q ? !!l : expanded.has(key), note: l?.err ?? "" }
    const at = out.push(row)
    if (row.open) for (const e of l?.entries ?? []) {
      const p = join(path, e.name)
      if (e.dir) folder(root, p, e.name, depth + 1)
      else if (!q || e.name.toLowerCase().includes(q)) out.push({ key: keyOf(root, p), path: p, name: e.name, depth: depth + 1, dir: false, open: false, note: "" })
    }
    if (!q || out.length > at) return
    row.open = false
    if (depth > 0 && !name.toLowerCase().includes(q)) out.pop()
  }
  ROOTS.forEach((r, i) => folder(i, r, ROOTS.length > 1 ? tilde(r) : basename(r) || r, 0))
  return out
}

// ── newest files ─────────────────────────────────────────────────────────────────────────
let newest = { at: 0, files: [] as RecentFile[] }
function readNewest() {
  const files = recentFiles(ROOTS, { ignore: CFG.ignore, extensions: [...MARKDOWN, ...HTML] })
  newest = { at: Date.now(), files }
}

/** Switch the left pane between the tree and the newest files. Each keeps its own cursor; the open file wins over it. */
function showRecent(on: boolean) {
  Object.assign(state, { recent: on, cur: state.other, other: state.cur, idx: 0, treeTop: 0, follow: true, filter: "", typing: false })
  if (on) readNewest()
  const open = state.doc?.path
  if (!open) return
  if (!on) reveal(open)
  else if (newest.files.some((f) => f.path === open)) state.cur = open
}

/** Expand the folders above a file and put the cursor on it. */
function reveal(file: string) {
  const root = ROOTS.findIndex((r) => file.startsWith(r.endsWith(sep) ? r : r + sep))
  if (root < 0) return
  let dir = ROOTS[root]!
  for (const part of ["", ...relative(dir, dirname(file)).split(sep)]) {
    dir = join(dir, part)
    expanded.add(keyOf(root, dir))
    list(dir)
  }
  state.cur = keyOf(root, file)
  state.follow = true
}

// ── the open file ────────────────────────────────────────────────────────────────────────
type Doc = {
  path: string; kind: "markdown" | "html" | "code" | "text"; raw: boolean; offset: number
  /** What the file looked like at the last read; "" before the first one. */
  sig: string; version: number; at: number; seen: boolean
  source: string; front: string[]
  /** The markdown to render: the source without its frontmatter, or an HTML page as markdown. */
  body: string; count: number
  /** Why the file isn't shown, in one line. */
  say: string
}

function openFile(path: string) {
  if (state.doc?.path === path) return
  const ext = extname(path).toLowerCase()
  const kind = MARKDOWN.has(ext) ? "markdown" : HTML.has(ext) ? "html" : CODE.has(ext) || CODE_NAMES.has(basename(path)) ? "code" : "text"
  state.doc = { path, kind, raw: false, offset: 0, sig: "", version: 0, at: 0, seen: false, source: "", front: [], body: "", count: 0, say: "" }
  load(state.doc)
}

const size = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`)

/** Read the file again if it changed. It is looked up by path each time, so a replaced file is just a changed one. */
function load(d: Doc) {
  const st = stat(d.path)
  const sig = st ? `${st.mtimeMs}:${st.size}:${st.ino}` : "gone"
  if (sig === d.sig) return
  const name = basename(d.path)
  Object.assign(d, { sig, version: d.version + 1, at: st?.mtimeMs ?? 0, source: "", front: [], body: "", count: 0, say: "" })
  if (!st) { d.say = d.seen ? `${name} was deleted. It shows here again if it comes back.` : `There is no ${name} here yet. It shows when it appears.`; return }
  d.seen = true
  if (!st.isFile()) { d.say = `${name} isn't a regular file, so it isn't shown.`; return }
  if (st.size > MAX) { d.say = `${name} is ${size(st.size)}. Files over 2 MB aren't shown.`; return }
  let bytes: Buffer
  try { bytes = readFileSync(d.path) } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    d.say = `${name} can't be read (${code}).`
    if (code === "ENOENT") d.sig = "" // replaced between the two calls: look again on the next check
    return
  }
  if (bytes.includes(0)) { d.say = `${name} has binary content (${size(st.size)}), so it isn't shown.`; return }
  d.source = bytes.toString("utf8").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n")
  d.count = d.source ? d.source.replace(/\n$/, "").split("\n").length : 0
  d.body = d.kind === "html" ? htmlToMarkdown(d.source) : d.source
  // Frontmatter starts with a `key:` line (after any comments): a page may also open with a --- rule.
  const fm = d.kind === "markdown" ? d.source.match(/^---[ \t]*\n(?=(?:#[^\n]*\n)*[\w"'.-]+:(?:[ \t]|\n))([\s\S]*?)\n---[ \t]*(?:\n|$)/) : null
  if (fm) { d.front = fm[1]!.split("\n").filter((l) => l.trim()); d.body = d.source.slice(fm[0].length) }
}

// ── laying a file out ────────────────────────────────────────────────────────────────────
const MD_THEME: Theme = { ...defaultTheme, primary: { fg: hex(C.accent), bold: true }, heading: { fg: "#ffffff", bold: true }, muted: { fg: hex(C.faint) }, code: { fg: hex(C.code) }, link: { fg: hex(C.accent), underline: true } }
const CODE_THEME: Theme = { ...MD_THEME, code: { fg: hex(C.text) } }

/** createMarkdown's rows on this view's background: it leaves plain text and padding in the terminal's default colours. */
function render(frame: Frame, theme: Theme, source: string, w: number): Line[] {
  const style = (i: StyleInput) => frame.styles.style({ ...i, fg: i.fg ?? hex(C.text), bg: i.bg ?? hex(C.bg) })
  const plain = style({})
  return createMarkdown({ ...frame.styles, style }, theme).lines(source, w).map((row) => row.map((s) => (s.style === 0 ? { text: s.text, style: plain } : s)))
}

let laid = { key: "", lines: [] as Line[] }
function layout(frame: Frame, d: Doc, w: number): Line[] {
  const key = [d.path, d.version, d.raw, w].join("\0")
  if (laid.key !== key) laid = { key, lines: lay(frame, d, w) }
  return laid.lines
}

function lay(frame: Frame, d: Doc, w: number): Line[] {
  const s = (fg: number) => frame.styles.style({ fg: hex(fg), bg: hex(C.bg) })
  const note = (t: string): Line => [{ text: truncate(t, w), style: s(C.faint) }]
  if (d.say) return wrap(d.say, w).map((t) => [{ text: t, style: s(C.sub) }])
  if (!d.source.trim()) return [note("(empty file)")]
  const plain = (source: string): Line[] => plainRows(source, w).map((t) => [{ text: t, style: s(C.text) }])
  if (d.raw || d.kind === "text") return plain(d.source)
  if (d.kind === "code") return codeRows(frame, d.source, w, s(C.faint))
  if (!d.body.trim()) return [note(d.kind === "html" ? "This page has no text of its own: o opens it, r shows its source." : "(only frontmatter: r shows it)")]
  // Without the renderer nothing takes out the backslashes htmlToMarkdown wrote.
  const long = (md: string) => plain(d.kind === "html" ? md.replace(/\\([!-/:-@[-`{-~]|$)/gm, "$1") : md)
  const more = d.front.length - FRONT
  const front = d.front.slice(0, FRONT).map(note)
  if (more > 0) front.push(note(`… ${more} more line${more === 1 ? "" : "s"} (r shows them)`))
  if (front.length) front.push([])
  return front.concat(markdownRows(d.body, (md) => render(frame, MD_THEME, md, w), long))
}

const bare = (l: string) => l.replace(/^(?: {0,3}>)+ ?/, "") // a quote's line without its marks
const HEADING = /^ {0,3}#{1,6}\s/
const ITEM_OR_RULE = /^\s*(?:[-*+]|\d{1,9}[.)])(?:\s|$)|^ {0,3}([-*_])(?:\s*\1){2,}\s*$/
const FENCE = /^(?:[\s>]|[-*+] |\d{1,9}[.)] )*(`{3,}|~{3,})/

/** Where the block that starts at line `i` ends, and whether it has a paragraph too long for the renderer. */
function blockAt(lines: string[], i: number): { end: number; long: boolean } {
  const at = lines[i]!, fence = at.match(FENCE)?.[1]
  let end = i + 1
  if (fence) {
    while (end < lines.length && !lines[end]!.replace(/^[\s>]+/, "").startsWith(fence)) end++
    return { end: end + 1, long: false }
  }
  if (at.includes("|") && /^[\s|:-]*-[\s|:-]*$/.test(lines[end] ?? "")) { // a table: each row by itself
    while (lines[end]?.includes("|")) end++
    return { end, long: lines.slice(i, end).some((l) => l.length > LONG) }
  }
  let size = at.length
  const quoted = bare(at) !== at
  if (!HEADING.test(bare(at))) for (; end < lines.length; end++) {
    const l = lines[end]!, b = bare(l)
    if (!b.trim() || HEADING.test(b) || ITEM_OR_RULE.test(b) || FENCE.test(b) || (b !== l && !quoted)) break
    size += l.length + 1
  }
  return { end, long: size > LONG }
}

/** Markdown laid out by `render`, except its paragraphs over LONG characters, which go to `long`. */
function markdownRows(source: string, render: (md: string) => Line[], long: (md: string) => Line[]): Line[] {
  if (source.length <= LONG) return render(source)
  const lines = source.split("\n")
  let out: Line[] = [], from = 0
  const add = (to: number, draw: (md: string) => Line[]) => {
    const part = lines.slice(from, to).join("\n")
    if (part.trim()) out = out.concat(out.length ? [[]] : [], draw(part))
    from = to
  }
  for (let i = 0; i < lines.length;) {
    if (!lines[i]!.trim()) { i++; continue }
    const block = blockAt(lines, i)
    if (block.long) { add(i, render); add(block.end, long) }
    i = block.end
  }
  add(lines.length, render)
  return out
}

/** Text as it is: a line that fits is untouched, a longer one wraps under its own indent. */
function plainRows(source: string, w: number): string[] {
  return source.replace(/\n$/, "").split("\n").flatMap((l0) => {
    const l = l0.replace(/\t/g, "  ")
    if (widthOf(l) <= w) return [l]
    const indent = l.match(/^ */)![0].slice(0, Math.floor(w / 2))
    return wrap(l.trimStart(), w - indent.length).map((x) => indent + x)
  })
}

/** Code as one fenced block, with a line number on the first row of each source line. */
function codeRows(frame: Frame, source: string, w: number, dim: number): Line[] {
  const src = source.replace(/\n$/, "").replace(/\t/g, "  ").split("\n")
  const digits = String(src.length).length
  // A fence longer than any run of backticks in the file, so nothing inside closes it.
  const fence = "`".repeat(Math.max(3, ...(source.match(/`{3,}/g) ?? []).map((r) => r.length + 1).slice(0, 10_000)))
  let line = 0, left = src[0]!.length, first = true
  // The block's own two-column indent becomes the space after the number.
  return render(frame, CODE_THEME, `${fence}\n${src.join("\n")}\n${fence}`, w - digits).map((row) => {
    const out: Line = [{ text: (first ? String(line + 1) : "").padStart(digits), style: dim }, ...row]
    left -= row.slice(1).reduce((n, x) => n + x.text.length, 0)
    first = left <= 0
    if (first) left = src[++line]?.length ?? 0
    return out
  })
}

// ── drawing ──────────────────────────────────────────────────────────────────────────────
const NONE: Rect = { x: 0, y: 0, columns: 0, rows: 0 }
const state = {
  doc: undefined as Doc | undefined, focus: "tree" as "tree" | "reader", narrow: false,
  /** The row the cursor is on, by key, so rows that come and go above it don't move it; and its last index. */
  cur: keyOf(0, ROOTS[0]!), idx: 0, treeTop: 0, follow: true,
  /** The left pane shows the newest files, not the tree; `other` is the cursor of the one not shown. */
  recent: false, other: "",
  filter: "", typing: false, help: false, helpTop: 0, flash: "", flashAt: 0,
  tree: NONE, body: NONE, total: 0,
}

function age(ms: number) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000))
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`
}
/** The end of a path: the file name matters more than where it starts. */
function pathTail(p: string, w: number) {
  if (widthOf(p) <= w) return p
  const parts = p.split(sep)
  while (parts.length > 1 && widthOf("…/" + parts.join(sep)) > w) parts.shift()
  return truncate("…/" + parts.join(sep), w)
}

function view(frame: Frame) {
  const W = frame.rect.columns
  const s = (fg: number, bg: number = C.bg, extra: StyleInput = {}) => frame.styles.style({ fg: hex(fg), bg: hex(bg), ...extra })
  paint(frame, frame.rect, s(C.text))
  const [head, rule, main, foot] = split(frame.rect, "rows", [1, 1, -1, 1])
  const d = state.doc
  state.narrow = W < NARROW

  // Header.
  const x = text(frame, 1, head.y, " FILES ", s(C.bg, C.badge, { bold: true })) + 1
  const facts = d && !d.say ? `${d.raw && d.kind !== "text" ? "raw · " : ""}${d.count} line${d.count === 1 ? "" : "s"} · changed ${age(d.at)} ago` : ""
  // That a page is shown as text matters more than the facts: without room for both, it stays.
  const page = d?.kind === "html" && !d.raw && !d.say
  const info = !page ? facts : [`shown as text, o opens the page · ${facts}`, "shown as text, o opens the page", "as text · o: page"].find((t) => W - x - t.length >= 24) ?? ""
  const title = d ? tilde(d.path) : ROOTS.length > 1 ? `${ROOTS.length} folders` : tilde(ROOTS[0]!)
  const end = text(frame, x, head.y, pathTail(title, Math.max(8, W - x - (W > 60 || page ? info.length + 3 : 1))), s(C.text, C.bg, { bold: true }))
  if (end + info.length + 2 < W) text(frame, W - info.length - 1, head.y, info, s(C.faint))
  text(frame, 0, rule.y, "─".repeat(W), s(C.rule))

  if (state.narrow) {
    state.tree = state.focus === "tree" ? main : NONE
    state.body = state.focus === "reader" ? main : NONE
  } else {
    const [tree, line, body] = split(main, "columns", [clamp(Math.round(W * 0.26), 24, 44), 1, -1])
    state.tree = tree; state.body = body
    for (let y = line.y; y < line.y + line.rows; y++) text(frame, line.x, y, "│", s(state.focus === "reader" ? C.accent : C.rule))
  }
  if (state.tree.rows) drawTree(frame, s)
  if (state.body.rows) drawReader(frame, s)
  if (state.help) return drawHelp(frame, main, foot.y, s)

  // Footer: the keys of the pane with the focus, then a message or the place in the file.
  const other = state.recent ? "t tree" : "t newest"
  const keys = state.typing ? [state.recent ? "file name, in this list" : "file name, in the folders opened so far", "↑↓ move", "⏎ open", "esc clears"]
    : state.focus === "tree" ? ["↑↓ move", "⏎ open", ...(state.recent ? [] : ["← collapse"]), "/ filter", ...(state.filter ? ["esc clears it"] : []), other, "⇥ reader", "v move", "q close", "? keys"]
    : ["↑↓ space scroll", "g G ends", ...(d && d.kind !== "text" ? [`r ${d.raw ? "rendered" : "raw"}`] : []),
      ...(d ? [`o ${d.kind === "html" ? "browser" : "its app"}`, "e edit", "y copy path"] : []), `⇥ ${state.recent ? "list" : "tree"}`, other, "v move", "q close", "? keys"]
  const top = Math.min(d?.offset ?? 0, maxTop())
  const place = state.flash || (d && !d.say && state.body.rows && state.total > state.body.rows ? `${top + 1}–${Math.min(state.total, top + state.body.rows)} of ${state.total}` : "")
  // What doesn't fit goes, the last key (? lists them all) staying.
  const room = Math.max(0, W - widthOf(place) - 4)
  while (keys.length > 2 && widthOf(keys.join(" · ")) > room) keys.splice(-2, 1)
  text(frame, 1, foot.y, truncate(keys.join(" · "), room), s(C.faint))
  if (place) text(frame, Math.max(1, W - widthOf(place) - 1), foot.y, place, s(state.flash ? C.accent : C.faint, C.bg, { bold: !!state.flash }))
}
type Style = (fg: number, bg?: number, extra?: StyleInput) => number

function drawTree(frame: Frame, s: Style) {
  const all = rows()
  cursor(all)
  if (state.typing || state.filter) {
    const n = all.filter((r) => !r.dir).length
    const t = state.tree
    const x = text(frame, t.x + 1, t.y, truncate(`/${state.filter}${state.typing ? "▏" : ""}`, t.columns - 14), s(C.accent, C.bg, { bold: true }))
    text(frame, x + 1, t.y, `${n} file${n === 1 ? "" : "s"}`, s(C.faint), t)
    state.tree = { ...t, y: t.y + 1, rows: t.rows - 1 }
  }
  const t = state.tree
  if (state.follow) state.treeTop = scrollIntoView(state.treeTop, state.idx, t.rows, all.length)
  state.follow = false
  state.treeTop = clamp(state.treeTop, 0, Math.max(0, all.length - t.rows))
  if (state.recent && !newest.files.length) wrap("No markdown or HTML files in these folders yet.", t.columns - 2).forEach((l, i) => text(frame, t.x + 1, t.y + i, l, s(C.faint), t))
  all.slice(state.treeTop, state.treeTop + t.rows).forEach((r, i) => {
    const y = t.y + i
    const on = state.treeTop + i === state.idx
    const bg = on ? (state.focus === "tree" ? C.sel : C.card) : C.bg
    if (on) paint(frame, { x: t.x, y, columns: t.columns, rows: 1 }, s(C.text, bg))
    const isOpen = !r.dir && r.path === state.doc?.path
    const x = text(frame, t.x + 1 + r.depth * 2, y, r.dir ? (r.open ? "▾ " : "▸ ") : isOpen ? "● " : "  ", s(isOpen ? C.badge : C.faint, bg), t)
    if (state.recent) { // name, folder, age at the right edge; where there is room, a long name leaves some for the folder
      const end = t.x + t.columns - 1 - r.note.length, room = end - x - 1, dir = tilde(dirname(r.path))
      const nx = text(frame, x, y, truncate(r.name, Math.max(1, room > 30 ? room - 11 : room)), s(isOpen ? C.badge : on ? C.text : C.sub, bg, { bold: isOpen || (on && state.focus === "tree") }), t)
      if (end - nx > 5) text(frame, nx + 1, y, pathTail(dir, end - nx - 2), s(C.faint, bg), t)
      text(frame, end, y, r.note, s(C.faint, bg), t)
      return
    }
    const w = Math.max(1, t.x + t.columns - x - 1 - (r.note ? r.note.length + 1 : 0))
    const nx = text(frame, x, y, (r.depth ? truncate : pathTail)(r.name, w), s(isOpen ? C.badge : r.dir ? C.accent : on ? C.text : C.sub, bg, { bold: isOpen || (on && state.focus === "tree") }), t)
    if (r.note) text(frame, nx + 1, y, r.note, s(C.faint, bg), t)
  })
}

function drawReader(frame: Frame, s: Style) {
  const b = state.body
  const area = { x: b.x + 2, y: b.y, columns: Math.max(1, b.columns - 4), rows: b.rows }
  if (!state.doc) {
    state.total = 0
    text(frame, area.x, area.y, truncate("Pick a file on the left: ↑↓ then ⏎.", area.columns), s(C.faint))
    return
  }
  const lines = layout(frame, state.doc, area.columns)
  state.total = lines.length
  // The offset itself is left alone: a file caught half-written, or gone for a moment, comes back where you were.
  drawLines(frame, area, lines, Math.min(state.doc.offset, maxTop()))
}
const maxTop = () => Math.max(0, state.total - state.body.rows)

const KEYS: [string, string][] = [
  ["⇥", "switch between the tree and the reader (in a narrow pane: which one shows)"],
  ["↑↓ / j k", "tree: move · reader: scroll"],
  ["⏎", "open the file and go to the reader; expand or collapse a folder"],
  ["→", "open the file and stay in the tree; expand a folder"],
  ["←", "collapse the folder, or go up to it"],
  ["/", "filter by file name in the folders opened so far (esc clears it)"],
  ["PgUp PgDn", "scroll the reader a page; space is a page down"],
  ["g G", "start and end of the file"],
  ["r", "rendered or raw (a web page: its text or its source)"],
  ["o", "open the file in its own app: a web page in the browser"],
  ["e", "edit the file in your editor (files.editor, $VISUAL or $EDITOR), in a new pane"],
  ["t", "the tree, or the newest markdown and HTML files in its folders"],
  ["y", "copy the open file's path"],
  ["click / wheel", "select and open; scroll the pane under the pointer"],
  ["v", "move this view: right → below → left → above → tab (remembered)"],
  ["q", "close this view"],
]

function drawHelp(frame: Frame, main: Rect, footY: number, s: Style) {
  const bw = Math.min(main.columns - 4, 76)
  const list = KEYS.flatMap(([k, what]) => wrap(what, Math.max(10, bw - 18)).map((t, i) => ({ k: i ? "" : k, t })))
  const box = { x: main.x + 2, y: main.y + 1, columns: bw, rows: Math.min(main.rows - 2, list.length + 2) }
  paint(frame, box, s(C.text, C.sel))
  const fit = Math.max(0, box.rows - 2)
  state.helpTop = clamp(state.helpTop, 0, Math.max(0, list.length - fit))
  list.slice(state.helpTop, state.helpTop + fit).forEach((r, i) => {
    text(frame, box.x + 2, box.y + 1 + i, r.k.padEnd(14), s(C.accent, C.sel, { bold: true }))
    text(frame, box.x + 16, box.y + 1 + i, truncate(r.t, box.columns - 18), s(C.text, C.sel))
  })
  text(frame, 1, footY, list.length > fit ? `↑↓ scroll (${state.helpTop + 1}–${state.helpTop + fit} of ${list.length}) · any other key closes` : "any key closes", s(C.faint))
}

// ── keys ─────────────────────────────────────────────────────────────────────────────────
function flash(m: string) { state.flash = m; state.flashAt = Date.now(); app.redraw() }

/** Put text on the clipboard (macOS, Wayland or X), else ask the terminal to. */
function copyText(t: string, frame: Frame) {
  for (const [cmd, args] of [["pbcopy", []], ["/usr/bin/pbcopy", []], ["wl-copy", []], ["xclip", ["-selection", "clipboard"]]] as [string, string[]][]) {
    try { execFileSync(cmd, args, { input: t, stdio: ["pipe", "ignore", "ignore"], timeout: 5000 }); return } catch {}
  }
  frame.copy(t)
}

let rexBin = process.env.REX_BIN ?? ""
/** Run rex without stopping the view; `done` gets "" or the first line of what went wrong. */
function rex(args: string[], done: (err: string) => void) {
  // As in place.ts: a view opened by a ctrl+b key may not have rex on its PATH.
  if (!rexBin) try { rexBin = execFileSync("/bin/sh", ["-lc", "command -v rex"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() } catch {}
  execFile(rexBin ||= "rex", args, (e, _, err) => done(e ? (err.trim() || e.message).split("\n")[0]! : ""))
}

/** o: the open file in its own app, on the computer the Rex app runs on. */
function openOutside() {
  const file = state.doc?.path
  if (!file) return flash("no file is open")
  rex(["open", file], (err) => flash(err ? `couldn't open it: ${err}` : `opened ${basename(file)}`))
}

/** The editor's command as words, with the file's path in it; empty when no editor is set. */
function editorWords(file: string): string[] {
  const cmd = [CFG.editor, process.env.VISUAL, process.env.EDITOR].map((c) => String(c ?? "").trim()).find(Boolean) ?? ""
  // Split here, not by a shell, so nothing in a path needs quoting. Quotes hold words together; ~/ is the home folder.
  const words = (cmd.match(/(?:[^\s"']|"[^"]*"|'[^']*')+/g) ?? []).map((a) => a.replace(/"([^"]*)"|'([^']*)'/g, "$1$2").replace(/^~(?=\/)/, HOME))
  if (words.length && !cmd.includes("{file}")) words.push("{file}")
  return words.map((a) => a.replaceAll("{file}", () => file))
}

/** e: the open file in your editor, in a pane under this one that closes with it. */
function edit() {
  if (!state.doc) return flash("no file is open")
  const words = editorWords(state.doc.path), pane = process.env.REX_BLOCK
  if (!words.length) return flash("no editor: set files.editor in config.json (or $VISUAL, $EDITOR)")
  if (!pane) return flash("not running inside Rex")
  rex(["split", "-b", pane, "--split=below", "--ratio", "60", "--", ...words], (err) => { if (err) flash(`couldn't open the editor: ${err}`) })
}

/** Where the cursor is in the rows: on its row, or where that row was when it is gone. */
function cursor(all: Row[]): number {
  const i = all.findIndex((r) => r.key === state.cur)
  state.idx = i >= 0 ? i : clamp(state.idx, 0, Math.max(0, all.length - 1))
  if (i < 0 && all[state.idx]) state.cur = all[state.idx]!.key
  return state.idx
}
function moveTo(i: number, all: Row[]) {
  const r = all[clamp(i, 0, all.length - 1)]
  if (r) { state.cur = r.key; state.follow = true }
}
const step = (n: number) => { const all = rows(); moveTo(cursor(all) + n, all) }
const selected = () => { const all = rows(); return all[cursor(all)] }
const scrollTo = (n: number) => { if (state.doc && !state.doc.say) state.doc.offset = clamp(n, 0, maxTop()) }
const scrollBy = (n: number) => scrollTo(Math.min(state.doc?.offset ?? 0, maxTop()) + n)

/** ⏎, → or a click on a row: read or fold a folder, open a file. */
function activate(r: Row | undefined, how: "enter" | "right" | "click") {
  if (!r) return
  if (r.dir) {
    if (expanded.has(r.key) && !state.filter) { if (how !== "right") expanded.delete(r.key) }
    else { expanded.add(r.key); list(r.path) }
    return
  }
  openFile(r.path)
  state.typing = false
  if (how === "enter" || state.narrow) state.focus = "reader"
}

/** ←: fold the folder the cursor is on, else go to the folder above. */
function collapse() {
  const all = rows(), at = cursor(all), r = all[at]
  if (!r) return
  if (r.dir && r.open && !state.filter) { expanded.delete(r.key); return }
  for (let i = at - 1; i >= 0; i--) if (all[i]!.depth < r.depth) return moveTo(i, all)
}

/** While typing, the first matching file is the selected one. */
function setFilter(f: string) {
  state.filter = f
  state.treeTop = 0
  const all = rows()
  if (f) moveTo(Math.max(0, all.findIndex((r) => !r.dir)), all)
  state.follow = true
}
function clearFilter() { state.filter = ""; state.typing = false; state.follow = true; if (state.doc && !state.recent) reveal(state.doc.path) }

const inside = (r: Rect, x: number, y: number) => x >= r.x && x < r.x + r.columns && y >= r.y && y < r.y + r.rows
function mouse(m: NonNullable<Key["mouse"]>): boolean {
  const turn = m.action === "scroll-up" ? -3 : m.action === "scroll-down" ? 3 : 0
  if (turn) {
    if (inside(state.body, m.x, m.y)) scrollBy(turn)
    else if (inside(state.tree, m.x, m.y)) state.treeTop += turn // clamped when drawn; the cursor stays where it is
    else return false
    return true
  }
  if (m.action !== "press" || m.button !== "left") return false
  if (inside(state.body, m.x, m.y)) { state.focus = "reader"; state.typing = false; return true }
  if (!inside(state.tree, m.x, m.y)) return false
  state.focus = "tree"
  const all = rows(), i = state.treeTop + m.y - state.tree.y
  if (!all[i]) return true
  moveTo(i, all)
  activate(all[i], "click")
  return true
}

// Everything is read before the first frame is drawn.
ROOTS.forEach((r, i) => { expanded.add(keyOf(i, r)); list(r) })
const first = opt("--open")[0] ?? (TARGET && !isDir(TARGET) ? TARGET : "")
if (first) { openFile(expand(first)); reveal(expand(first)); state.focus = "reader" }
if (argv().includes("--recent")) showRecent(true)

const app = runApp({
  view,
  mouse: { motion: false },
  keys: (key, frame) => {
    const is = (k: string) => matchesShortcut(key, k)
    const ch = key.name === "char" && !key.ctrl && !key.alt ? key.text : ""
    if (state.help) {
      const wheel = key.mouse?.action
      if (is("down") || ch === "j" || wheel === "scroll-down") state.helpTop++
      else if (is("up") || ch === "k" || wheel === "scroll-up") state.helpTop--
      else if (key.name === "mouse" && wheel !== "press") return false
      else { state.help = false; state.helpTop = 0 }
      return true
    }
    if (key.mouse) return mouse(key.mouse)
    if (state.typing) {
      if (is("escape")) clearFilter()
      else if (is("enter")) { activate(selected(), "enter"); state.typing = false }
      else if (is("up")) step(-1)
      else if (is("down")) step(1)
      else if (is("tab")) state.typing = false
      else if (is("backspace")) setFilter([...state.filter].slice(0, -1).join(""))
      else if (ch || key.name === "paste") setFilter(state.filter + (ch || key.text.replace(/\s*\n[\s\S]*$/, "")))
      else return false
      return true
    }
    if (is("tab") || is("shift+tab")) { state.focus = state.focus === "tree" ? "reader" : "tree"; return true }
    if (ch === "?") { state.help = true; return true }
    if (ch === "q") { app.exit(0); return true }
    if (ch === "v") {
      // The new copy starts in another folder: name the root and the open file in full.
      const args = [...(FROM_CONFIG ? [] : [ROOTS[0]!]), ...(state.recent ? ["--recent"] : []), ...(state.doc ? ["--open", state.doc.path] : [])]
      flash(moveSelf("files", args, () => app.exit(0)))
      return true
    }
    if (ch === "/") { state.focus = "tree"; state.typing = true; state.follow = true; return true }
    if (is("escape")) {
      if (state.filter) clearFilter()
      else if (state.focus === "reader") state.focus = "tree"
      else return false
      return true
    }
    if (ch === "y") {
      if (state.doc) { copyText(state.doc.path, frame); flash("path copied") } else flash("no file is open")
      return true
    }
    if (ch === "o") { openOutside(); return true }
    if (ch === "e") { edit(); return true }
    if (ch === "t") { showRecent(!state.recent); state.focus = "tree"; return true }
    if (ch === "r") {
      if (state.doc && state.doc.kind !== "text") { state.doc.raw = !state.doc.raw; state.doc.offset = 0 } else flash(state.doc ? "this file has no rendered form" : "no file is open")
      return true
    }
    if (state.focus === "tree") {
      if (is("up") || ch === "k") step(-1)
      else if (is("down") || ch === "j") step(1)
      else if (is("enter")) activate(selected(), "enter")
      else if (is("right")) activate(selected(), "right")
      else if (is("left")) collapse()
      else return false
      return true
    }
    const page = Math.max(1, state.body.rows - 2)
    if (is("up") || ch === "k") scrollBy(-1)
    else if (is("down") || ch === "j") scrollBy(1)
    else if (is("pageup")) scrollBy(-page)
    else if (is("pagedown") || ch === " ") scrollBy(page)
    else if (ch === "g" || is("home")) scrollTo(0)
    else if (ch === "G" || is("end")) scrollTo(maxTop())
    else return false
    return true
  },
})


setInterval(() => {
  if (state.doc) load(state.doc)
  if (state.recent && state.tree.rows && Date.now() - newest.at >= RECENT_EVERY) readNewest()
  for (const dir of listings.keys()) {
    list(dir)
    // A folder that went away is forgotten, unless it is one of the roots.
    if (listings.get(dir)!.at < 0 && !ROOTS.includes(dir)) listings.delete(dir)
  }
  if (state.flash && Date.now() - state.flashAt > 4000) state.flash = ""
  app.redraw()
}, 1000)
