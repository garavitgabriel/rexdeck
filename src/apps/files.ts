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
// Right: the open file. Markdown is rendered; HTML is shown as text; code gets colours and line numbers; other
// text is shown as it is. o opens the file in its own app (HTML in the browser), e in your editor in a new pane.
// l and h list a page's links and headings; Backspace goes back to the file before. Your own keys come from
// config.json → files.commands: a shell command on the open file, or text for a Claude session you pick.
// The open file is checked once a second by path (time, size, inode), so a save that replaces the file
// is seen too. `--open FILE` is what v passes to the copy it starts, so the same file is open there.

import { execFile, execFileSync, spawn } from "node:child_process"
import { readFileSync, readdirSync, statSync } from "node:fs"
import { basename, dirname, extname, join, relative, sep } from "node:path"
import { stripVTControlCharacters } from "node:util"
import { clusterAt, clusterEnd, clusterWidth, createMarkdown, defaultTheme, drawLines, matchesShortcut, paint, runApp, scrollIntoView, split, text, truncate, widthOf, wrap, type Frame, type Key, type Line, type Rect, type StyleInput, type Theme } from "tui"
import { FILES_KEYS, HOME, argv, expand, loadConfig, opt, type FileCommand } from "../config.ts"
import { highlight, langOf, type Kind } from "../highlight.ts"
import { htmlToMarkdown } from "../html-md.ts"
import { anchorOf, headings, links, type Heading, type Link } from "../md-outline.ts"
import { moveSelf, paneCwd } from "../place.ts"
import { recentFiles, type RecentFile } from "../recent.ts"

// tui reads a plain number as a 256-palette index; truecolor must be "#rrggbb".
const hex = (n: number) => `#${n.toString(16).padStart(6, "0")}` as `#${string}`
const C = { bg: 0x0b0d10, card: 0x14171c, sel: 0x1c2633, text: 0xeceff4, sub: 0x9aa3ae, faint: 0x5b6470, rule: 0x232830, accent: 0x7cc4ff, badge: 0xb18cff, code: 0xffcf70 }
const SYNTAX: Record<Kind, number> = { plain: C.text, keyword: C.badge, string: 0x8fd6a0, comment: 0x7a8594, number: C.code, key: C.accent, punct: C.sub }

const CFG = loadConfig().files
/** Your own keys: the usable entries of files.commands. `rexdeck doctor` names the others. */
const OWN = new Map(Object.entries(CFG.commands ?? {}).filter(([k, c]) => [...k].length === 1 && !FILES_KEYS.includes(k) && c && typeof c === "object"))
const labelOf = (k: string, c: FileCommand) => String(c.label ?? k)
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
  /** Lines of the source before the body. A "line" below is a source line, or in an HTML page a line of its body. */
  skip: number
  outline?: { heads: Heading[]; links: Link[] }
  /** Asked for since the last frame: the line to go to (-1: none), and how many headings on (+) or back (-). */
  jump: number; step: number
  /** The line last jumped to, marked in the margin until you scroll; -1 for none. */
  mark: number
  /** Why the file isn't shown, in one line. */
  say: string
}

/** Open a file, remembering the one it replaces for Backspace. */
function openFile(path: string, remember = true): Doc {
  const was = state.doc
  if (was?.path === path) return was
  if (was && remember) state.back = [...state.back.slice(-99), { path: was.path, raw: was.raw, offset: was.offset }]
  const ext = extname(path).toLowerCase()
  const kind = MARKDOWN.has(ext) ? "markdown" : HTML.has(ext) ? "html" : CODE.has(ext) || CODE_NAMES.has(basename(path)) ? "code" : "text"
  const d: Doc = { path, kind, raw: false, offset: 0, sig: "", version: 0, at: 0, seen: false, source: "", front: [], body: "", count: 0, skip: 0, jump: -1, step: 0, mark: -1, say: "" }
  load(d)
  return state.doc = d
}

/** Backspace: the file that was open before this one, where it was left. */
function goBack() {
  const was = state.back.pop()
  if (!was) return flash("no file was open before this one")
  Object.assign(openFile(was.path, false), { raw: was.raw, offset: was.offset })
  showOpen()
}

/** Go to the reader, with the left pane's cursor on the open file. */
function showOpen() {
  state.focus = "reader"
  if (!state.doc) return
  if (!state.recent) reveal(state.doc.path)
  else if (newest.files.some((f) => f.path === state.doc!.path)) { state.cur = state.doc.path; state.follow = true }
}

/** The page's headings and links. Only markdown and HTML pages have them. */
function outline(d: Doc) {
  if (d.outline) return d.outline
  const page = d.kind === "markdown" || d.kind === "html"
  // The empty line on top keeps a page that opens with a --- rule from being read as frontmatter.
  const at = <T extends { line: number }>(all: T[]) => all.map((x) => ({ ...x, line: x.line - 1 + d.skip }))
  return d.outline = { heads: page ? at(headings("\n" + d.body)) : [], links: page ? at(links("\n" + d.body, d.path)) : [] }
}

/** The line an anchor stands for; -1 when the file has no such place. */
function anchorLine(d: Doc, anchor: string): number {
  const heads = outline(d).heads
  if (d.kind === "code" || d.kind === "text") { const n = Number(anchor.match(/^L(\d+)/)?.[1]); return n >= 1 && n <= d.count ? n - 1 : -1 }
  const used = new Map<string, number>(), slugs = heads.map((h) => {
    const slug = anchorOf(h.text), n = used.get(slug) ?? 0
    used.set(slug, n + 1)
    return n ? `${slug}-${n}` : slug
  })
  let i = slugs.indexOf(anchor)
  if (i < 0) i = slugs.indexOf(anchorOf(anchor)) // [[page#A heading]] names it as it is written
  if (i < 0 && d.kind === "html") {
    // A page's own id says where to go: the heading that has it, or the first one after it.
    const id = [...d.source.matchAll(/<[a-z][^<>]*?\s(?:id|name)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)].find((m) => (m[1] ?? m[2] ?? m[3]) === anchor)
    const head = id && d.source.slice(id.index).match(/<h([1-6])\b[\s\S]*?<\/h\1\s*>/i)?.[0]
    const name = head && headings(htmlToMarkdown(head))[0]?.text
    if (name) i = heads.findIndex((h) => h.text === name)
  }
  return i >= 0 ? heads[i]!.line : anchor === "" || anchor === "top" ? 0 : -1
}

function goToAnchor(d: Doc, anchor: string) {
  const line = anchorLine(d, anchor)
  if (line < 0) return flash(`${basename(d.path)} has no heading "#${anchor}"`)
  goToLine(d, line)
}
function goToLine(d: Doc, line: number) {
  if (d.kind === "html") d.raw = false // its lines are the rendered page's
  d.jump = line
}

const size = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`)

/** Read the file again if it changed. It is looked up by path each time, so a replaced file is just a changed one. */
function load(d: Doc) {
  const st = stat(d.path)
  const sig = st ? `${st.mtimeMs}:${st.size}:${st.ino}` : "gone"
  if (sig === d.sig) return
  const name = basename(d.path)
  Object.assign(d, { sig, version: d.version + 1, at: st?.mtimeMs ?? 0, source: "", front: [], body: "", count: 0, skip: 0, outline: undefined, mark: -1, say: "" })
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
  if (fm) { d.front = fm[1]!.split("\n").filter((l) => l.trim()); d.body = d.source.slice(fm[0].length); d.skip = fm[0].split("\n").length - 1 }
}

// ── laying a file out ────────────────────────────────────────────────────────────────────
const MD_THEME: Theme = { ...defaultTheme, primary: { fg: hex(C.accent), bold: true }, heading: { fg: "#ffffff", bold: true }, muted: { fg: hex(C.faint) }, code: { fg: hex(C.code) }, link: { fg: hex(C.accent), underline: true } }

/** createMarkdown's rows on this view's background: it leaves plain text and padding in the terminal's default colours. */
function render(frame: Frame, theme: Theme, source: string, w: number): Line[] {
  const style = (i: StyleInput) => frame.styles.style({ ...i, fg: i.fg ?? hex(C.text), bg: i.bg ?? hex(C.bg) })
  const plain = style({})
  return createMarkdown({ ...frame.styles, style }, theme).lines(source, w).map((row) => row.map((s) => (s.style === 0 ? { text: s.text, style: plain } : s)))
}

/** `at` is the first row of each line that starts one: every line of code and plain text, a page's headings. */
let laid = { key: "", path: "", lines: [] as Line[], at: [] as number[] }
function layout(frame: Frame, d: Doc, w: number): Line[] {
  const key = [d.path, d.version, d.raw, w].join("\0")
  if (laid.key !== key) { const at: number[] = []; laid = { key, path: d.path, lines: lay(frame, d, w, at), at } }
  return laid.lines
}
/** The row a line is on in the last layout, or the nearest known one above it. */
function rowOf(line: number): number {
  for (let l = Math.min(line, laid.at.length - 1); l >= 0; l--) if (laid.at[l] !== undefined) return laid.at[l]!
  return 0
}

function lay(frame: Frame, d: Doc, w: number, at: number[]): Line[] {
  const s = (fg: number) => frame.styles.style({ fg: hex(fg), bg: hex(C.bg) })
  const note = (t: string): Line => [{ text: truncate(t, w), style: s(C.faint) }]
  if (d.say) return wrap(d.say, w).map((t) => [{ text: t, style: s(C.sub) }])
  if (!d.source.trim()) return [note("(empty file)")]
  const plain = (source: string, at?: number[]): Line[] => plainRows(source, w, at).map((t) => [{ text: t, style: s(C.text) }])
  if (d.raw || d.kind === "text") return plain(d.source, at)
  if (d.kind === "code") return codeRows(d, w, s, at)
  if (!d.body.trim()) return [note(d.kind === "html" ? "This page has no text of its own: o opens it, r shows its source." : "(only frontmatter: r shows it)")]
  // Without the renderer nothing takes out the backslashes htmlToMarkdown wrote.
  const long = (md: string) => plain(d.kind === "html" ? md.replace(/\\([!-/:-@[-`{-~]|$)/gm, "$1") : md)
  const more = d.front.length - FRONT
  const front = d.front.slice(0, FRONT).map(note)
  if (more > 0) front.push(note(`… ${more} more line${more === 1 ? "" : "s"} (r shows them)`))
  if (front.length) front.push([])
  const rows: number[] = []
  const page = markdownRows(d.body, outline(d).heads.map((h) => h.line - d.skip), rows, (md) => render(frame, MD_THEME, md, w), long)
  rows.forEach((row, line) => { at[line + d.skip] = front.length + row })
  return front.concat(page)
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

/** Markdown laid out by `render`, except its paragraphs over LONG characters, which go to `long`. It is cut at the
 *  headings, whose rows go into `at`: the renderer doesn't say where a line ended up. */
function markdownRows(source: string, heads: number[], at: number[], render: (md: string) => Line[], long: (md: string) => Line[]): Line[] {
  const lines = source.split("\n"), cuts = new Set(heads)
  const out: Line[] = []
  let from = 0
  const add = (to: number, draw: (md: string) => Line[]) => {
    const part = lines.slice(from, to).join("\n")
    if (part.trim()) { if (out.length) out.push([]); for (const row of draw(part)) out.push(row) }
    from = to
  }
  for (let i = 0; i < lines.length;) {
    if (!lines[i]!.trim()) { i++; continue }
    const block = blockAt(lines, i)
    // An indented heading may belong to a list item, which a cut would break up.
    if (cuts.has(i) && lines[i]!.startsWith("#")) { add(i, render); at[i] = out.length && out.length + 1 }
    if (block.long) { add(i, render); add(block.end, long) }
    i = block.end
  }
  add(lines.length, render)
  return out
}

/** Text as it is: a line that fits is untouched, a longer one wraps under its own indent. */
function plainRows(source: string, w: number, at: number[] = []): string[] {
  let row = 0
  return source.replace(/\n$/, "").split("\n").flatMap((l0, n) => {
    const l = l0.replace(/\t/g, "  "), indent = l.match(/^ */)![0].slice(0, Math.floor(w / 2))
    const rows = widthOf(l) <= w ? [l] : wrap(l.trimStart(), w - indent.length).map((x) => indent + x)
    at[n] = row
    row += rows.length
    return rows
  })
}

/** Code in its colours, with a line number on the first row of each source line. A long line breaks between characters. */
function codeRows(d: Doc, w: number, s: (fg: number) => number, at: number[]): Line[] {
  const src = highlight(d.source.replace(/\n$/, "").replace(/\t/g, "  "), langOf(d.path))
  const digits = String(src.length).length, room = Math.max(1, w - digits - 2)
  const out: Line[] = []
  src.forEach((tokens, n) => {
    at[n] = out.length
    let row: Line = [{ text: String(n + 1).padStart(digits) + "  ", style: s(C.faint) }], used = 0
    for (const { text, kind } of tokens) {
      const style = s(SYNTAX[kind])
      let from = 0
      for (let i = 0; i < text.length;) {
        const c = clusterAt(text, i)
        if (used + clusterWidth(c) > room && used > 0) {
          if (i > from) row.push({ text: text.slice(from, i), style })
          out.push(row)
          row = [{ text: " ".repeat(digits + 2), style: s(C.faint) }]; used = 0; from = i
        }
        used += clusterWidth(c)
        i = clusterEnd(c)
      }
      if (from < text.length) row.push({ text: text.slice(from), style })
    }
    out.push(row)
  })
  return out
}

// ── drawing ──────────────────────────────────────────────────────────────────────────────
const NONE: Rect = { x: 0, y: 0, columns: 0, rows: 0 }
let MAIN = NONE // the screen between the header and the footer, as last drawn
/** One row of a list; `off` says why it can't be chosen. */
type Choice = { text: string; note: string; off?: string; act: () => void }
const state = {
  /** The files open before this one, the last one last. */
  back: [] as { path: string; raw: boolean; offset: number }[],
  /** The list over the panes: links, headings or sessions. */
  list: undefined as undefined | { title: string; sub: string; verb: string; rows: Choice[]; cur: number; top: number },
  /** Labels of your own commands that are still running. */
  running: [] as string[],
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
  MAIN = main
  state.narrow = W < NARROW

  // Header.
  const x = text(frame, 1, head.y, " FILES ", s(C.bg, C.badge, { bold: true })) + 1
  const facts = d && !d.say ? `${d.raw && d.kind !== "text" ? "raw · " : ""}${d.count} line${d.count === 1 ? "" : "s"} · changed ${age(d.at)} ago` : ""
  // That a page is shown as text matters more than the facts: without room for both, it stays.
  const asText = d?.kind === "html" && !d.raw && !d.say
  const info = !asText ? facts : [`shown as text, o opens the page · ${facts}`, "shown as text, o opens the page", "as text · o: page"].find((t) => W - x - t.length >= 24) ?? ""
  const title = d ? tilde(d.path) : ROOTS.length > 1 ? `${ROOTS.length} folders` : tilde(ROOTS[0]!)
  const end = text(frame, x, head.y, pathTail(title, Math.max(8, W - x - (W > 60 || asText ? info.length + 3 : 1))), s(C.text, C.bg, { bold: true }))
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
  if (state.list) return drawList(frame, main, foot.y, s)

  // Footer: the keys of the pane with the focus, then a message or the place in the file.
  const other = state.recent ? "t tree" : "t newest"
  const page = d && !d.say ? outline(d) : undefined
  const mine = [
    ...(page?.links.length ? ["l links"] : []), ...(page?.heads.length ? ["h headings"] : []),
    ...(d ? [...OWN].map(([k, c]) => `${k} ${truncate(labelOf(k, c), 20)}`) : []), ...(state.back.length ? ["⌫ back"] : []),
  ]
  const keys = state.typing ? [state.recent ? "file name, in this list" : "file name, in the folders opened so far", "↑↓ move", "⏎ open", "esc clears"]
    : state.focus === "tree" ? ["↑↓ move", "⏎ open", ...(state.recent ? [] : ["← collapse"]), "/ filter", ...(state.filter ? ["x clears it"] : []), "w reader", other, ...mine, "v move", "q close", "? keys"]
    : ["↑↓ scroll", ...mine, ...(d && d.kind !== "text" ? [`r ${d.raw ? "rendered" : "raw"}`] : []),
      ...(d ? [`o ${d.kind === "html" ? "browser" : "its app"}`, "e edit", "y copy path"] : []), `w ${state.recent ? "list" : "tree"}`, other, "g G ends", "v move", "q close", "? keys"]
  const top = Math.min(d?.offset ?? 0, maxTop())
  const place = state.flash || busy() || (d && !d.say && state.body.rows && state.total > state.body.rows ? `${top + 1}–${Math.min(state.total, top + state.body.rows)} of ${state.total}` : "")
  // What doesn't fit goes, the last key (? lists them all) staying.
  const room = Math.max(0, W - widthOf(place) - 4)
  while (keys.length > 2 && widthOf(keys.join(" · ")) > room) keys.splice(-2, 1)
  text(frame, 1, foot.y, truncate(keys.join(" · "), room), s(C.faint))
  if (place) text(frame, Math.max(1, W - widthOf(place) - 1), foot.y, truncate(place, W - 2), s(state.flash || busy() ? C.accent : C.faint, C.bg, { bold: !!state.flash }))
}
/** What your own commands are doing, while they run. */
const busy = () => (state.running.length ? `${state.running.join(", ")}…` : "")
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
  land(state.doc)
  // The offset itself is left alone: a file caught half-written, or gone for a moment, comes back where you were.
  drawLines(frame, area, lines, Math.min(state.doc.offset, maxTop()))
  const y = state.doc.mark < 0 ? -1 : b.y + rowOf(state.doc.mark) - Math.min(state.doc.offset, maxTop())
  if (y >= b.y && y < b.y + b.rows) text(frame, b.x, y, "▸", s(C.badge, C.bg, { bold: true }))
}
const maxTop = () => Math.max(0, state.total - state.body.rows)

/** Make the jumps asked for since the last frame. Only here is it known which row a line is on. */
function land(d: Doc) {
  const { jump, step } = d
  d.jump = -1; d.step = 0
  if (d.say) return
  const go = (line: number) => { d.mark = line; d.offset = Math.min(rowOf(line), maxTop()) }
  if (jump >= 0) go(jump)
  if (!step) return
  const heads = outline(d).heads, here = d.mark >= 0 ? rowOf(d.mark) : Math.min(d.offset, maxTop())
  const i = step > 0 ? heads.findIndex((h) => rowOf(h.line) > here) : heads.findLastIndex((h) => rowOf(h.line) < here)
  if (i < 0) say(!heads.length ? "no headings here" : step > 0 ? "no heading after this one" : "no heading before this one")
  else go(heads[clamp(i + step - Math.sign(step), 0, heads.length - 1)]!.line)
}

const KEYS: [string, string][] = [
  ["⇥ / w", "switch between the tree and the reader (in a narrow pane: which one shows)"],
  ["↑↓ / j k", "tree: move · reader: scroll"],
  ["⏎", "open the file and go to the reader; expand or collapse a folder"],
  ["→ / d", "in the tree: open the file and stay there; expand a folder"],
  ["← / u", "in the tree: collapse the folder, or go up to it"],
  ["/", "filter by file name in the folders opened so far (esc or x clears it)"],
  ["PgUp PgDn u d", "in the reader: a page up or down; space is a page down too"],
  ["g G", "start and end of the file"],
  ["l", "the page's links: ⏎ opens a file here (at its heading or line), a web address in the browser"],
  ["h", "the page's headings: ⏎ goes to one"],
  ["] [ / n p", "next and previous heading"],
  ["⌫ / b", "back to the file that was open before, where you left it"],
  ["r", "rendered or raw (a web page: its text or its source)"],
  ["o", "open the file in its own app: a web page in the browser"],
  ["e", "edit the file in your editor (files.editor, $VISUAL or $EDITOR), in a new pane"],
  ["t", "the tree, or the newest markdown and HTML files in its folders"],
  ["y", "copy the open file's path"],
  ["click / wheel", "select and open; scroll the pane under the pointer"],
  ["v", "move this view: right → below → left → above → tab (remembered)"],
  ["q", "close this view (or the list that is open)"],
  ...[...OWN].map(([k, c]): [string, string] => [k, `${labelOf(k, c)}: ${c.run ? `runs ${c.run}` : c.send ? `types "${c.send}" into a Claude session you pick, not sent` : "has no run or send in config.json"}`]),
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

/** The open list, over both panes. */
function drawList(frame: Frame, main: Rect, footY: number, s: Style) {
  const l = state.list!, w = main.columns - 4, x = main.x + 2
  paint(frame, main, s(C.text, C.card))
  text(frame, x, main.y, truncate(l.title, w), s(C.accent, C.card, { bold: true }))
  if (l.sub) text(frame, x, main.y + 1, truncate(l.sub, w), s(C.sub, C.card))
  const box = listBox(main), fit = Math.max(1, box.rows)
  l.top = scrollIntoView(l.top, l.cur, fit, l.rows.length)
  l.rows.slice(l.top, l.top + fit).forEach((r, i) => {
    const on = l.top + i === l.cur, bg = on ? C.sel : C.card, y = box.y + i
    paint(frame, { ...box, y, rows: 1 }, s(C.text, bg))
    text(frame, x, y, on ? "▸" : " ", s(C.accent, bg))
    const end = text(frame, x + 2, y, truncate(r.text, w - 2), s(r.off ? C.faint : C.text, bg, { bold: on && !r.off })) + 2
    if (r.note && x + w - end > 5) text(frame, end, y, truncate(r.note, x + w - end), s(C.faint, bg))
  })
  const at = state.flash || (l.rows.length > fit ? `${l.cur + 1} of ${l.rows.length}` : "")
  text(frame, 1, footY, truncate(`↑↓ choose · ⏎ ${l.verb} · q close`, main.columns - widthOf(at) - 4), s(C.faint))
  if (at) text(frame, Math.max(1, main.columns - widthOf(at) - 1), footY, truncate(at, main.columns - 2), s(state.flash ? C.accent : C.faint, C.bg, { bold: !!state.flash }))
}
/** Where a list's rows are: under its title, its second line and an empty one. */
const listBox = (main: Rect): Rect => { const top = state.list?.sub ? 3 : 2; return { x: main.x, y: main.y + top, columns: main.columns, rows: main.rows - top } }

// ── keys ─────────────────────────────────────────────────────────────────────────────────
const say = (m: string) => { state.flash = m; state.flashAt = Date.now() }
function flash(m: string) { say(m); app.redraw() }

/** Put text on the clipboard (macOS, Wayland or X), else ask the terminal to. */
function copyText(t: string, frame: Frame) {
  for (const [cmd, args] of [["pbcopy", []], ["/usr/bin/pbcopy", []], ["wl-copy", []], ["xclip", ["-selection", "clipboard"]]] as [string, string[]][]) {
    try { execFileSync(cmd, args, { input: t, stdio: ["pipe", "ignore", "ignore"], timeout: 5000 }); return } catch {}
  }
  frame.copy(t)
}

let rexBin = process.env.REX_BIN ?? ""
/** Run rex without stopping the view; `done` gets "" or the first line of what went wrong, and what rex printed. */
function rex(args: string[], done: (err: string, out: string) => void) {
  // As in place.ts: a view opened by a ctrl+b key may not have rex on its PATH.
  if (!rexBin) try { rexBin = execFileSync("/bin/sh", ["-lc", "command -v rex"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() } catch {}
  execFile(rexBin ||= "rex", args, { maxBuffer: 8 << 20 }, (e, out, err) => done(e ? (err.trim() || e.message).split("\n")[0]! : "", out))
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

// ── links and headings ───────────────────────────────────────────────────────────────────
function openList(title: string, sub: string, verb: string, rows: Choice[], cur = 0) { state.list = { title, sub, verb, rows, cur: Math.max(0, cur), top: 0 } }
function choose() {
  const row = state.list?.rows[state.list.cur]
  if (!row) return
  if (row.off) return flash(row.off)
  state.list = undefined
  row.act()
}

/** The file a link names, and the line when it ends in `:42`. A file whose own name ends that way comes first. */
function linkFile(path: string): { file: string; line: number } {
  const m = path.match(/^(.+?):(\d+)(?::\d+)?$/)
  return m && !stat(path) ? { file: m[1]!, line: Math.max(0, Number(m[2]) - 1) } : { file: path, line: -1 }
}

/** l: the page's links. */
function listLinks() {
  const d = state.doc
  if (!d) return flash("no file is open")
  const all = outline(d).links
  if (!all.length) return flash(d.kind === "markdown" || d.kind === "html" ? "no links in this page" : "links are read in markdown and HTML pages only")
  openList(`LINKS · ${all.length}`, "", "open", all.map((l): Choice => {
    const text = l.text || l.target, note = l.target === text ? "" : l.target
    if (l.kind === "url") return { text, note, act: () => openUrl(l.target) }
    if (l.kind === "anchor") return { text, note, act: () => { showOpen(); goToAnchor(d, l.anchor ?? "") } }
    const { file, line } = linkFile(l.path!), st = stat(file)
    if (!st) return { text, note: `${l.target} · not there`, off: `${l.target} isn't there`, act() {} }
    return { text, note, act: () => (st.isDirectory() ? openFolder(file) : followFile(file, line, l.anchor)) }
  }))
}
function followFile(file: string, line: number, anchor?: string) {
  const d = openFile(file)
  showOpen()
  if (anchor !== undefined) goToAnchor(d, anchor)
  else if (line >= 0) {
    if (d.kind === "html") d.raw = true // the number counts the page's source lines
    d.jump = Math.min(line, Math.max(0, d.count - 1))
  }
}
/** A link to a folder: shown in the tree, when it is in there. */
function openFolder(dir: string) {
  const root = ROOTS.findIndex((r) => dir === r || dir.startsWith(r.endsWith(sep) ? r : r + sep))
  if (root < 0) return flash(`${tilde(dir)} is a folder outside this tree`)
  if (state.recent) showRecent(false)
  state.filter = ""
  if (dir !== ROOTS[root]) reveal(dir)
  expanded.add(keyOf(root, dir)); list(dir)
  Object.assign(state, { cur: keyOf(root, dir), follow: true, focus: "tree" })
}
function openUrl(url: string) {
  rex(["open", url.startsWith("//") ? `https:${url}` : url], (err) => flash(err ? `couldn't open it: ${err}` : "opened in the browser"))
}

/** h: the page's headings, with the cursor on the one you are at. */
function listHeadings() {
  const d = state.doc
  if (!d) return flash("no file is open")
  const { heads } = outline(d)
  if (!heads.length) return flash(d.kind === "markdown" || d.kind === "html" ? "no headings in this page" : "headings are read in markdown and HTML pages only")
  const min = Math.min(...new Set(heads.map((h) => h.level)))
  const at = d.mark >= 0 ? heads.findLastIndex((h) => h.line <= d.mark) : laid.path === d.path ? heads.findLastIndex((h) => rowOf(h.line) <= Math.min(d.offset, maxTop())) : 0
  openList(`HEADINGS · ${heads.length}`, "", "go there", heads.map((h) => ({ text: "  ".repeat(h.level - min) + (h.text || "(no text)"), note: "", act: () => { showOpen(); goToLine(d, h.line) } })), at)
}

/** ] and [: a heading on or back. */
function stepHeading(n: number) {
  const d = state.doc
  if (!d) return flash("no file is open")
  if (d.kind === "html") d.raw = false
  if (state.narrow) state.focus = "reader"
  d.step += n
}

// ── your own keys ────────────────────────────────────────────────────────────────────────
function runOwn(key: string, c: FileCommand) {
  const file = state.doc?.path, label = labelOf(key, c)
  if (!file) return flash("no file is open")
  if (typeof c.run === "string" && c.run) runCommand(label, c.run, file)
  else if (typeof c.send === "string" && c.send) pickSession(label, c.send.replaceAll("{file}", () => file))
  else flash(`${label} has no run or send in config.json`)
}

/** The command with {file} as the shell's $1, quoted for the place it stands in. The path itself is never part of the
 *  command, so nothing in a file's name is run or split, with or without quotes around {file}. */
function shellCommand(run: string): string {
  const inside: string[] = [] // the quotes and brackets open here, the innermost last
  let out = ""
  for (let i = 0; i < run.length; i++) {
    const c = run[i]!, q = inside.at(-1)
    if (run.startsWith("{file}", i)) { out += q === "'" ? `'"\${1}"'` : q === '"' ? "${1}" : '"${1}"'; i += 5; continue }
    out += c
    if (q === "'") { if (c === "'") inside.pop() }
    else if (c === "\\") out += run[++i] ?? ""
    else if (c === '"' || c === "`") { if (q === c) inside.pop(); else inside.push(c) }
    else if (c === "'") { if (q !== '"') inside.push(c) }
    else if (c === "(") { if (q !== '"' || run[i - 1] === "$") inside.push(c) }
    else if (c === ")" && q === "(") inside.pop()
  }
  return out
}

/** Run a command on the open file, in the file's folder. It has no terminal, so it can't draw over this view, and it
 *  goes on when the view closes. */
function runCommand(label: string, run: string, file: string) {
  let err = "", over = false
  const end = (said: string) => {
    if (over) return
    over = true
    state.running.splice(state.running.indexOf(label), 1)
    flash(`${label}: ${said}`)
  }
  state.running.push(label)
  // A login shell, as in rex(): a view opened by a ctrl+b key may have a short PATH.
  const child = spawn("/bin/sh", ["-lc", shellCommand(run), "sh", file], { cwd: dirname(file), detached: true, stdio: ["ignore", "ignore", "pipe"] })
  child.stderr.on("data", (b) => { if (err.length < 4096) err += b })
  child.on("error", (e) => end(e.message))
  child.on("close", (code, signal) => end(code === 0 ? "done" : stripVTControlCharacters(err).split("\n").map((l) => l.trim()).find(Boolean) ?? `failed (${signal ?? `exit ${code}`})`))
}

// The next three do what the hub cockpit's s key does (src/apps/hub.ts).
type Session = { pid: number; name: string; cwd: string; status: string }
function liveSessions(): Session[] {
  const dir = join(HOME, ".claude/sessions")
  let files: string[] = []
  try { files = readdirSync(dir).filter((f) => f.endsWith(".json")) } catch {}
  return files.flatMap((f): Session[] => {
    try {
      const d = JSON.parse(readFileSync(join(dir, f), "utf8"))
      process.kill(d.pid, 0) // throws when that session is over
      return [{ pid: d.pid, name: d.name ?? "", cwd: d.cwd ?? "", status: d.status ?? "idle" }]
    } catch { return [] }
  }).sort((a, b) => (a.name || "~").localeCompare(b.name || "~"))
}

const ask = (args: string[]) => new Promise<any>((res) => rex(args, (_, out) => { try { res(JSON.parse(out)) } catch { res({}) } }))
/** The Rex pane a session runs in, and whether it waits for an answer there. */
async function findPane(pid: number) {
  for (const s of (await ask(["ls", "--json"])).sessions ?? []) {
    for (const b of (await ask(["block", "ls", "-s", s.session_id, "--json"])).blocks ?? []) {
      const st = await ask(["block", "call", "-s", s.session_id, "-b", b.block_id, "program_status"])
      if (new RegExp(`"pid":${pid}[,}]`).test(JSON.stringify(st))) return { block: b.block_id as string, session: s.session_id as string, blocked: st.records?.[0]?.state === "blocked" }
    }
  }
  return undefined
}

function pickSession(label: string, message: string) {
  // A line break would press Enter there, and a file's name may hold any character.
  const msg = message.replace(/[\x00-\x1f\x7f]+/g, " ")
  const all = liveSessions()
  if (!all.length) return flash("no Claude session is running")
  openList(`${label.toUpperCase()} · TYPE IT INTO WHICH SESSION?`, msg, "type it there, not sent", all.map((x) => ({ text: x.name || `claude pid ${x.pid}`, note: `${x.status} · ${tilde(x.cwd)}`, act: () => void typeInto(x, msg) })))
}

/** Type a message into a session's prompt, without Enter, and go there. */
async function typeInto(to: Session, msg: string) {
  const name = to.name || `pid ${to.pid}`
  flash(`finding ${name} in Rex…`)
  const p = await findPane(to.pid)
  if (!p) return flash(`${name}'s pane not found in Rex: nothing typed`)
  // At a permission prompt the text would be taken as the answer.
  const err = p.blocked ? "" : await new Promise<string>((res) => rex(["send", "-s", p.session, "-b", p.block, "--", msg], res))
  if (err) return flash(`couldn't type it: ${err}`)
  rex(["focus", "-s", p.session, p.block], () => flash(p.blocked ? `${name} is asking you something: nothing typed` : `typed into ${name}, not sent: press Enter there`))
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
const scrollTo = (n: number) => { if (state.doc && !state.doc.say) Object.assign(state.doc, { offset: clamp(n, 0, maxTop()), mark: -1 }) }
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

/** A list's keys and clicks. */
function listKey(l: NonNullable<typeof state.list>, key: Key, ch: string): boolean {
  const is = (k: string) => matchesShortcut(key, k), last = l.rows.length - 1, m = key.mouse
  const move = (n: number) => { l.cur = clamp(l.cur + n, 0, last) }
  if (m?.action === "press") {
    const i = l.top + m.y - listBox(MAIN).y
    if (m.button !== "left" || m.y < listBox(MAIN).y || i > last) return false
    l.cur = i
    choose()
  } else if (is("down") || ch === "j" || m?.action === "scroll-down") move(1)
  else if (is("up") || ch === "k" || m?.action === "scroll-up") move(-1)
  else if (m) return false
  else if (is("pagedown") || ch === "d" || ch === " ") move(10)
  else if (is("pageup") || ch === "u") move(-10)
  else if (ch === "g" || is("home")) l.cur = 0
  else if (ch === "G" || is("end")) l.cur = last
  else if (is("enter")) choose()
  else if (is("escape") || ch === "q") state.list = undefined
  else return false
  return true
}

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
    if (state.list) return listKey(state.list, key, ch)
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
    if (is("tab") || is("shift+tab") || ch === "w") { state.focus = state.focus === "tree" ? "reader" : "tree"; return true }
    if (ch === "?") { state.help = true; return true }
    if (ch === "q") { app.exit(0); return true }
    if (ch === "v") {
      // The new copy starts in another folder: name the root and the open file in full.
      const args = [...(FROM_CONFIG ? [] : [ROOTS[0]!]), ...(state.recent ? ["--recent"] : []), ...(state.doc ? ["--open", state.doc.path] : [])]
      flash(moveSelf("files", args, () => app.exit(0)))
      return true
    }
    if (ch === "/") { state.focus = "tree"; state.typing = true; state.follow = true; return true }
    if (ch === "x") { if (state.filter) clearFilter(); else flash("no filter to clear"); return true }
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
    if (ch === "l") { listLinks(); return true }
    if (ch === "h") { listHeadings(); return true }
    if (ch === "]" || ch === "n") { stepHeading(1); return true }
    if (ch === "[" || ch === "p") { stepHeading(-1); return true }
    if (is("backspace") || ch === "b") { goBack(); return true }
    if (OWN.has(ch)) { runOwn(ch, OWN.get(ch)!); return true }
    if (ch === "o") { openOutside(); return true }
    if (ch === "e") { edit(); return true }
    if (ch === "t") { showRecent(!state.recent); state.focus = "tree"; return true }
    if (ch === "r") {
      if (state.doc && state.doc.kind !== "text") { Object.assign(state.doc, { raw: !state.doc.raw, offset: 0, mark: -1 }) } else flash(state.doc ? "this file has no rendered form" : "no file is open")
      return true
    }
    if (state.focus === "tree") {
      if (is("up") || ch === "k") step(-1)
      else if (is("down") || ch === "j") step(1)
      else if (is("enter")) activate(selected(), "enter")
      else if (is("right") || ch === "d") activate(selected(), "right")
      else if (is("left") || ch === "u") collapse()
      else return false
      return true
    }
    const page = Math.max(1, state.body.rows - 2)
    if (is("up") || ch === "k") scrollBy(-1)
    else if (is("down") || ch === "j") scrollBy(1)
    else if (is("pageup") || ch === "u") scrollBy(-page)
    else if (is("pagedown") || ch === " " || ch === "d") scrollBy(page)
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
