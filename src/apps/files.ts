// rexdeck files — a folder tree beside a reader for markdown, HTML and code. Built on vercel-labs/tui.
//
//   rexdeck files [--recent] [--follow] [PATH]
//
// PATH is a folder (its tree) or a file (that file open, with the tree of its folder). Without PATH:
// the folders in config.json → files.roots, else the project (the nearest folder up that holds .git) of the pane the
// ctrl+b key was pressed in (REXDECK_FROM), or of this process, opened down to the folder that pane is in.
// It writes to a file only when you edit it here and save.
//
// Left: the tree, with what git says has changed (src/changes.ts). A folder is read when it is expanded, and again when its contents change. The file the cursor rests on
// shows on the right; J and K go to the next and previous one from there. - starts the tree a folder higher, . at the
// folder under the cursor, ~ at home; ` goes back to where it started before, P lists the places used lately (kept in the
// state folder); z closes every folder and Z opens the way to the open file. t (or --recent)
// shows the newest markdown, HTML and image files under the same folders instead, read again every 10 seconds.
// F (or --follow, or files.follow) opens each file that is written there by itself, but not while you are using the page
// (src/recent.ts watches the folders); then the footer names it and Enter opens it.
// S finds text in all the files of the tree (src/search.ts) and lists the matches in its place, R shows them again; M lists the
// changed files alone, compared with the last commit or with files.changes.since (B).
// Right: the open file. ctrl+f finds text in it, D shows its diff. Markdown is rendered; HTML is shown as text; code gets colours and line numbers; other
// text is shown as it is. A picture is drawn in the pane (src/image.ts reads it), a GIF plays, and an SVG shows its source.
// The pictures of a markdown page are drawn in it, over their alt text (files.inlineImages).
// o opens a markdown, HTML or image file in the browser (src/preview.ts serves it, from the
// first o or O until this view closes) and any other file in its own app; O copies the page's address. e edits
// the file here, in the reader's place (src/editor.ts), or in a new pane in the editor files.editor names; E always here.
// l, h and i list a page's links, headings and images; Backspace goes back to the file before. A drag over the page selects text and
// copies it when you let go (src/selection.ts has what is copied), a does both to the whole page; c copies the file, C one
// of the page's code blocks. s lets go of the mouse and hides the tree, so the terminal's own selection works. Your own
// keys come from config.json → files.commands: a shell command on the open file, or text for a Claude session you pick.
// The open file is checked once a second by path (time, size, inode), so a save that replaces the file
// is seen too. `--open FILE` is what v passes to the copy it starts, so the same file is open there.

import { execFile, execFileSync, spawn } from "node:child_process"
import { closeSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, extname, join, relative, sep } from "node:path"
import { stripVTControlCharacters } from "node:util"
import { Worker } from "node:worker_threads"
import { clusterAt, clusterEnd, clusterWidth, colorDepthOf, createImage, createMarkdown, createTextEditing, defaultTheme, drawImage, drawLines, freeImage, matchesShortcut, paint, runApp, scrollIntoView, split, text, truncate, widthOf, wrap, createCells, setCell, setCluster, type Frame, type Image, type Key, type Line, type Rect, type StyleInput, type Theme } from "tui"
import { changedFiles, fileDiff, since, watchChanges, type Change, type Changes, type DiffLine, type FileDiff, type NoChanges, type Watch } from "../changes.ts"
import { FILES_KEYS, HOME, STATE_DIR, argv, expand, loadConfig, opt, type FileCommand } from "../config.ts"
import { createEditor, type Editor } from "../editor.ts"
import { highlight, langOf, type Kind } from "../highlight.ts"
import { htmlToMarkdown } from "../html-md.ts"
import { fit, imageHead, imageInfo, partOf, pixelsFor, plays, type FromWorker, type ImageInfo, type Size, type ToWorker } from "../image.ts"
import { FRONTMATTER, LONG, blocksOf, pageLines, type Block } from "../md-html.ts"
import { anchorOf, headings, links, type Heading, type Link } from "../md-outline.ts"
import { moveSelf, paneCwd } from "../place.ts"
import { startPreview, type Preview } from "../preview.ts"
import { IMAGES, recentFiles, watchFiles, type RecentFile } from "../recent.ts"
import { groupByFile, type FileGroup, type FileMatch, type SearchItem } from "../search.ts"
import { amount, goesOn, kept, lineAt, same, shown, startOf, textOf, union, wordAt, type Pos, type Range, type Span } from "../selection.ts"

// tui reads a plain number as a 256-palette index; truecolor must be "#rrggbb".
const hex = (n: number) => `#${n.toString(16).padStart(6, "0")}` as `#${string}`
const C = { bg: 0x0b0d10, card: 0x14171c, sel: 0x1c2633, text: 0xeceff4, sub: 0x9aa3ae, faint: 0x5b6470, rule: 0x232830, accent: 0x7cc4ff, badge: 0xb18cff, code: 0xffcf70, italic: 0xd9c8f5 }
/** A change's colours: its mark and its text in a diff, the row it is on, and the words in it that changed. On its own dark
 *  background, as all of the view, so they hold on a light terminal too; the signs beside them say the same. */
const ADDED = { fg: 0x8fd6a0, row: 0x11241a, word: 0x1f5a35 }, REMOVED = { fg: 0xf2a3a3, row: 0x2a1518, word: 0x74282f }
const SYNTAX: Record<Kind, number> = { plain: C.text, keyword: C.badge, string: 0x8fd6a0, comment: 0x7a8594, number: C.code, key: C.accent, punct: C.sub }

const CFG = loadConfig().files
/** Your own keys: the usable entries of files.commands. `rexdeck doctor` names the others. */
const OWN = new Map(Object.entries(CFG.commands ?? {}).filter(([k, c]) => [...k].length === 1 && !FILES_KEYS.includes(k) && c && typeof c === "object"))
const labelOf = (k: string, c: FileCommand) => String(c.label ?? k)
const CFG_EDITOR = String(CFG.editor ?? "").trim()
const MB = 1024 * 1024
/** Text over this isn't shown. No string can hold much more than 500 MB. */
const MAX = Math.min(Number(CFG.maxSize) > 0 ? Number(CFG.maxSize) : 20, 500)
/** What the changed files are compared with, when it isn't the last commit. */
const SINCE = String(CFG.changes?.since ?? "").trim()
const LARGE = 2 // MB over which text is shown as it is: colours and markdown would take seconds, or minutes
const MAX_IMAGE = 64 * 1024 * 1024
const NARROW = Number(CFG.narrow) // columns under which one pane shows at a time
const REST = 120 // ms the cursor rests on a file before it is shown, so holding ↓ doesn't read every file on the way
const FRONT = 6 // frontmatter lines shown above a page
const RECENT_EVERY = 10_000
const HIDE = new Set(["node_modules", ".git", ...CFG.ignore])
const MARKDOWN = new Set([".md", ".markdown"])
const HTML = new Set([".html", ".htm"])
const IMAGE = new Set(IMAGES)
const isImage = (path: string) => IMAGE.has(extname(path).toLowerCase())
const CODE = new Set((".ts .tsx .mts .cts .js .jsx .mjs .cjs .json .jsonc .jsonl .py .sh .bash .zsh .fish .lua .yml .yaml .toml .css .scss .less .sql .go .rs "
  + ".rb .java .kt .swift .c .h .cc .cpp .hpp .cs .php .pl .r .ex .exs .vue .svelte .graphql .proto .tf .ini").split(" "))
const CODE_NAMES = new Set(["Dockerfile", "Makefile", "Justfile", "Gemfile", "Rakefile"])

const stat = (p: string) => { try { return statSync(p) } catch { return undefined } }
const isDir = (p: string) => !!stat(p)?.isDirectory()
/** A name the tree leaves out. */
const hidden = (name: string) => name.startsWith(".") || HIDE.has(name)
/** What tells a file from the one that was there before. */
const signOf = (st: ReturnType<typeof stat>) => (st ? `${st.mtimeMs}:${st.size}:${st.ino}` : "gone")
const isUnder = (p: string, dir: string) => p.startsWith(dir.endsWith(sep) ? dir : dir + sep)
const tilde = (p: string) => (p === HOME ? "~" : p.startsWith(HOME + sep) ? "~" + p.slice(HOME.length) : p)
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))

// ── what to show ─────────────────────────────────────────────────────────────────────────
const PATH = argv().find((a, i, all) => !a.startsWith("--") && all[i - 1] !== "--open")
const TARGET = PATH ? expand(PATH) : ""
const FROM_CONFIG = !TARGET && CFG.roots.length > 0
/** The pane's folder, when neither PATH nor the config says what to show. */
const START = TARGET || FROM_CONFIG ? "" : startFolder()
/** What the tree starts at. - ~ and . put another folder in here (setRoot). */
const ROOTS: string[] = TARGET ? [isDir(TARGET) ? TARGET : dirname(TARGET)] : FROM_CONFIG ? [...new Set(CFG.roots)] : [projectOf(START)]
if (TARGET && !isDir(ROOTS[0]!)) { console.error(`rexdeck files: no such file or folder: ${TARGET}`); process.exit(2) }

function startFolder(): string {
  const cwd = process.env.REXDECK_FROM ? paneCwd(process.env.REXDECK_FROM) : ""
  return cwd && isDir(cwd) ? cwd : process.cwd()
}

/** The project a folder is in: the nearest one, itself or above it, that holds .git (in a worktree that is a file). The
 *  folder itself when there is none, or when the way down to it goes through a folder the tree leaves out. */
function projectOf(dir: string): string {
  for (let at = dir; ; at = dirname(at)) {
    if (stat(join(at, ".git"))) return relative(at, dir).split(sep).some(hidden) ? dir : at
    if (at === dirname(at)) return dir
  }
}

// ── tree ─────────────────────────────────────────────────────────────────────────────────
type Row = {
  key: string; path: string; name: string; depth: number; dir: boolean; open: boolean; note: string
  /** What git says of the file. A deleted one has a row where it was. */
  change?: Change
  /** In the results of a search: one match, under the row of its file. */
  match?: FileMatch
}
/** What the left pane lists: the tree, the newest files, the results of a search, or the changed files. */
type Side = "tree" | "recent" | "results" | "changed"
type Listing = { at: number; entries: { name: string; dir: boolean }[]; err: string }
const listings = new Map<string, Listing>()
const expanded = new Set<string>()
/** Folders with a hidden name that the tree started at before it went up from there: they stay in it, as the way back. */
const came = new Set<string>()
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })
// The same folder can sit under two roots, so a row is known by its root and its path.
const keyOf = (root: number, path: string) => `${root}\0${path}`
const splitKey = (key: string) => { const at = key.indexOf("\0"); return { root: Number(key.slice(0, at)), path: key.slice(at + 1) } }

/** Read a folder, unless nothing was added or removed since the last read. */
function list(dir: string) {
  const at = stat(dir)?.mtimeMs ?? -1
  if (listings.get(dir)?.at === at) return
  if (listings.has(dir)) changedOnDisk()
  try {
    const entries = readdirSync(dir, { withFileTypes: true })
      .filter((e) => !hidden(e.name) || came.has(join(dir, e.name)))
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
  const flat = { depth: 0, dir: false, open: false, note: "" }
  if (state.side === "recent") return newest.files.map((f) => ({ ...flat, key: f.path, path: f.path, name: basename(f.path), note: age(f.mtimeMs) }))
    .filter((r) => r.name.toLowerCase().includes(q))
  if (state.side === "results") return results.groups.filter((g) => basename(g.path).toLowerCase().includes(q)).flatMap((g): Row[] => [
    { ...flat, key: g.path, path: g.path, name: inRoot(g.path), note: `${g.count}${g.count >= PER_FILE ? "+" : ""}` }, ...g.matches.map((m): Row => ({ ...flat, key: matchKey(m), path: m.path, name: "", match: m })),
  ])
  if (state.side === "changed") return git.list.map((path) => ({ ...flat, key: path, path, name: inRoot(path), change: git.files.get(path) }))
    .filter((r) => r.name.toLowerCase().includes(q))
  const folder = (root: number, path: string, name: string, depth: number) => {
    const key = keyOf(root, path)
    if (expanded.has(key) && !listings.has(path)) list(path)
    const l = listings.get(path)
    const row: Row = { key, path, name, depth, dir: true, open: q ? !!l : expanded.has(key), note: l?.err ?? "" }
    const at = out.push(row)
    if (row.open) for (const e of withDeleted(path, l?.entries ?? [])) {
      const p = join(path, e.name)
      if (e.dir) folder(root, p, e.name, depth + 1)
      else if (!q || e.name.toLowerCase().includes(q)) out.push({ ...flat, key: keyOf(root, p), path: p, name: e.name, depth: depth + 1, change: git.files.get(p) })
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
  const files = recentFiles(ROOTS, { ignore: CFG.ignore, extensions: [...MARKDOWN, ...HTML, ...IMAGES] })
  newest = { at: Date.now(), files }
}

/** Have the left pane list something else. Each list keeps its own cursor; the open file wins over it. */
function showSide(to: Side) {
  state.curs[state.side] = state.cur
  Object.assign(state, { side: to, cur: state.curs[to] ?? "", idx: 0, treeTop: 0, follow: true, filter: "", typing: false })
  if (to === "recent") readNewest()
  if (to === "changed") void readChanges()
  if (to !== "results") { // which keeps its place, and whose match is marked in the page
    pointAt(state.doc?.path)
    if (find.listed) endFind()
  }
}
/** Put the cursor of the list on a file, when it is in there. In the tree, the folders above it are opened. */
function pointAt(path: string | undefined): boolean {
  if (!path) return false
  if (state.side === "tree") return reveal(path)
  const row = rows().find((r) => r.path === path)
  if (row) Object.assign(state, { cur: row.key, follow: true })
  return !!row
}

// ── what changed ─────────────────────────────────────────────────────────────────────────
// src/changes.ts asks git; here is what the view keeps of its answer. It is asked again when git did something, when a file
// that shows was written or a folder's contents changed, and from time to time, for the files nobody told about.
const STARTED = Date.now(), CHANGES_EVERY = 10_000, LISTED_EVERY = 5000
const MARK: Record<Change["state"], { sign: string; fg: number }> = { new: { sign: "+", fg: ADDED.fg }, modified: { sign: "~", fg: C.code }, deleted: { sign: "-", fg: REMOVED.fg }, renamed: { sign: "→", fg: C.accent }, conflict: { sign: "!", fg: REMOVED.fg } }
const git = {
  /** The folders it was asked for, and what looks out for changes in them. */
  roots: "", watches: [] as Watch[],
  /** What the files are compared with. */
  ref: SINCE || "HEAD",
  files: new Map<string, Change>(), folders: new Map<string, number>(),
  /** The changed files under the tree's folders, the one written last first and the deleted ones at the end. */
  list: [] as string[],
  /** Deleted files by the nearest folder that is still there, named from it. */
  deleted: new Map<string, string[]>(),
  /** Why there is nothing to list. */
  why: "",
  /** When it answered last, whether it is being asked, and whether to ask it once more after that. */
  at: 0, busy: false, again: false,
}
const against = () => (git.ref === "HEAD" ? "uncommitted" : `since ${git.ref}`)
const countsOf = (c: { added?: number; removed?: number }) => (c.added === undefined ? "" : `+${c.added} −${c.removed ?? 0}`)
/** A file's name from the folder the tree starts at. */
function inRoot(path: string): string {
  const root = ROOTS.find((r) => isUnder(path, r))
  return !root ? tilde(path) : ROOTS.length > 1 ? join(basename(root), relative(root, path)) : relative(root, path)
}
/** A folder's entries with the files that were deleted from it. */
function withDeleted(dir: string, entries: Listing["entries"]): Listing["entries"] {
  const gone = git.deleted.get(dir)?.filter((name) => !entries.some((e) => e.name === name))
  if (!gone?.length) return entries
  return [...entries, ...gone.map((name) => ({ name, dir: false }))].sort((a, b) => Number(b.dir) - Number(a.dir) || byName.compare(a.name, b.name))
}

/** Look out for changes in the folders the tree starts at now. */
function watchGit() {
  const roots = placeKey(ROOTS)
  if (roots === git.roots) return
  for (const stop of git.watches) stop()
  Object.assign(git, { roots, ref: SINCE || "HEAD", files: new Map(), folders: new Map(), list: [], deleted: new Map(), why: "", at: 0, watches: ROOTS.map((r) => watchChanges(r, () => void readChanges())) })
  void readChanges()
}
/** Something was written that git doesn't tell of. */
function changedOnDisk() { for (const w of git.watches) w.changed() }

/** What git prints; undefined when it says no. */
const gitSays = (cwd: string, ...args: string[]) => new Promise<string | undefined>((done) => {
  const { GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, ...env } = process.env // as in src/changes.ts: they may name another project
  execFile("git", args, { cwd, env: { ...env, GIT_OPTIONAL_LOCKS: "0" }, encoding: "utf8", timeout: 10_000, maxBuffer: 64 * MB }, (e, out) => done(e ? undefined : out))
})
/** What changed in the project around one root. In a project without a commit every file would be new, which says nothing. */
async function changesIn(root: string, ref: string, written: boolean): Promise<Changes | NoChanges> {
  const [now, commit] = await Promise.all([ref === "HEAD" ? changedFiles(root) : since(root, ref), ref === "HEAD" ? gitSays(root, "rev-parse", "--verify", "-q", "HEAD") : ""])
  if (!now.git) return now
  if (commit === undefined) return { git: false, error: "nothing is committed here yet" }
  if (!written) return now
  // Files git ignores, written since this view opened. since() has tracked ones too that are as in the commit: not those.
  const timed = await since(root, ref, { after: STARTED, ignore: CFG.ignore }), more = timed.git ? [...timed.files].filter(([p]) => !now.files.has(p) && isUnder(p, root)) : []
  const tracked = more.length ? await gitSays(root, "ls-files", "-z") : undefined
  if (tracked === undefined) return now
  const known = new Set(tracked.split("\0").map((p) => p.normalize("NFC")))
  for (const [path, change] of more) if (!known.has(relative(root, path).normalize("NFC"))) now.files.set(path, { ...change, state: "new" })
  return now
}
async function readChanges() {
  if (git.busy) { git.again = true; return }
  git.busy = true
  const roots = [...ROOTS], ref = git.ref, all = await Promise.all(roots.map((r) => changesIn(r, ref, state.side === "changed")))
  git.busy = false
  const again = git.again || ref !== git.ref || placeKey(roots) !== placeKey(ROOTS)
  git.again = false
  if (ref === git.ref && placeKey(roots) === placeKey(ROOTS)) {
    const why = all.some((c) => c.git) ? "" : all.map((c) => (c.git ? "" : c.error)).find(Boolean) ?? "not a git project"
    if (why && ref !== "HEAD" && why !== "not a git project") { // a branch this project doesn't have
      git.ref = "HEAD"
      flash(`${why} (files.changes.since): compared with the last commit`)
      return readChanges()
    }
    const files = new Map<string, Change>(), folders = new Map<string, number>(), deleted = new Map<string, string[]>()
    all.forEach((c, i) => {
      if (!c.git) return
      for (const [path, change] of c.files) {
        if (!isUnder(path, roots[i]!)) continue
        files.set(path, change)
        if (change.state !== "deleted" || relative(roots[i]!, path).split(sep).some(hidden)) continue
        let dir = dirname(path)
        while (dir !== roots[i] && !isDir(dir)) dir = dirname(dir)
        deleted.set(dir, [...(deleted.get(dir) ?? []), relative(dir, path)])
      }
      for (const [path, n] of c.folders) folders.set(path, n)
    })
    const time = new Map([...files.keys()].map((p) => [p, stat(p)?.mtimeMs ?? 0]))
    const list = [...files.keys()].sort((a, b) => time.get(b)! - time.get(a)! || byName.compare(a, b))
    Object.assign(git, { files, folders, deleted, list, why, at: Date.now() })
    if (state.doc?.diff) void readDiff(state.doc)
    if (!state.select) app.redraw()
  }
  if (again) void readChanges()
}

/** M: the changed files alone, or the tree again. */
function showChanged() {
  if (state.side === "changed") showSide("tree")
  else if (git.why) return flash(git.why)
  else showSide("changed")
  state.focus = "tree"
}
/** B: compare with the last commit, or with files.changes.since. */
function nextBase() {
  if (state.side !== "changed") return flash("B is for the list of changed files: M shows it")
  if (!SINCE) return flash("compared with the last commit; files.changes.since in config.json names another one")
  git.ref = git.ref === "HEAD" ? SINCE : "HEAD"
  void readChanges()
  flash(git.ref === "HEAD" ? "compared with the last commit" : `compared with ${SINCE}`)
}

// ── a file's diff ────────────────────────────────────────────────────────────────────────
// It takes the file's place in the reader. The reader goes by lines (marks, jumps, what is on top); there they are the lines
// of the diff, all hunks' together, but for Doc.jump, which stays a line of the file.
type Diff = {
  data: FileDiff; lines: DiffLine[]
  /** Of each hunk, its first line, the first one that changed, and the line after its last. */
  hunks: { from: number; first: number; to: number }[]
  /** How many lines more there are: laying all of them out would take seconds. */
  cut: number
  /** What it was compared with, and its number: a diff that is read again has another one. */
  ref: string; n: number
}
let diffs = 0
/** The line of the file a line of the diff stands for; for a removed one, the line that is there now. */
const fileLine = (diff: Diff, i: number) => (diff.lines.slice(i).find((l) => l.newLine)?.newLine ?? diff.lines.slice(0, i).findLast((l) => l.newLine)?.newLine ?? 1) - 1
/** The other way round: that line, or the first change after it. */
function diffLine(diff: Diff, line: number): number {
  const same = diff.lines.findIndex((l) => l.newLine === line + 1)
  return same >= 0 ? same : (diff.hunks.find((h) => fileLine(diff, h.first) >= line) ?? diff.hunks.at(-1))?.first ?? 0
}

/** Read the open file's diff and show it. `to` is a line of the file to go to in it. Without changes it says so, and `asked`
 *  leaves the file as it is. */
async function readDiff(d: Doc, to = -1, asked = false) {
  const n = ++diffs, ref = git.ref, data = await fileDiff(d.path, { ref })
  if (state.doc !== d || (n !== diffs && !asked)) return
  const said = "error" in data ? data.error : ""
  if (said && d.sig === "gone") { // that it is gone was committed meanwhile
    Object.assign(d, { diff: undefined, say: `${basename(d.path)} was deleted.` })
    return state.select ? undefined : app.redraw()
  }
  if (asked && (said || ("hunks" in data && !data.hunks.length && !data.from))) return flash(said.replace("not in a git project", "not a git project") || `${basename(d.path)}: no changes ${ref === "HEAD" ? "since the last commit" : against()}`)
  const was = d.diff, keep = was && d.mark >= 0 ? fileLine(was, d.mark) : -1
  if (was && was.ref === ref && to < 0 && JSON.stringify(was.data) === JSON.stringify(data)) return
  const lines: DiffLine[] = [], hunks: Diff["hunks"] = [], every = "hunks" in data ? data.hunks : []
  let room = LARGE * MB // characters, and 100 for each line
  for (const h of every) {
    const from = lines.length
    for (const l of h.lines) if ((room -= l.text.length + 100) >= 0) lines.push(l)
    const first = lines.findIndex((l, i) => i >= from && l.kind !== "context")
    if (lines.length > from) hunks.push({ from, first: first < 0 ? from : first, to: lines.length })
  }
  d.diff = { data, lines, hunks, cut: every.reduce((n, h) => n + h.lines.length, 0) - lines.length, ref, n }
  d.mark = keep < 0 ? -1 : diffLine(d.diff, keep)
  d.jump = to
  if (!was) Object.assign(d, { offset: 0, mark: -1, step: 0 })
  if (!state.select) app.redraw()
}
/** Whether a file is shown only as what was removed. */
const isGone = (d: Doc) => d.sig === "gone" && git.files.get(d.path)?.state === "deleted"

/** D: the open file's diff, near the place you were reading, or from there the file again. */
function diffKey() {
  const d = state.doc
  if (!d) return flash("no file is open")
  if (state.narrow) state.focus = "reader"
  if (!d.diff) {
    const line = sourceLines(d) && laid.path === d.path && (d.mark >= 0 || Math.min(d.offset, maxTop()) > 0) ? lineInView(d) : -1
    beforeDiff = { doc: d, offset: d.offset, mark: d.mark }
    return void readDiff(d, line, true)
  }
  if (isGone(d)) return flash(`${basename(d.path)} was deleted: this is all there is of it`)
  leaveDiff(d)
}
/** Where the file was when its diff took its place. */
let beforeDiff: { doc: Doc; offset: number; mark: number } | undefined
/** Show the file again: at the line the diff was at, or where it was when the diff wasn't moved. */
function leaveDiff(d: Doc) {
  const line = d.mark >= 0 || Math.min(d.offset, maxTop()) > 0 ? fileLine(d.diff!, lineInView(d)) : -1, was = beforeDiff?.doc === d ? beforeDiff : undefined
  diffs++
  Object.assign(d, { diff: undefined, mark: was?.mark ?? -1, offset: was?.offset ?? 0 })
  if (line >= 0 && sourceLines(d)) d.jump = line
}
/** The line that was gone to, when it is on the screen; else the one on top. */
function lineInView(d: Doc): number {
  const top = Math.min(d.offset, maxTop()), marked = d.mark >= 0 ? rowOf(d.mark) : -1
  return marked >= top && marked < top + Math.max(1, state.body.rows) ? d.mark : lineOfRow(top)
}

/** The rows of a diff: the old and the new line number, a sign, and the line, with the words that changed standing out. */
function diffRows(d: Doc, w: number, look: (fg: number, bg?: number, bold?: boolean) => number, at: number[]): Line[] {
  const { data, lines, hunks, cut, ref } = d.diff!, note = (t: string): Line => [{ text: truncate(t, w), style: look(C.faint), src: "" } as Span], out: Line[] = []
  if ("binary" in data) return [note(`${basename(d.path)} is binary, so there are no lines to compare.`)]
  if ("error" in data) return [note(data.error)]
  if (data.from) out.push(note(`renamed from ${inRoot(data.from)}`), [])
  if (!lines.length && !cut) out.push(note(data.from ? "The text is the same." : `No changes ${ref === "HEAD" ? "since the last commit" : `since ${ref}`}.`))
  const digits = String(lines.reduce((n, l) => Math.max(n, l.oldLine ?? 0, l.newLine ?? 0), 0)).length, room = Math.max(1, w - 2 * digits - 4)
  let n = 0
  for (const h of hunks) {
    const mine = lines.slice(h.from, h.to), side = mine.some((l) => l.newLine) ? "newLine" as const : "oldLine" as const, all = mine.flatMap((l) => l[side] ?? [])
    const place = `── ${all.length > 1 ? `lines ${all[0]}–${all.at(-1)}` : `line ${all[0]}`} `
    out.push([{ text: place + "─".repeat(Math.max(0, w - widthOf(place))), style: look(C.faint), src: "" } as Span])
    for (const l of mine) {
      at[n++] = out.length
      const c = l.kind === "add" ? ADDED : l.kind === "remove" ? REMOVED : undefined, plain = look(c?.fg ?? C.text, c?.row), strong = look(0xffffff, c?.word, true)
      const text = shown(l.text), src = kept(l.text), pieces: Span[] = []
      let from = 0
      for (const s of l.spans ?? []) { // offsets in the line as it is; a tab is drawn as two columns
        const a = kept(l.text.slice(0, s.start)).length, b = kept(l.text.slice(0, s.end)).length
        pieces.push({ text: text.slice(from, a), src: src.slice(from, a), style: plain }, { text: text.slice(a, b), src: src.slice(a, b), style: strong })
        from = b
      }
      pieces.push({ text: text.slice(from), src: src.slice(from), style: plain })
      const number = (i: number | undefined) => String(i ?? "").padStart(digits), sign = c === ADDED ? "+" : c ? "-" : " "
      const gutter = { text: `${number(l.oldLine)} ${number(l.newLine)} ${sign} `, style: look(c?.fg ?? C.faint, c?.row) }
      for (const row of cutRows(pieces, room, gutter, { ...gutter, text: " ".repeat(2 * digits + 4) }, plain)) {
        const used = row.reduce((n, s) => n + widthOf(s.text), 0)
        out.push(c && used < w ? [...row, { text: " ".repeat(w - used), style: plain, src: "" } as Span] : row)
      }
    }
  }
  if (cut) out.push(note(`… ${cut.toLocaleString("en-US")} more lines aren't shown`))
  return out
}

/** Expand the folders from a root down to `dir`, which is in it, and `dir` too. */
function openTo(root: number, dir: string) {
  let at = ROOTS[root]!
  for (const part of ["", ...relative(at, dir).split(sep)]) {
    at = join(at, part)
    expanded.add(keyOf(root, at))
    list(at)
  }
}

/** Expand the folders above a file and put the cursor on it; false when it isn't in this tree. */
function reveal(file: string): boolean {
  const root = ROOTS.findIndex((r) => isUnder(file, r))
  if (root < 0) return false
  openTo(root, dirname(file))
  state.cur = keyOf(root, file)
  return state.follow = true
}

/** Start the tree at `to` alone, with the cursor on `on`. What was open stays open. */
function setRoot(to: string, on = to) {
  if (placeKey([to]) !== placeKey(ROOTS)) leavePlace()
  const open = [...expanded].map((k) => splitKey(k).path)
  ROOTS.splice(0, ROOTS.length, to)
  expanded.clear()
  for (const path of [...open, to]) expanded.add(keyOf(0, path))
  list(to)
  Object.assign(state, { cur: keyOf(0, on), follow: true })
  notePlace()
  watchRoots()
  watchGit()
  if (server) void previewServer()
}

/** -: start the tree one folder higher, as far as the one the home folder is in. */
function goUp(root: string) {
  const up = dirname(root)
  if (up === root || root === dirname(HOME)) return flash(`the tree doesn't go higher than ${root}`)
  if (hidden(basename(root))) { came.add(root); listings.delete(up) }
  setRoot(up, root)
}

/** ~: start the tree at the home folder. As after enough -, the cursor is on the folder you came from. */
function goHome(root: string) {
  const inside = isUnder(root, HOME) && !relative(HOME, root).split(sep).some(hidden)
  setRoot(HOME, inside ? root : HOME)
  if (inside) openTo(0, dirname(root))
}

/** The keys for what the tree starts at and how much of it is open. They show the tree, also from another list. */
function treeKey(ch: string) {
  if (state.side !== "tree") showSide("tree")
  const r = selected(), at = r ? splitKey(r.key).root : 0, root = ROOTS[at]!
  Object.assign(state, { focus: "tree", filter: "", follow: true })
  if (ch === "-") goUp(root)
  else if (ch === "~") goHome(root)
  else if (ch === ".") {
    if (!r?.dir) flash("put the cursor on a folder: . starts the tree there")
    else if (ROOTS.length === 1 && r.path === root) flash("the tree starts here already")
    else setRoot(r.path)
  } else if (ch === "z") {
    expanded.clear()
    state.cur = keyOf(at, root)
  } else if (!state.doc) flash("no file is open")
  else if (!reveal(state.doc.path)) flash(`${basename(state.doc.path)} isn't in this tree`)
}

// ── finding ──────────────────────────────────────────────────────────────────────────────
// src/search.ts does it, in a thread of its own: a regular expression may run without end, and only a thread can be stopped.
type Query = { q: string; word: boolean; regex: boolean }
type Job = { text?: string; roots?: string[]; query: string; opts: Record<string, unknown> }
/** `hits`: three numbers for each match in a text, its line and where it starts and ends there. */
type Answer = { hits?: Int32Array; items?: SearchItem[]; error?: string; done?: boolean }
const PATIENCE = 2000 // ms without a word from a search after which its pattern is taken for one that never ends
const SEARCHER = `const { parentPort, workerData } = require("node:worker_threads")
import(workerData).then(({ findInText, searchFiles }) => parentPort.on("message", async ({ text, roots, query, opts }) => {
  parentPort.postMessage({}) // it runs: from here on the time counts
  if (text !== undefined) {
    const found = findInText(text, query, opts)
    if ("error" in found) return parentPort.postMessage({ error: "bad pattern: " + found.error, done: true })
    const hits = new Int32Array(found.length * 3)
    for (let i = 0; i < found.length; i++) { hits[i * 3] = found[i].line; hits[i * 3 + 1] = found[i].start; hits[i * 3 + 2] = found[i].end }
    return parentPort.postMessage({ hits, done: true }, [hits.buffer])
  }
  let items = []
  const tell = (done) => { parentPort.postMessage({ items, done }); items = [] }
  const beat = setInterval(tell, 100, false)
  for await (const m of searchFiles(roots, query, opts)) items.push(m)
  clearInterval(beat)
  tell(true)
}))`
/** Runs one search at a time: the next one ends it. */
function searcher(got: (a: Answer) => void) {
  let worker: Worker | undefined, timer: NodeJS.Timeout | undefined, busy = false
  const stop = () => {
    clearTimeout(timer)
    if (busy) { void worker?.terminate(); worker = undefined }
    busy = false
  }
  const fail = (error: string) => { busy = true; stop(); got({ error, done: true }) }
  const wait = (ms: number) => { clearTimeout(timer); timer = setTimeout(fail, ms, "this pattern takes too long: stopped") }
  return {
    stop,
    ask(job: Job) {
      stop()
      if (!worker) {
        const w = worker = new Worker(SEARCHER, { eval: true, workerData: new URL("../search.ts", import.meta.url).href, stdout: true, stderr: true })
        w.unref()
        w.on("message", (a: Answer) => {
          if (worker !== w || !busy) return
          if (a.done) { clearTimeout(timer); busy = false } else wait(PATIENCE)
          got(a)
        })
        w.on("error", (e) => { if (worker === w) fail(`the search failed (${(e as Error).message})`) })
      }
      busy = true
      wait(10_000) // the thread has to start first
      worker.postMessage(job)
    },
  }
}

const NO_HITS = new Int32Array(0), MOST_HITS = 1_000_000
/** The search in the open page. It is live while it has a page: its matches are marked, and n and p go between them. */
const find = {
  doc: undefined as Doc | undefined, q: "", word: false, regex: false,
  /** Which text was searched, and its lines. */
  sig: "", lines: [] as string[],
  hits: NO_HITS, cur: -1, busy: false, error: "",
  /** The match to begin with is the first one from here on. */
  near: { line: 0, column: 0 },
  /** The page has yet to scroll to the current match. */
  go: false,
  /** It is of a match in the list of results: that one's line shows also before the page is searched. */
  listed: false,
}
const hitCount = () => find.hits.length / 3
const hit = (i: number) => ({ line: find.hits[i * 3]!, start: find.hits[i * 3 + 1]!, end: find.hits[i * 3 + 2]! })
/** The first match at a place or after it; as many as there are when there is none. */
function hitFrom(line: number, column = 0): number {
  let lo = 0, hi = hitCount()
  while (lo < hi) { const mid = (lo + hi) >> 1, h = hit(mid); if (h.line < line || (h.line === line && h.start < column)) lo = mid + 1; else hi = mid }
  return lo
}
/** The text whose lines the page's rows go by: the file's, but a web page's own when it is shown as text, and a diff's. */
const searched = (d: Doc) => (d.diff ? d.diff.lines.map((l) => l.text).join("\n") : d.kind === "html" && !d.raw ? d.body : d.source)
const searchedSig = (d: Doc) => [d.version, d.diff?.n, d.kind === "html" && d.raw].join()

const pageSearch = searcher((a) => {
  if (!a.done) return
  Object.assign(find, { busy: false, error: a.error ?? "", hits: a.hits ?? NO_HITS })
  const at = hitFrom(find.near.line, find.near.column)
  find.cur = !hitCount() ? -1 : at < hitCount() ? at : 0
  if (find.go) showHit()
  if (!state.select) app.redraw()
})
/** Search a page, or the text in the editor, from a place in it on. */
function findIn(d: Doc, { q, word, regex }: Query, near: { line: number; column: number }, go = true, listed = false) {
  const sig = searchedSig(d)
  if (!state.edit && find.doc === d && find.sig === sig && !find.busy && hitCount() && find.q === q && find.word === word && find.regex === regex) { // these matches are here already
    const at = hitFrom(near.line, near.column)
    return void Object.assign(find, { near, go, listed, cur: at < hitCount() ? at : 0 })
  }
  if (state.edit || find.doc !== d || find.sig !== sig) {
    // The editor's text without what it doesn't count as text: a byte order mark, and the \r of its line ends.
    const text = state.edit ? state.edit.ed.text().replace(/^\ufeff/, "").replace(/\r\n/g, "\n").replace(/\r/g, " ") : searched(d)
    Object.assign(find, { lines: text.split("\n"), hits: NO_HITS, cur: -1 })
  }
  Object.assign(find, { doc: d, sig, q, word, regex, near, go, listed, error: "", busy: q !== "", ...(listed ? { cur: -1 } : {}) })
  if (q) pageSearch.ask({ text: find.lines.join("\n"), query: q, opts: { word, regex, limit: MOST_HITS } })
  else { pageSearch.stop(); Object.assign(find, { hits: NO_HITS, cur: -1 }) }
}
function endFind() {
  pageSearch.stop()
  Object.assign(find, { doc: undefined, lines: [], hits: NO_HITS, cur: -1, busy: false, error: "", go: false, listed: false })
}
/** Go to the current match: the page does with the next frame, the editor at once. */
function showHit() {
  if (!state.edit) { find.go = true; return }
  const h = hit(find.cur)
  if (find.cur >= 0) state.edit.ed.select(h.line, h.start, h.end)
  find.go = false
}
function stepFind(n: number) {
  if (find.busy) return
  if (!hitCount()) return flash(find.error || `no match for "${find.q}"`)
  find.cur = (find.cur + n + hitCount()) % hitCount()
  if (state.narrow) state.focus = "reader"
  showHit()
}
/** What there is to say of it: "3 of 17". */
const findSays = () => find.error || (!find.q ? "" : find.busy ? "searching…" : !hitCount() ? "no match" : `${find.cur + 1} of ${hitCount().toLocaleString("en-US")}${hitCount() >= MOST_HITS ? "+" : ""}`)

// Where a match is in the page as it is laid out. A line's rows are known by laid.at; the text in them is compared with the
// source: as it is in code and plain text, and in a rendered page as far as it is there as written.
type Cells = { row: number; from: number; to: number }
/** The rows from one known line up to the next one, their text, and where in it each row begins. */
type Region = { first: number; from: number; to: number; text: string; rows: { row: number; at: number }[]; cells: Map<number, Cells[]> }
let placed = { laid: undefined as unknown, hits: NO_HITS, known: [] as { line: number; row: number }[], regions: new Map<number, Region>() }
const isRendered = (d: Doc) => !d.diff && !d.raw && !large(d) && (d.kind === "markdown" || d.kind === "html")

/** The lines that start a row of their own, in order. */
function knownRows(d: Doc) {
  if (placed.laid === laid && placed.hits === find.hits) return placed.known
  const known: typeof placed.known = [], add = (row: number, line: number) => { if (known.at(-1)?.row !== row) known.push({ line, row }) }
  // The frontmatter's first lines are drawn as they are, without the empty ones, and then a row for all the others.
  if (isRendered(d) && laid.at.length && d.skip) find.lines.slice(1, d.skip - 1).forEach((l, i, all) => { if (l.trim()) add(Math.min(FRONT, all.slice(0, i).filter((l) => l.trim()).length), i + 1) })
  laid.at.forEach(add)
  if (!known.length) known.push({ line: 0, row: 0 })
  placed = { laid, hits: find.hits, known, regions: new Map() }
  return known
}
/** Which of the known lines is the last one with `value` or less, by its line or by its row. */
function lastKnown(known: typeof placed.known, by: "line" | "row", value: number): number {
  let lo = 0, hi = known.length - 1
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (known[mid]![by] <= value) lo = mid; else hi = mid - 1 }
  return lo
}
/** A row's own text, without what is only drawn there, and what the source has between it and the row above. */
function rowText(line: Line): { join: string; text: string } {
  let join = "\n", text = ""
  for (const s of line as Span[]) {
    if (s.join !== undefined) { join = s.join; text = "" }
    text += s.src ?? s.text
  }
  return { join, text }
}
/** The columns of a part of that text. */
function columnsOf(line: Line, a: number, b: number): { from: number; to: number } | undefined {
  const all = line as Span[], begin = Math.max(0, all.findLastIndex((s) => s.join !== undefined))
  let col = all.slice(0, begin).reduce((n, s) => n + widthOf(s.text), 0), at = 0, from = -1, to = -1
  for (const s of all.slice(begin)) {
    const own = s.src === "" ? 0 : 1 // text that isn't the page's takes columns only
    for (let i = 0; i < s.text.length;) {
      const c = clusterAt(s.text, i), end = clusterEnd(c)
      if (own && at + end > a && at + i < b) { if (from < 0) from = col; to = col + Math.max(1, clusterWidth(c)) - 1 }
      col += clusterWidth(c)
      i = end
    }
    at += own * s.text.length
  }
  return from < 0 ? undefined : { from, to }
}
function regionAt(d: Doc, i: number): Region {
  const known = knownRows(d), old = placed.regions.get(i)
  if (old) return old
  const first = known[i]!.row, end = known[i + 1]?.row ?? laid.lines.length, rows: Region["rows"] = [], texts: string[] = []
  let length = 0
  for (let row = first; row < end; row++) {
    const { join, text } = rowText(laid.lines[row]!)
    if (!text) continue
    const between = rows.length ? join : ""
    rows.push({ row, at: length + between.length })
    texts.push(between, text)
    length += between.length + text.length
  }
  const r: Region = { first, from: i ? known[i]!.line : 0, to: known[i + 1]?.line ?? find.lines.length, text: texts.join(""), rows, cells: new Map() }
  placed.regions.set(i, r)
  if (isRendered(d)) placeRendered(r)
  return r
}
/** The cells a part of a region's text is in, a piece for each row. */
function cellsAt(r: Region, a: number, b: number): Cells[] {
  const out: Cells[] = []
  let lo = 0, hi = r.rows.length - 1
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (r.rows[mid]!.at <= a) lo = mid; else hi = mid - 1 }
  for (let i = lo; i < r.rows.length && r.rows[i]!.at < b; i++) {
    const { row, at } = r.rows[i]!, c = columnsOf(laid.lines[row]!, a - at, b - at)
    if (c) out.push({ row, ...c })
  }
  return out
}
/** Find all of a region's matches in what is drawn of it: the third "plan" of the source is the third one there. One that
 *  isn't there as written, as with a mark inside it, takes the whole row it must be about at. */
function placeRendered(r: Region) {
  const source = find.lines.slice(r.from, r.to).join("\n"), starts: number[] = [], next = new Map<string, { s: number; r: number }>()
  for (let l = r.from, at = 0; l < r.to; l++) { starts.push(at); at += find.lines[l]!.length + 1 }
  for (let i = hitFrom(r.from); i < hitCount() && hit(i).line < r.to; i++) {
    const h = hit(i), want = find.lines[h.line]!.slice(h.start, h.end), p = starts[h.line - r.from]! + h.start, from = next.get(want) ?? { s: 0, r: 0 }
    let s = source.indexOf(want, from.s), at = from.r < 0 ? -1 : r.text.indexOf(want, from.r)
    while (s >= 0 && s < p) { s = source.indexOf(want, s + 1); if (at >= 0) at = r.text.indexOf(want, at + 1) }
    next.set(want, { s: p + 1, r: at < 0 ? -1 : at + 1 })
    const about = r.rows[Math.min(r.rows.length - 1, Math.floor((p / Math.max(1, source.length)) * r.rows.length))]
    r.cells.set(i, at >= 0 ? cellsAt(r, at, at + want.length) : [{ row: about?.row ?? r.first, from: 0, to: Infinity }])
  }
}
/** Where a match is drawn. */
function cellsOf(d: Doc, i: number): Cells[] {
  const h = hit(i), r = regionAt(d, lastKnown(knownRows(d), "line", h.line)), old = r.cells.get(i)
  if (old) return old
  const line = find.lines[h.line]!, tabs = line.includes("\t") // drawn as two columns
  const a = tabs ? kept(line.slice(0, h.start)).length : h.start, b = tabs ? kept(line.slice(0, h.end)).length : h.end
  const cells = cellsAt(r, a, b), all = cells.length ? cells : [{ row: r.rows[0]?.row ?? r.first, from: 0, to: Infinity }]
  r.cells.set(i, all)
  return all
}

/** Scroll to the match that was gone to: it stands a third from the top. */
function landFind(d: Doc) {
  if (find.doc !== d || !find.go || (find.busy && !find.listed)) return
  if (!find.busy) find.go = false
  const line = find.cur >= 0 ? hit(find.cur).line : find.listed ? find.near.line : -1
  if (line < 0 || said(d)) return
  const row = find.cur >= 0 ? cellsOf(d, find.cur)[0]!.row : rowOf(line)
  Object.assign(d, { mark: line, offset: clamp(row - Math.floor(state.body.rows / 3), 0, maxTop()) })
}
function drawHits(frame: Frame, d: Doc, area: Rect, top: number, s: Style) {
  if (find.doc !== d || !hitCount()) return
  const known = knownRows(d), last = known[lastKnown(known, "row", top + area.rows - 1) + 1]?.line ?? Infinity
  const mark = (i: number, style: number) => { for (const c of cellsOf(d, i)) if (!spotOf(laid.lines[c.row])) restyle(frame, area, c.row - top, c.from, c.to, style) }
  const at = lastKnown(known, "row", top)
  for (let i = hitFrom(at ? known[at]!.line : 0); i < hitCount() && hit(i).line < last; i++) if (i !== find.cur) mark(i, s(C.text, 0x54461a))
  if (find.cur >= 0) mark(find.cur, s(C.bg, C.code, { bold: true }))
}

// ── the prompt ──
/** The line in the footer that takes what to look for, in the page or in the project. It takes every key while it is open. */
const prompt = {
  on: "" as "" | "page" | "project", value: "", cursor: 0, word: false, regex: false,
  /** The value is the one from before: the first letter takes its place. */
  old: false,
  timer: undefined as NodeJS.Timeout | undefined,
}
const editing = createTextEditing()
function openPrompt(on: "page" | "project") {
  const d = state.doc
  if (on === "page") {
    if (!d) return flash("no file is open")
    if (said(d)) return flash("this file isn't shown, so there is nothing to search")
    if (isPicture(d)) return flash("a picture has no text to search")
    const top = Math.min(d.offset, maxTop()), live = find.doc === d && find.q
    if (!live) find.near = { line: state.edit ? state.edit.ed.line - 1 : laid.path === d.path && top > 0 ? lineOfRow(top) : 0, column: 0 }
    else if (find.cur >= 0) { const h = hit(find.cur); find.near = { line: h.line, column: h.start } }
    if (live || state.edit) Object.assign(prompt, { value: find.q, word: find.word, regex: find.regex })
    else Object.assign(prompt, { value: "", word: false, regex: false })
    state.focus = "reader"
  } else {
    if (state.side !== "results") showSide("results")
    Object.assign(prompt, { value: results.q, word: results.word, regex: results.regex })
    state.focus = "tree"
  }
  Object.assign(prompt, { on, cursor: prompt.value.length, old: prompt.value !== "" })
  Object.assign(state, { typing: false, flash: "", ...(on === "project" ? { filter: "" } : {}) })
}
/** Close it. What it found stays, but not without a query. */
function closePrompt() {
  if (prompt.timer) runPrompt()
  const was = prompt.on
  prompt.on = ""
  if (was === "page" && !find.q) endFind()
}
/** Search for what it says now. */
function runPrompt() {
  clearTimeout(prompt.timer)
  prompt.timer = undefined
  const query = { q: prompt.value, word: prompt.word, regex: prompt.regex }
  if (prompt.on === "project") findInProject(query)
  else if (state.doc) findIn(state.doc, query, find.near)
}
function promptKey(key: Key, ch: string): boolean {
  const is = (k: string) => matchesShortcut(key, k), page = prompt.on === "page"
  const run = () => { clearTimeout(prompt.timer); prompt.timer = setTimeout(() => { runPrompt(); app.redraw() }, page ? 80 : 200) }
  const step1 = (n: number) => { if (prompt.timer) runPrompt(); else if (page) stepFind(n); else step(n) }
  if (is("ctrl+c")) return false
  if (is("escape")) {
    clearTimeout(prompt.timer)
    Object.assign(prompt, { on: "", timer: undefined })
    if (page) endFind()
    else showSide("tree")
  } else if (is("enter")) {
    if (page) step1(1)
    else if (prompt.timer) runPrompt()
    else if (selected()) { prompt.on = ""; activate(selected(), "enter") }
  } else if (key.name === "newline") { if (page) step1(-1) } // shift+enter
  else if (is("up")) step1(-1)
  else if (is("down")) step1(1)
  else if (is("tab")) closePrompt()
  else if (is("alt+w") || is("alt+r")) {
    if (is("alt+w")) prompt.word = !prompt.word
    else prompt.regex = !prompt.regex
    prompt.old = false
    if (prompt.value) run()
  } else {
    if (prompt.old && (ch || key.name === "paste" || is("backspace"))) Object.assign(prompt, { value: "", cursor: 0 })
    const to = editing.edit(prompt, key.name === "paste" ? { ...key, text: key.text.replace(/\s*[\r\n][^]*$/, "") } : key) // its first line
    if (!to) return false
    const changed = to.value !== prompt.value || prompt.old
    Object.assign(prompt, { value: to.value, cursor: to.cursor, old: false })
    if (changed) run()
  }
  return true
}
/** The prompt in the footer's place, with its keys as far as they fit, and what was found at the right. */
function drawPrompt(frame: Frame, y: number, w: number, s: Style) {
  const page = prompt.on === "page", says = page ? findSays() : resultsSay(), bad = page ? find.error : results.error
  const flags = [prompt.word ? "whole word" : "", prompt.regex ? "regular expression" : ""].filter(Boolean).join(", ")
  const lead = `${page ? "find" : `find in ${pathTail(ROOTS.map(tilde).join(" + "), Math.max(8, w >> 2))}`}${flags ? ` (${flags})` : ""}: `
  let x = text(frame, 1, y, lead, s(C.accent, C.bg, { bold: true }))
  const room = Math.max(4, w - x - widthOf(says) - 4), before = nameTail(prompt.value.slice(0, prompt.cursor), room), look = s(C.text, C.bg, { inverse: prompt.old })
  x = text(frame, x, y, before, look)
  x = text(frame, x, y, "▏", s(C.accent))
  x = text(frame, x, y, truncate(prompt.value.slice(prompt.cursor), Math.max(0, w - x - widthOf(says) - 3)), look)
  const keys = page ? ["⏎ next", "⇧⏎ previous", "esc ends", "⇥ to the page", "alt+w whole word", "alt+r regular expression"] : ["↑↓ move", "⏎ go there", "esc tree", "⇥ to the list", "alt+w whole word", "alt+r regular expression"]
  while (keys.length && x + 3 + widthOf(keys.join(" · ")) > w - widthOf(says) - 3) keys.pop()
  text(frame, x + 3, y, keys.join(" · "), s(C.faint))
  if (says) text(frame, Math.max(1, w - widthOf(says) - 1), y, truncate(says, w - 2), s(bad ? REMOVED.fg : C.accent, C.bg, { bold: true }))
}

// ── the project ──
const PER_FILE = 50, MOST = 2000
/** The last search across the project: it stays until the next one. */
const results = { q: "", word: false, regex: false, items: [] as FileMatch[], groups: [] as FileGroup[], busy: false, cut: false, error: "" }
const matchKey = (m: FileMatch) => `${m.path}\0${m.line}:${m.column}`
const projectSearch = searcher((a) => {
  const first = !results.items.length
  for (const m of a.items ?? []) {
    if ("error" in m) results.error = `bad pattern: ${m.error}`
    else if ("truncated" in m) results.cut = true
    else results.items.push(m)
  }
  if (a.error) results.error = a.error
  if (a.done) results.busy = false
  if (!a.items?.length && !a.done) return
  results.groups = groupByFile(results.items)
  if (first && results.items[0]) {
    state.curs.results = matchKey(results.items[0])
    if (state.side === "results") Object.assign(state, { cur: state.curs.results, follow: true })
  }
  if (state.side === "results" && !state.select) app.redraw()
})
/** Search the files the tree shows. */
function findInProject(query: Query) {
  Object.assign(results, query, { items: [], groups: [], busy: query.q !== "", cut: false, error: "" })
  Object.assign(state, { idx: 0, treeTop: 0 })
  if (query.q) projectSearch.ask({ roots: ROOTS, query: query.q, opts: { word: query.word, regex: query.regex, ignore: CFG.ignore, maxSize: MAX, limit: MOST, perFile: PER_FILE } })
  else projectSearch.stop()
}
function resultsSay(): string {
  const n = results.items.length, m = results.groups.length
  const found = `${results.cut && n >= MOST ? "first " : ""}${n.toLocaleString("en-US")} match${n === 1 ? "" : "es"} in ${m} file${m === 1 ? "" : "s"}`
  return results.error || (!results.q ? "" : results.busy ? `searching…${n ? ` ${found}` : ""}` : n ? found : "no match")
}
/** R: the results again, or the tree. */
function showResults() {
  if (!results.q) return flash("nothing was searched for yet: S does")
  showSide(state.side === "results" ? "tree" : "results")
  state.focus = "tree"
}
/** Show a row of the results in the open file, which is its own: the match, or the file's first one. */
function showMatch(r: Row) {
  const d = state.doc, m = r.match ?? results.groups.find((g) => g.path === r.path)?.matches[0]
  if (!d || !m || d.path !== r.path || said(d)) return
  if (d.kind === "html") d.raw = true // a match counts the lines of the source
  d.diff = undefined
  findIn(d, results, { line: m.line, column: m.column }, true, true)
}

// ── places ───────────────────────────────────────────────────────────────────────────────
/** What the tree starts at, and the last file that was open there. */
type Place = { roots: string[]; file?: string }
/** A place as it was left in this run. */
type Left = { open: string[]; cur: string; file?: { path: string; raw: boolean; offset: number } }
const placeKey = (roots: string[]) => roots.join("\0")
const left = new Map<string, Left>()
/** Where the tree started before it started here, for `. */
let before: string[] | undefined
const PLACES = join(STATE_DIR, "files-places.json"), KEEP = 20 // places.json is where the views open (src/place.ts)

/** The places used lately, the newest first, from this run and earlier ones. */
function places(): Place[] {
  try {
    const all: unknown = JSON.parse(readFileSync(PLACES, "utf8"))
    return Array.isArray(all) ? all.filter((p) => Array.isArray(p?.roots) && p.roots.length && [...p.roots, p.file ?? ""].every((x) => typeof x === "string")) : []
  } catch { return [] }
}
/** Put this place first in that list, with the file that is open, if it is one of its own. */
function notePlace() {
  const key = placeKey(ROOTS), all = places(), open = state.doc?.path
  const file = open && ROOTS.some((r) => isUnder(open, r)) ? open : all.find((p) => placeKey(p.roots) === key)?.file
  try {
    mkdirSync(STATE_DIR, { recursive: true })
    const temp = `${PLACES}.${process.pid}` // renamed, so another view never reads half of it
    writeFileSync(temp, JSON.stringify([{ roots: ROOTS, file }, ...all.filter((p) => placeKey(p.roots) !== key)].slice(0, KEEP), null, 2))
    renameSync(temp, PLACES)
  } catch {} // without it, only the places of this run are lost
}
/** The tree is about to start somewhere else: keep how this place looks. */
function leavePlace() {
  const d = state.doc
  before = [...ROOTS]
  left.set(placeKey(ROOTS), { open: [...expanded], cur: state.cur, file: d && { path: d.path, raw: d.raw, offset: d.offset } })
  notePlace()
}
const placeName = (roots: string[]) => (roots.length > 1 ? `${roots.length} folders` : roots[0] === HOME ? "~" : basename(roots[0]!) || roots[0]!)

/** Start the tree at a place again, as it was left in this run, else open down to `file`. */
function goTo(to: string[], file?: string) {
  const roots = to.filter(isDir), was = roots.length === to.length ? left.get(placeKey(to)) : undefined
  if (!roots.length) return flash(`${tilde(to[0]!)} isn't there any more`)
  if (state.side !== "tree") showSide("tree")
  leavePlace()
  ROOTS.splice(0, ROOTS.length, ...roots)
  expanded.clear()
  for (const key of was?.open ?? roots.map((r, i) => keyOf(i, r))) expanded.add(key)
  roots.forEach(list)
  Object.assign(state, { cur: was?.cur ?? keyOf(0, roots[0]!), focus: "tree", filter: "", typing: false, follow: true })
  // The list may know of a later file than the one it was left with here: another view can have been there since.
  const open = file && file !== was?.file?.path ? { path: file, raw: false, offset: 0 } : was?.file
  if (open && open.path !== state.doc?.path && stat(open.path)) {
    Object.assign(openFile(open.path), { raw: open.raw, offset: open.offset })
    if (open !== was?.file) reveal(open.path)
  }
  notePlace()
  watchRoots()
  watchGit()
  if (server) void previewServer()
}

/** `: the place before this one, and from there back here. */
function swapPlace() {
  if (!before) return flash("the tree hasn't started anywhere else yet")
  const to = before
  leave(() => goTo(to))
}

/** P: the places used lately, but not this one; ⏎ goes to one. */
function listPlaces() {
  const here = placeKey(ROOTS), all = places().filter((p) => placeKey(p.roots) !== here && p.roots.some(isDir))
  if (!all.length) return flash("no other place was used yet")
  openList(`PLACES · ${all.length}`, "", "go there", all.map(({ roots, file }): Choice => {
    const root = file && roots.find((r) => isUnder(file, r)), note = root && stat(file) ? relative(root, file) : ""
    return { text: roots.map(tilde).join(" + "), note, act: () => leave(() => goTo(roots, file)) }
  }))
}

// ── the open file ────────────────────────────────────────────────────────────────────────
type Doc = {
  /** An SVG is a picture that is shown as its source: nothing here can draw it. */
  path: string; kind: "markdown" | "html" | "code" | "text" | "image" | "svg"; raw: boolean; offset: number
  /** The kind its name says. `kind` is what it is shown as: text for a large file. */
  own: Doc["kind"]
  /** What the file looked like at the last read; "" before the first one. */
  sig: string; version: number; at: number; size: number; seen: boolean
  source: string; front: string[]
  /** The markdown to render: the source without its frontmatter, or an HTML page as markdown. */
  body: string; count: number
  /** Lines of the source before the body. A "line" below is a source line, or in an HTML page a line of its body. */
  skip: number
  page?: Page; outline?: { heads: Heading[]; links: Link[]; images: Link[] }
  /** Asked for since the last frame: the line to go to (-1: none), and how many headings on (+) or back (-). */
  jump: number; step: number
  /** Changed while its end was on the screen: with the next frame, the new end is. */
  toEnd?: boolean
  /** The line last jumped to, marked in the margin until you scroll; -1 for none. */
  mark: number
  /** Shown because the list's cursor rested on it, and not looked at in the reader since: ⌫ doesn't come back to it. */
  passed?: boolean
  /** Why the file isn't shown, in one line. */
  say: string
  /** Shown in place of the file. */
  diff?: Diff
}
/** Why nothing is shown, in one line: a diff shows also of a file that can't be. */
const said = (d: Doc) => (d.diff ? "" : d.say)

/** What a file is, by its name. */
function kindByName(path: string): Doc["kind"] {
  const ext = extname(path).toLowerCase()
  return MARKDOWN.has(ext) ? "markdown" : HTML.has(ext) ? "html" : ext === ".svg" ? "svg" : IMAGE.has(ext) ? "image" : CODE.has(ext) || CODE_NAMES.has(basename(path)) ? "code" : "text"
}

/** Open a file, remembering the one it replaces for Backspace. */
function openFile(path: string, remember = true): Doc {
  const was = state.doc
  if (following.next === path) following.next = ""
  if (was?.path === path) return was
  following.byHand = Date.now()
  if (was && remember && !was.passed) state.back = [...state.back.slice(-99), { path: was.path, raw: was.raw, offset: was.offset }]
  const kind = kindByName(path), d: Doc = { path, kind, own: kind, raw: false, offset: 0, sig: "", version: 0, at: 0, size: 0, seen: false, source: "", front: [], body: "", count: 0, skip: 0, jump: -1, step: 0, mark: -1, say: "" }
  load(d)
  state.doc = d
  // Of a deleted file there is only its diff. In the list of changed files the next one shows as the one before did.
  if (isGone(d)) d.say = `${basename(path)} was deleted.`
  if (isGone(d) || (was?.diff && state.side === "changed" && git.files.has(path))) void readDiff(d)
  return d
}

/** Backspace: the file that was open before this one, where it was left. */
function goBack() {
  if (!state.back.length) return flash("no file was open before this one")
  leave(() => {
    const was = state.back.pop()!
    Object.assign(openFile(was.path, false), { raw: was.raw, offset: was.offset })
    showOpen()
  })
}

let resting: NodeJS.Timeout | undefined
/** The list's cursor moved: show the file it is on, once it rests there. */
function rest() {
  clearTimeout(resting)
  resting = setTimeout(() => { showRested(); app.redraw() }, REST)
}
/** Show it now. The focus stays in the list. Not where only one of the two shows, and never in place of the editor. */
function showRested() {
  if (!resting) return
  clearTimeout(resting)
  resting = undefined
  const r = selected(), last = state.back.at(-1)
  if (!r || r.dir || state.focus !== "tree" || state.narrow || state.edit) return
  if (r.path === state.doc?.path) {} // it shows
  else if (state.doc?.passed && last?.path === r.path) { // on the file this walk through the list began at: as it was left
    state.back.pop()
    Object.assign(openFile(r.path, false), { raw: last.raw, offset: last.offset })
  } else openFile(r.path).passed = true
  if (state.side === "results") showMatch(r)
}

/** J and K: the next or previous file in the list's order, from the open one, or in the list from the cursor. */
function stepFile(n: 1 | -1) {
  const stop = (r: Row) => !r.dir && !r.match, all = rows(), files = all.filter(stop), d = state.doc
  let at = cursor(all)
  if (all[at]?.match) at = all.findIndex((r) => r.path === all[at]!.path) // the row of its file
  if (state.focus === "reader" && d && all[at]?.path !== d.path) {
    // In a folder that is closed, the file is where that folder is.
    const row = all.findIndex((r) => r.path === d.path), i = row >= 0 ? row : all.findLastIndex((r) => r.dir && isUnder(d.path, r.path))
    if (i >= 0) at = i
  }
  const to = n > 0 ? all.findIndex((r, i) => i > at && stop(r)) : all.findLastIndex((r, i) => i < at && stop(r))
  if (to < 0) return flash(`no file ${n > 0 ? "after" : "before"} this one${state.filter ? ` matches "${state.filter}"` : state.side !== "tree" ? "" : " in the open folders"}`)
  const r = all[to]!, go = () => {
    openFile(r.path)
    Object.assign(state, { cur: r.key, follow: true })
    if (state.narrow) state.focus = "reader"
    if (state.side === "results") showMatch(r)
    say(`${files.indexOf(r) + 1} of ${files.length} · ${basename(r.path)}`)
  }
  if (r.path === state.edit?.doc.path) go() // the file that is being edited
  else leave(go)
}

/** Go to the reader, with the left pane's cursor on the open file. */
function showOpen() {
  state.focus = "reader"
  pointAt(state.doc?.path)
}

// ── following ────────────────────────────────────────────────────────────────────────────
const QUIET = 5000, READING = 30_000 // ms after a key, and after opening a file by hand, in which the page is yours
const TYPES = new Set<string>(Array.isArray(CFG.followTypes) ? CFG.followTypes : [])
const typeOf = (path: string) => { const kind = kindByName(path); return kind === "image" || kind === "svg" ? "pictures" : kind }
const following = {
  on: argv().includes("--follow") || (CFG.follow === true && !argv().includes("--no-follow")),
  /** The folders being watched, and what ends that. */
  roots: "", watch: undefined as { close(): void } | undefined,
  /** A file that was written while the page was in use: it waits here. */
  next: "",
  /** When a key was last pressed, and the open file opened by hand; 0 for one that following opened. */
  key: 0, byHand: 0,
}

/** Watch the folders the tree starts at now, or none when following is off. */
function watchRoots() {
  const roots = following.on ? placeKey(ROOTS) : ""
  if (roots === following.roots) return
  following.watch?.close()
  following.roots = roots
  if (!ROOTS.some((r) => isUnder(following.next, r))) following.next = ""
  following.watch = roots ? watchFiles([...ROOTS], { wants: (p) => TYPES.has(typeOf(p)), fits: showsWell, ignore: CFG.ignore, also: CFG.followAlso, every: RECENT_EVERY }, written) : undefined
}
/** Whether the page can show a file: not one that is too large, and not a binary one that has no name for what it is. */
function showsWell(f: RecentFile): boolean {
  const type = typeOf(f.path)
  if (type === "pictures") return f.size <= MAX_IMAGE
  if (f.size > MAX * MB) return false
  if (type !== "text") return true
  try {
    const fd = openSync(f.path, "r"), head = Buffer.alloc(4096)
    try { return !head.subarray(0, readSync(fd, head)).includes(0) } finally { closeSync(fd) }
  } catch { return false }
}

/** A file was written: show it, unless the page is in use. The open one is only read again, and so is a picture in it. */
function written(f: RecentFile) {
  changedOnDisk()
  if (f.path === state.doc?.path) { if (!state.select) reload(state.doc) }
  else if (state.doc && inline.doc === state.doc && !state.doc.raw && inline.facts.has(f.path)) checkFacts()
  else { following.next = f.path; showNext() }
  if (!state.select) app.redraw()
}
/** Whether someone is at work on what shows now, so that nothing may take its place. */
function inUse(): boolean {
  const now = Date.now(), d = state.doc
  return !!state.edit || !!state.sel || !!state.drag || state.select || !!state.list || state.help || state.typing || !!prompt.on || !!find.doc || state.side === "results" || !!d?.diff || now - following.key < QUIET
    || (!!d && now - following.byHand < READING && Math.min(d.offset, maxTop()) > 0)
}
/** Open the file that waits, once nothing speaks against it. */
function showNext() {
  if (following.next && !stat(following.next)) following.next = ""
  if (following.next && !inUse()) openNext()
}
/** Open it now, with the tree open down to it. The focus stays where it is, but in a narrow pane the page shows. */
function openNext(byHand = false) {
  const path = following.next
  if (!path) return
  following.next = ""
  if (state.doc) state.doc.passed = false // b comes back to it, also when only the cursor rested on it
  openFile(path)
  if (!byHand) following.byHand = 0
  Object.assign(state, { filter: "", typing: false })
  if (state.narrow || byHand) state.focus = "reader"
  if (state.side === "changed") return void pointAt(path)
  if (state.side === "recent") { // on top of the newest files, without reading them all again
    const st = stat(path)
    if (st && (IMAGE.has(extname(path).toLowerCase()) || kindByName(path) === "markdown" || kindByName(path) === "html")) newest.files = [{ path, mtimeMs: st.mtimeMs, size: st.size }, ...newest.files.filter((f) => f.path !== path)]
    if (newest.files.some((f) => f.path === path)) Object.assign(state, { cur: path, follow: true })
    return
  }
  // A folder the tree leaves out, but files.followAlso doesn't, comes into it.
  const root = ROOTS.find((r) => isUnder(path, r))
  for (let dir = dirname(path); root && isUnder(dir, root); dir = dirname(dir)) if (hidden(basename(dir)) && !came.has(dir)) { came.add(dir); listings.delete(dirname(dir)) }
  reveal(path)
}
/** What the footer says of a file that waits. Where Enter is something else, only its name. */
const news = (enter = true) => (following.next ? `new: ${truncate(basename(following.next), 40)}${enter ? " · ⏎ opens" : ""}` : "")

/** F, when no file waits: turn following on or off. */
function followKey() {
  following.on = !following.on
  watchRoots()
  flash(following.on ? "following: a file that is written here opens by itself" : "not following any more")
}

/** Read the open file again if it changed. While following, a page that shows its end goes on to the new one. */
function reload(d: Doc) {
  const atEnd = following.on && laid.path === d.path && maxTop() > 0 && d.offset === maxTop(), version = d.version
  load(d)
  if (d.version === version) return
  changedOnDisk()
  if (d.diff) void readDiff(d)
  else if (atEnd) d.toEnd = true
}

/** The page's headings and links. Only markdown and HTML pages have them. */
function outline(d: Doc) {
  if (d.outline) return d.outline
  const page = d.kind === "markdown" || d.kind === "html"
  // The empty line on top keeps a page that opens with a --- rule from being read as frontmatter.
  const text = "\n" + pageOf(d).clean
  const at = <T extends { line: number }>(all: T[]) => all.map((x) => ({ ...x, line: x.line - 1 + d.skip }))
  return d.outline = { heads: page ? at(headings(text)) : [], links: page ? at(links(text, d.path)) : [], images: d.kind === "markdown" ? at(imagesIn(text, d.path)) : [] }
}

/** A markdown page's images, as links to them. links() leaves images out: written as links, they are what it finds more
 *  of. An image inside a link stands for itself here. */
function imagesIn(text: string, file: string): Link[] {
  const alone = text.replace(/\[(!\[[^[\]]*\]\([^()\s]*(?:\s+"[^"\n]*")?\))\]\([^()\s]*\)/g, "$1"), rest = links(alone, file)
  return links(alone.replaceAll("![", "["), file).filter((l) => {
    if (rest[0] && rest[0].line === l.line && rest[0].target === l.target && rest[0].text === l.text) { rest.shift(); return false }
    // ![[shot.png]]: links() takes the name for a page's.
    if (l.path && isImage(l.path.replace(/\.md$/, ""))) l.path = l.path.replace(/\.md$/, "")
    return l.kind === "url" || (!!l.path && isImage(l.path))
  })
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
  if (d.diff) leaveDiff(d)
  if (d.kind === "html") d.raw = false // its lines are the rendered page's
  d.jump = line
}

/** Shown as it is, because of its size. */
const large = (d: Doc) => d.own !== "image" && d.size > LARGE * MB && !d.say
const size = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`)

/** Read the file again if it changed. It is looked up by path each time, so a replaced file is just a changed one. */
function load(d: Doc) {
  const st = stat(d.path), sig = signOf(st)
  if (sig === d.sig) return
  const name = basename(d.path)
  Object.assign(d, { sig, version: d.version + 1, at: st?.mtimeMs ?? 0, size: st?.size ?? 0, source: "", front: [], body: "", count: 0, skip: 0, page: undefined, outline: undefined, mark: -1, say: "" })
  if (!st) { d.say = d.seen ? `${name} was deleted. It shows here again if it comes back.` : `There is no ${name} here yet. It shows when it appears.`; return }
  d.seen = true
  if (!st.isFile()) { d.say = `${name} isn't a regular file, so it isn't shown.`; return }
  if (d.kind === "image") { // read in a thread of its own, when it is drawn
    if (st.size > MAX_IMAGE) d.say = `${name} is ${size(st.size)}. Pictures over 64 MB aren't shown here: o opens it.`
    else describe(d)
    return
  }
  if (st.size > MAX * MB) { d.say = `${name} is ${size(st.size)}. Text over ${MAX} MB isn't shown here (files.maxSize in config.json).`; return }
  d.kind = large(d) ? "text" : d.own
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
  const fm = d.kind === "markdown" ? d.source.match(FRONTMATTER) : null
  if (fm) { d.front = fm[1]!.split("\n").filter((l) => l.trim()); d.body = d.source.slice(fm[0].length); d.skip = fm[0].split("\n").length - 1 }
}

// ── a page's blocks ──────────────────────────────────────────────────────────────────────
// tui's markdown renderer lays out whole pages, but it moves a long path to a line of its own and squeezes tables
// without end. So the blocks are read and laid out here, and tui reads the text in them: bold, code, links.
type Page = { blocks: Block[]; /** The body with its comments taken out, line for line. */ clean: string }
const BULLETS = ["•", "◦", "▪"]

/** The open page as blocks; none for code and plain text. */
function pageOf(d: Doc): Page {
  if (d.page) return d.page
  if (d.kind !== "markdown" && d.kind !== "html") return d.page = { blocks: [], clean: "" }
  const src = pageLines(d.body, d.kind === "markdown"), clean: string[] = Array(d.body.split("\n").length).fill("")
  for (const { t, n } of src) clean[n] = t
  d.page = { blocks: [], clean: clean.join("\n") }
  // A line of images inside a paragraph stands on its own, as with an empty line before and after it.
  const drawn = new Set(INLINE && d.kind === "markdown" ? outline(d).images.map((l) => l.line - d.skip) : [])
  d.page.blocks = blocksOf(src.flatMap((l) => (drawn.has(l.n) && imageLine(l.t) ? [{ t: "", n: l.n }, l, { t: "", n: l.n }] : [l])))
  return d.page
}
/** Every block of a page, the ones in quotes and lists after the one they are in. */
function* everyBlock(blocks: Block[]): Generator<Block> {
  for (const b of blocks) {
    yield b
    if (b.k === "quote") yield* everyBlock(b.kids)
    if (b.k === "list") for (const item of b.items) yield* everyBlock(item.kids)
  }
}
/** A web page that is mostly layout: many texts under four words, and hardly a sentence. Headings and tables don't count. */
function mostlyLayout(blocks: Block[]): boolean {
  let short = 0, sentences = 0
  for (const b of everyBlock(blocks)) for (const part of b.k === "text" ? b.parts : []) {
    const said = part.replace(/\]\([^()\s]*\)/g, "]"), words = said.match(/[\p{L}\p{N}][\p{L}\p{N}'’.,-]*/gu)?.length ?? 0
    if (words > 0 && words < 4) short++
    else if (words >= 6 && /[.!?…]["”’)*_]*$/.test(said)) sentences++
  }
  return short >= 12 && short >= sentences * 4
}

// ── laying a file out ────────────────────────────────────────────────────────────────────
const MD_THEME: Theme = { ...defaultTheme, primary: { fg: hex(C.accent), bold: true }, heading: { fg: "#ffffff", bold: true }, muted: { fg: hex(C.faint) }, code: { fg: hex(C.code), bg: hex(C.card) }, link: { fg: hex(C.accent), underline: true } }

const SEPARATORS = "/-_."
/** How much of all[from, end) fits in `room` columns: up to `to`. `cut` is the last place in it after a / - _ or . that
 *  isn't between two digits, `digits` the last one that is; 0 for none. */
function measure(all: string, from: number, end: number, room: number) {
  let to = from, width = 0, cut = 0, digits = 0
  while (to < end) {
    const c = clusterAt(all, to)
    if (width + clusterWidth(c) > room) break
    width += clusterWidth(c)
    to = clusterEnd(c)
    if (to - from < 3 || end - to < 2 || !SEPARATORS.includes(all[to - 1]!) || SEPARATORS.includes(all[to]!)) continue
    if (all[to - 1] !== "/" && /\d/.test(all[to - 2]!) && /\d/.test(all[to]!)) digits = to
    else cut = to
  }
  return { to, width, cut, digits }
}

/** Text in rows of at most `w` columns, each as full as it gets; every row but the first says how it goes on. A word of up to `keep` columns that doesn't fit goes to
 *  the next row whole. A longer one, a path or a URL, is cut after a / - _ or .; one without any goes to the next row
 *  too, and is cut at the edge only when it is wider than a row. */
function fill(spans: Line, w: number, keep = Math.min(16, Math.floor(w / 3))): Line[] {
  const all = spans.map((s) => s.text).join(""), starts: number[] = [], rows: Line[] = []
  spans.reduce((n, s) => { starts.push(n); return n + s.text.length }, 0)
  let row: Span[] = [], used = 0, p = 0, join: string | undefined
  const add = (from: number, to: number) => {
    while (from < to) {
      while (p + 1 < spans.length && starts[p + 1]! <= from) p++
      const end = Math.min(to, starts[p + 1] ?? all.length), style = spans[p]!.style, last = row.at(-1)
      if (last?.style === style) last.text += all.slice(from, end)
      else row.push({ text: all.slice(from, end), style, ...(row.length || join === undefined ? {} : { join }) })
      from = end
    }
  }
  for (const m of all.matchAll(/[^ \t\n]+/g)) {
    const end = m.index + m[0].length
    for (let at = m.index; at < end;) {
      const space = used && at === m.index ? 1 : 0, room = w - used - space, here = measure(all, at, end, room)
      let to = here.to
      if (to < end) {
        const own = measure(all, at, end, w) // on a row of its own
        if (used && measure(all, at, end, keep).to === end) to = at
        else if (here.cut) to = here.cut
        else if (own.to === end) to = at
        else if (here.digits) to = here.digits
        else if (used && (own.cut || room < 4)) to = at
      }
      if (to === at && !used) to = clusterEnd(clusterAt(all, at)) // a character wider than the row
      if (to > at) { add(at - space, to); used += space + measure(all, at, to, Infinity).width }
      at = to
      if (at < end) { rows.push(row); row = []; used = 0; join = at === m.index ? " " : "" }
    }
  }
  if (row.length || !rows.length) rows.push(row)
  return rows
}

/** The page's rows. `at` gets the row each block starts on, by its line. */
function pageRows(frame: Frame, d: Doc, w: number, at: number[]): Line[] {
  const style = (i: StyleInput) => frame.styles.style({ ...i, bg: i.bg ?? hex(C.bg) })
  /** A way to draw text: tui's inline markdown over a base style. Bold and italic have a colour too: not every font has them. */
  const look = (base: StyleInput) => {
    const own = (i: StyleInput) => style({ ...i, bold: i.bold || base.bold, fg: i.fg ?? base.fg ?? (i.bold ? "#ffffff" : i.italic ? hex(C.italic) : hex(C.text)) })
    return { plain: own({}), md: createMarkdown({ ...frame.styles, style: own }, MD_THEME) }
  }
  type Look = ReturnType<typeof look>
  const body = look({}), quoted = look({ fg: hex(C.sub) }), strong = look({ bold: true, fg: "#ffffff" }), title = look({ bold: true, fg: hex(C.accent) })
  const faint = style({ fg: hex(C.faint) }), rule = style({ fg: hex(C.rule) }), code = style({ fg: hex(C.code) }), blank = style({})
  const gapOf = (n: number): Line[number] => ({ text: " ".repeat(n), style: blank })

  /** Text on one row, however long. The mark in front keeps tui from reading "- a" or "# 5" in a table cell as a block. */
  const inline = (source: string, look: Look): Line => {
    if (source.length > LONG) {
      // Without the renderer nothing takes out the backslashes htmlToMarkdown wrote.
      const t = d.kind === "html" ? source.replace(/\\([!-/:-@[-`{-~]|$)/g, "$1") : source
      return [{ text: t.replace(/\s+/g, " "), style: look.plain }]
    }
    const [first, ...rest] = look.md.lines("\u2060" + source, 1e9)[0]!
    return [{ ...first!, text: first!.text.slice(1) }, ...rest].filter((s) => s.text)
  }
  /** A text's lines, cut at each <br>. A [[wiki link]] is shown as its name, a picture as [image: its text]. */
  const parts = (source: string): string[] => {
    if (d.kind === "html" || source.length > LONG || !/<br|\[\[|!\[/i.test(source)) return [source]
    return source.replace(/\\[\s\S]|(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)|<br\s*\/?>|(!?)\[\[([^[\]|]+)(?:\\?\|([^[\]]*))?\]\]|!\[([^[\]]*)\]\([^()]*\)/gi, (m, _, image, page, name, alt) =>
      image && isImage(page.trim()) ? `\\[image: ${page.trim()}\\]` : page ? image + `[${(name || page).trim()}](#)` : alt !== undefined ? `\\[image${alt ? ": " + alt : ""}\\]` : /^<br/i.test(m) ? "\n" : m).split("\n").map((t) => t.trim())
  }
  const flow = (source: string, look: Look, w: number, keep?: number) => parts(source).flatMap((t) => fill(inline(t, look), w, keep))
  const prefixed = (rows: Line[], first: Line[number], rest: Line[number]): Line[] => rows.map((r, i) => [i ? rest : first, ...r])

  /** A line of images: each one drawn where it stands, over its text, or as text with why it isn't drawn. */
  const pictures = (all: string[], look: Look, w: number): Line[] => {
    const out: Line[][] = [], words: { t: string; why: string }[] = []
    const say = () => { if (words.length) out.push(flow(words.splice(0).map(({ t, why }, i, all) => (why && all[i + 1]?.why !== why ? `${t} (${why})` : t)).join(" "), look, w)) }
    for (const t of all) {
      const l = imagesIn("\n" + t, d.path)[0], file = l?.path ? factOf(l.path) : undefined
      const why = l?.kind === "url" ? "remote image, o opens the page" : l?.path && !ROOTS.some((r) => isUnder(l.path!, r)) ? "outside this tree, i opens it" : file?.why ?? ""
      if (!l?.path || !file || why) { words.push({ t, why }); continue }
      say()
      const cell = cellOf(frame), box = fit(file.info.width || 640, file.info.height || 480, w, mostRows(), cell) // the size of some kinds is known only once they are read
      const alt = !l.text || l.text === l.target || /^\d+(?:x\d+)?$/.test(l.text) ? basename(l.path) : l.text, under = fill([{ text: alt, style: faint }], w), rows = box.rows + under.length
      const spot = { key: [l.path, file.sign, box.columns, box.rows, cell.width, cell.height].join("\0"), path: l.path, columns: box.columns, rows: box.rows, cell, all: rows }
      // Of the picture's rows nothing is copied: the text is, once for all of them.
      const whole = (at: number): Span => ({ text: "", style: blank, whole: { at, rows, text: alt } })
      out.push([
        ...Array.from({ length: box.rows }, (_, at): Line => [{ ...whole(at), spot: { ...spot, at } } as Span, { ...gapOf(box.columns), src: "", join: at ? "" : "\n" } as Span]),
        ...under.map((r, i): Line => [whole(box.rows + i), ...(i ? [] : [{ text: "", style: blank, join: "" } as Span]), ...r]),
      ])
    }
    say()
    return out.flatMap((rows, i) => (i ? [[], ...rows] : rows))
  }

  /** `starts` is told on which of the table's rows each row of cells starts, but for the first. */
  const table = (rows: string[][], look: Look, w: number, starts: (cells: number, row: number) => void): Line[] => {
    const count = Math.max(...rows.map((r) => r.length)), room = w - 3 * (count - 1)
    const cells = rows.map((r, y) => Array.from({ length: count }, (_, x) => parts(r[x] ?? "").map((t) => inline(t, y ? look : strong))))
    const said = cells.map((r) => r.map((c) => c.map((l) => l.map((s) => s.text).join(""))))
    const natural = Array.from({ length: count }, (_, x) => Math.max(1, ...said.map((r) => Math.max(...r[x]!.map((t) => widthOf(t))))))
    // A column gives up its spare columns, down to its longest word and at least 6: no word is cut that has no / - _ or .
    const least = natural.map((n, x) => Math.min(n, Math.max(6, ...said.flatMap((r) => r[x]!.flatMap((t) => (t.match(/[^\s/_.-]*[/_.-]+|[^\s/_.-]+/g) ?? []).map((p) => Math.min(16, widthOf(p))))))))
    if (least.reduce((a, b) => a + b, 0) > room) {
      if (rows.length === 1) return said[0]!.flatMap((c) => prefixed(fill([{ text: c.join(" "), style: strong.plain }], w - 2), { text: "• ", style: faint }, gapOf(2)))
      const out: Line[] = []
      cells.slice(1).forEach((r, y) => { starts(y + 1, out.length); out.push(...r.map((cell, x): Line[] => {
        const name = said[0]![x]!.join(" ").trim(), value = cell.flatMap((l, i) => (i ? [{ text: " ", style: look.plain }, ...l] : l))
        if (!value.some((s) => s.text.trim())) return []
        return prefixed(fill(name ? [{ text: `${name}: `, style: strong.plain }, ...value] : value, w - 4), gapOf(2), gapOf(4))
      }).flat().map((row, i): Line => (i ? row : [{ text: "• ", style: faint }, ...row.slice(1)]))) })
      return out
    }
    const widths = natural.map((n) => Math.min(n, Math.max(1, w)))
    for (let over = widths.reduce((a, b) => a + b, 0) - room; over > 0; over--) {
      let widest = -1
      widths.forEach((n, x) => { if (n > least[x]! && (widest < 0 || n > widths[widest]!)) widest = x })
      widths[widest]!--
    }
    const line = (style: number): Line => [{ text: widths.map((n) => "─".repeat(n)).join("─┼─"), style }]
    const drawn = cells.map((r, i) => {
      const wrapped = r.map((c, x) => c.flatMap((l) => fill(l, widths[x]!, widths[x]!))), height = Math.max(...wrapped.map((c) => c.length))
      return Array.from({ length: height }, (_, y): Line => {
        const row = wrapped.flatMap((c, x): Line => {
          // A cell's rows stand beside the other cells': only the row as a whole can be put back together.
          const row = (c[y] ?? []).map(({ text, style }) => ({ text, style })), pad = widths[x]! - widthOf(row.map((s) => s.text).join(""))
          return [...(x ? [{ text: " │ ", style: faint }] : []), ...row, ...(x < count - 1 && pad > 0 ? [gapOf(pad)] : [])]
        })
        const whole: Span = { text: "", style: blank, whole: { at: y, rows: height, text: said[i]!.map((c) => c.join(" ")).join(" │ ") } }
        return height > 1 ? [whole, ...row] : row
      })
    })
    // Rows that take several lines need a line between them to be told apart.
    const tall = drawn.slice(1).some((r) => r.length > 1)
    const out: Line[] = []
    drawn.forEach((r, y) => {
      if (tall && y > 1) out.push(line(rule))
      if (y) starts(y, out.length)
      for (const row of r) out.push(row)
      if (!y) out.push(line(faint))
    })
    return out
  }

  /** A line of code between its characters, two columns in; a row that goes on from the one before starts with ↪. */
  const codeBlock = (l: string, w: number): Line[] => {
    const t = shown(l), rows: Span[][] = []
    for (let from = 0; from < t.length || !rows.length;) {
      const to = Math.max(measure(t, from, t.length, w - 2).to, from < t.length ? clusterEnd(clusterAt(t, from)) : 0)
      rows.push([from ? { text: "↪ ", style: faint } : gapOf(2), { text: t.slice(from, to), style: code, src: kept(l).slice(from, to), join: from ? "" : "\n" }])
      from = to
    }
    return rows
  }

  const lay = (blocks: Block[], w: number, look: Look, depth: number, above: number): Line[] => {
    const out: Line[] = []
    blocks.forEach((b, i) => {
      const before = blocks[i - 1], ruled = before?.k === "head" && before.level < 3
      if (before && (b.k === "head" || (!ruled && (!depth || b.gap || before.k === "head")))) out.push([])
      const row = above + out.length
      at[b.n] = row
      const push = (rows: Line[]) => { for (const r of rows) out.push(r) }
      if (b.k === "text") for (const t of b.parts) {
        const images = INLINE && d.kind === "markdown" ? imageLine(t) : undefined
        push(images ? pictures(images, look, w) : flow(t, look, w))
      }
      else if (b.k === "head") {
        push(flow(b.text, b.level < 3 ? title : strong, w))
        if (b.level < 3) out.push([{ text: (b.level === 1 ? "━" : "─").repeat(w), style: faint }])
      } else if (b.k === "code") b.lines.forEach((l, i) => { at[b.n + 1 + i] = above + out.length; push(codeBlock(l, w)) }) // after its ``` line
      else if (b.k === "rule") out.push([{ text: "─".repeat(w), style: faint }])
      else if (b.k === "table") push(table(b.rows, look, w, (y, at1) => { at[b.n + 1 + y] = row + at1 })) // after the line under its header
      else if (b.k === "quote") { const bar = { text: "│ ", style: faint }; push(prefixed(lay(b.kids, Math.max(4, w - 2), quoted, depth, row), bar, bar)) }
      else for (const item of b.items) {
        const mark = `${item.mark || BULLETS[depth % BULLETS.length]} `, wide = widthOf(mark)
        const rows = lay(item.kids, Math.max(4, w - wide), look, depth + 1, above + out.length)
        push(prefixed(rows.length ? rows : [[]], { text: mark, style: style({ fg: hex(C.sub) }) }, gapOf(wide)))
      }
    })
    return out
  }
  return lay(pageOf(d).blocks, Math.max(4, w), body, 0, 0)
}

/** `at` is the first row of each line that starts one: every line of code and plain text, a page's blocks, the lines of its code and the rows of its tables. */
let laid = { key: "", path: "", lines: [] as Line[], at: [] as number[], /** the pictures in it */ spots: [] as Spot[] }
function layout(frame: Frame, d: Doc, w: number): Line[] {
  // The sign too: a file that is opened again starts at version 1 again, and may be another one by then.
  const drawn = INLINE && d.kind === "markdown" && !d.raw && !d.say && !d.diff && outline(d).images.length > 0, cell = cellOf(frame)
  const key = [d.path, d.version, d.sig, d.raw, d.diff?.n, w, ...(drawn ? [cell.width, cell.height, mostRows(), placeKey(ROOTS)] : [])].join("\0")
  if (laid.key === key) return laid.lines
  if (drawn && inline.doc !== d) { dropShots(); inline.doc = d }
  const at: number[] = [], lines = lay(frame, d, w, at)
  laid = { key, path: d.path, lines, at, spots: drawn ? spotsIn(lines) : [] }
  keepShots((key) => laid.spots.some((p) => p.key === key))
  return lines
}
/** The row a line is on in the last layout, or the nearest known one above it. */
function rowOf(line: number): number {
  for (let l = Math.min(line, laid.at.length - 1); l >= 0; l--) if (laid.at[l] !== undefined) return laid.at[l]!
  return 0
}

/** The other way round: the line a row shows, or the nearest one above it that starts a row. */
const lineOfRow = (row: number) => Math.max(0, laid.at.findLastIndex((r) => r !== undefined && r <= row))

function lay(frame: Frame, d: Doc, w: number, at: number[]): Line[] {
  const s = (fg: number) => frame.styles.style({ fg: hex(fg), bg: hex(C.bg) })
  const note = (t: string): Line => [{ text: truncate(t, w), style: s(C.faint) }]
  if (d.diff) return diffRows(d, w, (fg, bg = C.bg, bold = false) => frame.styles.style({ fg: hex(fg), bg: hex(bg), bold }), at)
  if (d.say) return wrap(d.say, w).map((t) => [{ text: t, style: s(C.sub) }])
  if (!d.source.trim()) return [note("(empty file)")]
  const plain = (source: string, at?: number[], first?: number): Line[] => plainRows(source, w, s(C.text), at, first)
  if (large(d)) {
    // The note isn't part of the text: nothing of it is copied. Who goes to the first line sees it.
    const why: Span = { ...note(`${size(d.size)} · over ${LARGE} MB a file is shown raw, without colours: r has nothing to switch to`)[0]!, src: "" }
    const page = [[why] as Line].concat(plain(d.source, at, 1))
    at[0] = 0
    return page
  }
  if (d.kind === "svg") {
    const info = imageInfo(Buffer.from(d.source)), rows: number[] = [], page = plain(d.source, rows)
    const front = [...(d.raw ? detailsOf(d, info).split("\n") : [captionOf(d, info, ["o opens it"], w)]).map(note), []]
    rows.forEach((row, line) => { at[line] = front.length + row })
    return front.concat(page)
  }
  if (d.raw || d.kind === "text") return plain(d.source, at)
  if (d.kind === "code") return codeRows(d, w, s, at)
  if (!d.body.trim()) return [note(d.kind === "html" ? "This page has no text of its own: o opens it, r shows its source." : "(only frontmatter: r shows it)")]
  const more = d.front.length - FRONT
  const front = d.front.slice(0, FRONT).map(note)
  if (more > 0) front.push(note(`… ${more} more line${more === 1 ? "" : "s"} (r shows them)`))
  if (front.length) front.push([])
  if (d.kind === "html" && mostlyLayout(pageOf(d).blocks)) front.push(...wrap("this page is mostly layout · o opens it in the browser", w).map(note), [])
  const rows: number[] = [], page = pageRows(frame, d, w, rows)
  if (!page.length) page.push(note("(only comments: r shows them)"))
  rows.forEach((row, line) => { at[line + d.skip] = front.length + row })
  return front.concat(page)
}

/** Text as it is: a line that fits is untouched, a longer one wraps under its own indent. In a large file, whose first row is
 *  `row`, it is cut at the edge, as code is: finding the words in all of them takes longer than all the rest. */
function plainRows(source: string, w: number, style: number, at: number[] = [], row = 0): Line[] {
  const cut = row > 0
  return source.replace(/\n$/, "").split("\n").flatMap((l0, n) => {
    if (cut && /^[ -~]*$/.test(l0)) { // a column for each character
      const rows: Line[] = [[{ text: l0.slice(0, w), style }]]
      for (let from = w; from < l0.length; from += w) rows.push([{ text: l0.slice(from, from + w), style, join: "" } as Span])
      at[n] = row
      row += rows.length
      return rows
    }
    const l = shown(l0), src = kept(l0), indent = l.match(/^ */)![0].slice(0, Math.floor(w / 2))
    let end = 0
    const rows = widthOf(l) <= w ? [[{ text: l, style, src }]] : wrap(l.trimStart(), w - indent.length).map((x, i): Span[] => {
      const from = i ? Math.max(end, l.indexOf(x, end)) : l.length - l.trimStart().length, join = src.slice(end, from)
      end = from + x.length
      return [{ text: indent, style, ...(i ? {} : { src: src.slice(0, indent.length) }) }, { text: x, style, src: src.slice(from, end), ...(i ? { join } : {}) }]
    })
    at[n] = row
    row += rows.length
    return rows
  })
}

/** Code in its colours, with a line number on the first row of each source line. A long line breaks between characters. */
function codeRows(d: Doc, w: number, s: (fg: number) => number, at: number[]): Line[] {
  const source = d.source.replace(/\n$/, ""), src = highlight(shown(source), langOf(d.path)), tabs = kept(source).split("\n")
  const digits = String(src.length).length, room = Math.max(1, w - digits - 2)
  const out: Line[] = []
  src.forEach((tokens, n) => {
    at[n] = out.length
    let before = 0
    const pieces = tokens.map(({ text, kind }): Span => { before += text.length; return { text, style: s(SYNTAX[kind]), src: tabs[n]!.slice(before - text.length, before) } })
    for (const row of cutRows(pieces, room, { text: String(n + 1).padStart(digits) + "  ", style: s(C.faint) }, { text: " ".repeat(digits + 2), style: s(C.faint) }, s(C.text))) out.push(row)
  })
  return out
}
/** One line in rows of `room` columns, cut between characters: `first` is before the first row, `rest` before the others. */
function cutRows(pieces: Span[], room: number, first: Line[number], rest: Line[number], style: number): Span[][] {
  // The empty piece is where the text starts: the number, or the gap under it, isn't copied.
  const out: Span[][] = [[first, { text: "", style, join: "\n" }]]
  let used = 0
  for (const p of pieces) {
    const part = (from: number, to?: number) => out.at(-1)!.push({ ...p, text: p.text.slice(from, to), src: p.src!.slice(from, to) })
    let from = 0
    for (let i = 0; i < p.text.length;) {
      const c = clusterAt(p.text, i)
      if (used + clusterWidth(c) > room && used > 0) {
        if (i > from) part(from, i)
        out.push([rest, { text: "", style, join: "" }])
        used = 0; from = i
      }
      used += clusterWidth(c)
      i = clusterEnd(c)
    }
    if (from < p.text.length) part(from)
  }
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
  /** The editor, while it is in the reader's place. `then` is what waits for it to close: another file, the end of the view. */
  edit: undefined as undefined | { ed: Editor; doc: Doc; then?: () => void },
  /** Select mode: the mouse is the terminal's, only the page shows, and nothing is drawn until a key is pressed. */
  select: false,
  /** The selected text, by its place in the page as it is laid out, so scrolling leaves it where it is. */
  sel: undefined as Range | undefined,
  /** The button is down since `from`, with the pointer now at x, y. `by` makes a cell a word or a line after a double or triple click. */
  drag: undefined as undefined | { from: Pos; x: number; y: number; by?: typeof wordAt },
  /** The last press on the page, to know a double and a triple click by. */
  press: { at: { row: -1, col: -1 }, time: 0, count: 0 },
  /** The heading n or p just went to, by its file and line, while its row is in colour. */
  lit: undefined as undefined | { doc: Doc; line: number },
  /** The row the cursor is on, by key, so rows that come and go above it don't move it; and its last index. */
  cur: keyOf(0, ROOTS[0]!), idx: 0, treeTop: 0, follow: true,
  /** What the left pane lists, and where the cursor was in each of its lists. */
  side: "tree" as Side, curs: {} as Partial<Record<Side, string>>,
  filter: "", typing: false, help: false, helpTop: 0, flash: "", flashEnd: 0,
  /** The server of the pages in the browser, once it runs. */
  preview: undefined as Preview | undefined,
  tree: NONE, body: NONE, total: 0,
}

// ── pictures ─────────────────────────────────────────────────────────────────────────────
// src/image.ts reads, decodes and scales a picture in a worker thread; tui draws the pixels that come back. A terminal that
// says it has the kitty graphics protocol gets the picture itself, any other one half blocks. Each frame of a GIF is a
// picture of its own there, sent once: from the second round on, a frame costs no more than the cells it is in.
type Shown = { index: number; delay: number; bytes: number; sent: boolean; image: Image }
type Box = { columns: number; rows: number }
const pic = {
  /** The file it is of, and the version of it that was read. */
  doc: undefined as Doc | undefined, version: 0,
  worker: undefined as Worker | undefined, busy: false, info: undefined as ImageInfo | undefined, ready: false, why: "",
  /** What is on the screen, whether all its frames are there, the box it was made for, and the room that box was in. */
  frames: [] as Shown[], whole: false, box: { columns: 0, rows: 0 }, room: "",
  /** What the worker is drawing or drew last, for which box and room, and its frames so far. */
  asked: "", next: { box: { columns: 0, rows: 0 }, room: "" }, coming: [] as Shown[],
  /** Pixels on the screen for one of the picture's, 0 to fit it in, and the point of it (0 to 1) in the middle. */
  scale: 0, x: 0.5, y: 0.5,
  /** The frame that shows, since when, and what shows the next one. */
  at: 0, since: 0, paused: false, timer: undefined as NodeJS.Timeout | undefined,
  /** Where it was drawn last, for the keys. */
  area: { columns: 1, rows: 1 }, cell: { width: 1, height: 2 },
}
/** Pictures the terminal may still hold, to be freed with the next frame. */
const gone: Image[] = []
/** Where a converter writes, while it does. Made when it is first needed, and gone with this process. */
const CONVERTED = join(tmpdir(), `rexdeck-image-${process.pid}-${Date.now().toString(36)}`)
/** A picture is what the reader shows of this file: not its details, and not why it can't. */
const isPicture = (d: Doc | undefined) => d?.kind === "image" && !d.raw && !d.say && !d.diff
const animated = () => pic.frames.length > 1

function stopWorker() {
  void pic.worker?.terminate()
  Object.assign(pic, { worker: undefined, busy: false, ready: false, asked: "" })
}
/** Another file shows: nothing of the picture stays, here or in the terminal. */
function dropPicture() {
  clearTimeout(pic.timer)
  gone.push(...[...pic.frames, ...pic.coming].map((f) => f.image))
  if (pic.busy) stopWorker() // what it is at work on is no use any more
  Object.assign(pic, { doc: undefined, info: undefined, ready: false, why: "", asked: "", frames: [], coming: [], whole: false, scale: 0, x: 0.5, y: 0.5, at: 0, paused: false, timer: undefined })
}

/** Have the worker read a file. Read again after a change, the old picture stays until the new one is there. */
function readPicture(d: Doc) {
  if (pic.doc !== d) dropPicture()
  else if (pic.busy) stopWorker()
  Object.assign(pic, { doc: d, version: d.version, busy: true, ready: false, why: "", asked: "" })
  tell({ open: d.path, dir: CONVERTED })
}
function tell(m: ToWorker) {
  if (!pic.worker) {
    const w = pic.worker = pictureWorker((m) => { if (pic.worker === w) fromWorker(m) }, (why) => { if (pic.worker === w) { stopWorker(); pic.why = why; app.redraw() } })
  }
  pic.worker.postMessage(m)
}
/** A thread that reads pictures. What it might print would land on the screen. */
function pictureWorker(got: (m: FromWorker) => void, failed: (why: string) => void): Worker {
  const w = new Worker(new URL("../image.ts", import.meta.url), { workerData: "rexdeck image", stdout: true, stderr: true })
  w.unref()
  w.on("message", got)
  w.on("error", (e) => failed(`it can't be shown here (${(e as Error).message})`))
  return w
}
function fromWorker(m: FromWorker) {
  if ("key" in m) {
    pic.coming.push({ index: m.index, delay: m.delay, bytes: m.pixels.data.length, sent: false, image: createImage(m.pixels.data, m.pixels.width, m.pixels.height) })
    // A file's first picture shows at once; the same one in another size when all its frames are there.
    if (pic.frames !== pic.coming && (m.last || !pic.frames.length)) {
      const was = pic.frames[pic.at]?.index ?? 0
      gone.push(...pic.frames.map((f) => f.image))
      Object.assign(pic, pic.next, { frames: pic.coming, at: Math.max(0, pic.coming.findLastIndex((f) => f.index <= was)) })
    }
    if (m.last) Object.assign(pic, { busy: false, coming: [], since: pic.whole ? pic.since : Date.now(), whole: true })
  } else if ("info" in m) pic.info = m.info
  else {
    Object.assign(pic, { busy: false, ready: !m.why, why: m.why })
    if (m.ready.width) pic.info = m.ready
    if (m.why) { gone.push(...pic.frames.map((f) => f.image)); Object.assign(pic, { frames: [], whole: false }) }
  }
  if (pic.doc && "ready" in m) describe(pic.doc)
  if (!state.select) app.redraw()
}

let asked = false
/** Ask the terminal whether it has the kitty graphics protocol, once, when the first picture shows. tui goes by TERM, which
 *  isn't enough: Rex has it under a TERM that doesn't say so. No answer, as from most terminals, means half blocks. */
function askForGraphics(frame: Frame) {
  if (asked || frame.graphics) return
  asked = true
  // A picture's number travels in a cell's colour, so it takes true colour. tmux and screen don't pass pictures on.
  if (!process.stdout.isTTY || colorDepthOf(process.env) !== "truecolor" || process.env.TMUX || /^(?:screen|tmux|dumb)/.test(process.env.TERM ?? "")) return
  process.stdout.write("\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\")
}

/** A cell in pixels. A half block is one: two in a cell, one over the other. */
const cellOf = (frame: Frame): Size => (frame.graphics ? frame.cellSize ?? { width: 8, height: 16 } : { width: 1, height: 2 })

const kindOf = (d: Doc, i?: ImageInfo) => (i && i.kind !== "unknown" ? i.kind : extname(d.path).slice(1)).toUpperCase()
/** A picture's facts on one line. Where they don't fit, the name gets shorter, then what is on disk and the kind go. */
function captionOf(d: Doc, i: ImageInfo | undefined, more: string[], w: number): string {
  const facts = [kindOf(d, i), i?.width ? `${i.width}×${i.height}` : "", size(d.size), ...more].filter(Boolean), name = basename(d.path), least = Math.min(widthOf(name), 10)
  for (const extra of [size(d.size), kindOf(d, i)]) if (widthOf(facts.join(" · ")) + least + 3 > w) facts.splice(facts.indexOf(extra), 1)
  const rest = ` · ${facts.join(" · ")}`
  return truncate(truncate(name, Math.max(least, w - widthOf(rest))) + rest, w)
}
/** All there is to say about a picture, for r. */
function detailsOf(d: Doc, i: ImageInfo | undefined): string {
  const rows: [string, string][] = [
    ["name", basename(d.path)], ["folder", tilde(dirname(d.path))], ["kind", kindOf(d, i)],
    ["pixels", i?.width ? `${i.width} × ${i.height}` : pic.doc === d && pic.busy ? "loading…" : "not known"],
    ["frames", i && i.frames > 1 ? `${i.frames}, ${(i.loop / 1000).toFixed(1)} s a round` : ""],
    ["on disk", `${size(d.size)} (${d.size.toLocaleString("en-US")} bytes)`], ["changed", new Date(d.at).toLocaleString("sv-SE")],
    ["not shown", pic.doc === d ? pic.why : ""],
  ]
  return rows.filter(([, what]) => what).map(([k, what]) => k.padEnd(11) + what).join("\n")
}
/** Keep a picture's details as its text, which is what r shows, a selects and a drag copies. */
function describe(d: Doc) {
  d.source = detailsOf(d, pic.doc === d ? pic.info : undefined)
  d.count = d.source.split("\n").length
  if (laid.path === d.path) laid.key = ""
}

// ── pictures in a page ───────────────────────────────────────────────────────────────────
// A line of a markdown page that holds nothing but images is laid out as empty rows for each picture, as many as its size
// asks for (its first bytes say it), and its text under them. A worker of their own reads the pictures on the screen and
// near it, one at a time, and they are drawn over those rows.
const INLINE = CFG.inlineImages !== false
const MOST_ROWS = Number((CFG.inlineImages as { maxRows?: number } | null)?.maxRows) || 0
/** The most rows one takes: what the config says, else 40% of the pane's, and never all of them. */
const mostRows = () => Math.max(1, Math.min(MOST_ROWS >= 1 ? Math.floor(MOST_ROWS) : Math.floor(MAIN.rows * 0.4), MAIN.rows - 2))
/** A picture's place in the page as it is laid out: its first row and column there, its size in cells of `cell` pixels, and
 *  `all` its rows with the ones of its text. The same picture in the same size has the same key. */
type Spot = { key: string; path: string; row: number; x: number; columns: number; rows: number; all: number; cell: Size }
/** What a picture's rows carry: which one it is, and which of its rows. */
const spotOf = (line: Line | undefined) => (line as (Span & { spot?: Omit<Spot, "row" | "x"> & { at: number } })[] | undefined)?.find((s) => s.spot)?.spot
const spotsIn = (lines: Line[]): Spot[] => lines.flatMap((line, row): Spot[] => {
  const spot = spotOf(line)
  return spot?.at === 0 ? [{ ...spot, row, x: line.slice(0, line.findIndex((s) => "spot" in s)).reduce((n, s) => n + widthOf(s.text), 0) }] : []
})

/** An image file a page shows, as it was when the page was laid out. `why` says why it is text there. */
type Fact = { sign: string; info: ImageInfo; why: string }
const inline = {
  doc: undefined as Doc | undefined, facts: new Map<string, Fact>(), shots: new Map<string, Image>(),
  /** Reads the picture with the key `busy`. */
  worker: undefined as Worker | undefined, busy: "",
  /** The rows of the page on the screen: pictures near them are read, and the ones far away let go when there are many. */
  top: 0, rows: 0,
}
const KEEP_SHOTS = 16

function factOf(path: string): Fact {
  const known = inline.facts.get(path)
  if (known) return known
  const st = stat(path), info = st?.isFile() && st.size <= MAX_IMAGE ? imageHead(path) : imageInfo(new Uint8Array(0))
  const why = !st ? "not there" : !st.isFile() ? "not a file" : st.size > MAX_IMAGE ? `${size(st.size)}, too large to show here` : info.kind === "svg" || extname(path).toLowerCase() === ".svg" ? "an SVG, o opens the page" : ""
  const fact = { sign: signOf(st), info, why }
  inline.facts.set(path, fact)
  return fact
}
/** Image files don't change with the page: look at each of them, and lay the page out again when one did. */
function checkFacts() {
  if (inline.doc !== state.doc) return
  for (const [path, f] of inline.facts) if (signOf(stat(path)) !== f.sign) { inline.facts.delete(path); laid.key = "" }
}

const IMAGE_TARGET = String.raw`\(\s*(?:<[^<>\n]*>|(?:[^\s()\\]|\\.|\([^\s()]*\))*)(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*\)`
const ONE_IMAGE = String.raw`(?:!\[(?:[^\[\]\\]|\\.)*\]${IMAGE_TARGET}|!\[\[[^\[\]\n]+\]\])`
const IMAGE_PIECE = new RegExp(String.raw`\s*(${ONE_IMAGE}|\[\s*${ONE_IMAGE}\s*\]${IMAGE_TARGET})\s*`, "y")
/** The images of a line that holds nothing else, also ones inside a link, each as it is written; undefined for any other line. */
function imageLine(t: string): string[] | undefined {
  const out: string[] = []
  if (t.length > LONG || !t.includes("![")) return undefined
  for (let at = 0; at < t.length; at = IMAGE_PIECE.lastIndex) {
    IMAGE_PIECE.lastIndex = at
    const m = IMAGE_PIECE.exec(t)
    if (!m) return undefined
    out.push(m[1]!)
  }
  return out
}

/** Let go of the pictures that `wanted` doesn't name, here and in the terminal. */
function keepShots(wanted: (key: string) => boolean) {
  for (const [key, image] of inline.shots) if (!wanted(key)) { gone.push(image); inline.shots.delete(key) }
}
/** Another page shows: nothing of this one's pictures stays. */
function dropShots() {
  keepShots(() => false)
  void inline.worker?.terminate()
  inline.facts.clear()
  Object.assign(inline, { doc: undefined, worker: undefined, busy: "" })
  if (laid.spots.length) laid.key = ""
}

/** How many rows a picture is away from the ones on the screen. */
const away = (p: Spot) => Math.max(0, p.row - inline.top - inline.rows, inline.top - p.row - p.rows)
/** Have the nearest picture that isn't here yet read, if it is on the screen or less than a screen away. */
function loadShot() {
  if (inline.busy) return
  const next = laid.spots.filter((p) => !inline.shots.has(p.key) && away(p) <= inline.rows).sort((a, b) => away(a) - away(b))[0]
  if (!next) return
  inline.busy = next.key
  if (!inline.worker) {
    const w = inline.worker = pictureWorker((m) => { if (inline.worker === w) fromShots(m) }, (why) => { if (inline.worker === w) { inline.worker = undefined; fromShots({ ready: imageInfo(new Uint8Array(0)), why }) } })
  }
  inline.worker.postMessage({ open: next.path, dir: CONVERTED } satisfies ToWorker)
}
function fromShots(m: FromWorker) {
  if ("info" in m) return
  const spot = laid.spots.find((p) => p.key === inline.busy), fact = spot && inline.facts.get(spot.path) // none when the page was laid out again meanwhile
  if ("ready" in m && spot && fact && !m.why && fact.info.width) {
    const part = { x: 0, y: 0, width: m.ready.width, height: m.ready.height }
    return inline.worker!.postMessage({ draw: spot.key, part, out: pixelsFor(part, spot, spot.cell), still: true } satisfies ToWorker)
  }
  inline.busy = ""
  if ("ready" in m) {
    if (fact) { fact.info = m.ready; fact.why = m.why && `not shown: ${m.why}`; laid.key = "" } // now its size is known, or that it is text
  } else if (spot) {
    inline.shots.set(spot.key, createImage(m.pixels.data, m.pixels.width, m.pixels.height))
    if (inline.shots.size > KEEP_SHOTS) keepShots((key) => laid.spots.some((p) => p.key === key && away(p) <= inline.rows))
  }
  if (!state.select) app.redraw()
}

/** The pictures on the screen, over their rows of the page, whose first row there is `top`. */
function drawShots(frame: Frame, area: Rect, top: number, s: Style) {
  if (!laid.spots.length || closing) return
  Object.assign(inline, { top, rows: area.rows })
  askForGraphics(frame)
  for (const p of laid.spots) {
    const x = area.x + p.x, y = area.y + p.row - top, from = Math.max(0, area.y - y), to = Math.min(p.rows, area.y + area.rows - y), image = inline.shots.get(p.key)
    if (from >= to) continue
    if (!image) {
      paint(frame, { x, y: y + from, columns: p.columns, rows: to - from }, s(C.faint, C.card))
      const middle = (p.rows - 1) >> 1
      if (middle >= from && middle < to) text(frame, x, y + middle, truncate(" loading…", p.columns), s(C.faint, C.card))
      continue
    }
    // tui draws a picture whole or smaller, not a part of it. So it is drawn on cells of its own, and the ones in the page are taken from there.
    const cells = createCells(p.columns, p.rows)
    drawImage({ ...frame, cells }, { x: 0, y: 0, columns: p.columns, rows: p.rows }, image)
    for (let row = from; row < to; row++) for (let column = 0; column < p.columns; column++) {
      const at = row * p.columns + column, c = cells.chars[at]!, style = cells.styles[at]!
      if (c >= CLUSTER) setCluster(frame.cells, x + column, y + row, cells.clusters[c - CLUSTER]!, style)
      else if (c !== 0x20) setCell(frame.cells, x + column, y + row, c, style)
    }
  }
  loadShot()
}
/** From here on a cell's character is a number in the list of the ones with several code points: a picture's, in the terminal's own graphics. */
const CLUSTER = 0x80000000

/** The open picture, in the middle of the reader, over a line that says what it is. */
function drawPicture(frame: Frame, d: Doc, s: Style) {
  const area = pageArea(), room = { ...area, rows: Math.max(1, area.rows - 2) }, roomKey = `${room.columns}x${room.rows}`
  Object.assign(d, { jump: -1, step: 0, mark: -1 })
  state.total = 0
  if (closing) return
  if (pic.doc !== d || pic.version !== d.version) readPicture(d)
  askForGraphics(frame)
  const cell = pic.cell = cellOf(frame), i = pic.info
  pic.area = room
  if (pic.ready && i) {
    const box = fit(i.width, i.height, room.columns, room.rows, cell, pic.scale || undefined), part = partOf(i.width, i.height, box, cell, pic.x, pic.y)
    const out = pixelsFor(part, box, cell)
    const key = [d.version, roomKey, ...Object.values(box), ...Object.values(part), ...Object.values(out)].join()
    if (!pic.busy && pic.asked !== key) {
      Object.assign(pic, { busy: true, asked: key, next: { box, room: roomKey }, coming: [] })
      tell({ draw: key, part, out })
    }
  }
  const f = pic.frames[pic.at]
  let sent = 0
  if (f) {
    // In a pane of another size, until the picture for that comes, the one that is there in a box that fits.
    const box: Box = pic.room === roomKey || !i ? pic.box : fit(i.width, i.height, room.columns, room.rows, cell, pic.scale || undefined)
    const columns = Math.min(box.columns, room.columns), rows = Math.min(box.rows, room.rows)
    if (frame.graphics && !f.sent) { f.sent = true; sent = f.bytes }
    drawImage(frame, { x: room.x + ((room.columns - columns) >> 1), y: room.y + ((room.rows - rows) >> 1), columns, rows }, f.image)
  } else if (pic.why) wrap(`This picture isn't shown: ${pic.why}.`, room.columns).slice(0, room.rows).forEach((l, n) => text(frame, room.x, room.y + n, l, s(C.sub)))
  const still = i && i.frames > 1 && !plays(i)
  const more = [
    i && plays(i) && f ? `frame ${f.index + 1}/${i.frames}` : still ? `${i.frames} frames` : "", animated() && pic.paused ? "paused" : "",
    pic.scale ? `${Math.round(pic.scale * 100)}%` : "", pic.why ? "o opens it" : still ? "o opens it to play" : !pic.whole ? "loading…" : "",
  ]
  text(frame, area.x, area.y + area.rows - 1, captionOf(d, i, more, area.columns), s(C.sub))
  play(frame, sent)
}

/** The bytes a GIF may send to the terminal in a ms. */
const SENDS = 6_000
/** Show the next frame when it is time. `sent` is what this one cost: after a large one the next waits, and the frames
 *  whose time went by meanwhile are left out, so a GIF that is too much for the terminal has fewer frames, not a slower pace. At most 20 a second, 10 in half blocks. */
function play(frame: Frame, sent: number) {
  if (pic.timer || !pic.whole || !animated() || pic.paused || state.help || state.list) return
  const left = pic.frames[pic.at]!.delay - (Date.now() - pic.since)
  pic.timer = setTimeout(() => {
    pic.timer = undefined
    if (!animated() || pic.paused || !isPicture(state.doc) || !state.body.rows) return
    const all = pic.frames, time = Date.now(), round = all.reduce((n, f) => n + f.delay, 0)
    let late = time - pic.since
    if (late > round) late = all[pic.at]!.delay // it was out of sight for a while
    for (; late + 5 >= all[pic.at]!.delay; pic.at = (pic.at + 1) % all.length) late -= all[pic.at]!.delay
    pic.since = time - Math.max(0, late)
    app.redraw()
  }, Math.max(frame.graphics ? 50 : 100, left, sent / SENDS))
}
/** Space: stop a GIF where it is, or let it go on. */
function pause(): boolean {
  if (!isPicture(state.doc) || !animated()) return false
  pic.paused = !pic.paused
  pic.since = Date.now()
  return true
}

/** Move the part of a picture that shows, by cells. */
function pan(columns: number, rows: number) {
  const i = pic.info
  if (!i) return
  const box = fit(i.width, i.height, pic.area.columns, pic.area.rows, pic.cell, pic.scale || undefined), part = partOf(i.width, i.height, box, pic.cell, pic.x, pic.y)
  const to = (from: number, seen: number, all: number, by: number) => clamp((from + seen / 2 + by / box.scale) / all, seen / 2 / all, 1 - seen / 2 / all)
  pic.x = to(part.x, part.width, i.width, columns * pic.cell.width)
  pic.y = to(part.y, part.height, i.height, rows * pic.cell.height)
}
const larger = () => { const i = pic.info; return !!pic.scale && !!i && (i.width * pic.scale > pic.area.columns * pic.cell.width || i.height * pic.scale > pic.area.rows * pic.cell.height) }

/** The reader's keys while it shows a picture: its size, the part of it that shows, and a GIF's frames. */
function pictureKey(key: Key, ch: string): boolean {
  const is = (k: string) => matchesShortcut(key, k), i = pic.info, page = Math.max(1, pic.area.rows - 2)
  if (ch === "0") pic.scale = 0
  else if (ch === "1") pic.scale = 1
  else if (ch === "+" || ch === "-") {
    if (!i) return true
    const least = fit(i.width, i.height, pic.area.columns, pic.area.rows, pic.cell).scale, to = (pic.scale || least) * (ch === "+" ? 1.5 : 1 / 1.5)
    pic.scale = to <= least * 1.01 ? 0 : Math.min(to, 32)
  } else if (ch === "," || (ch === "." && animated())) {
    if (!animated()) { flash(i && i.frames > 1 ? "it isn't played here: o opens it" : "only a GIF has frames to step through"); return true }
    const n = pic.frames.length
    Object.assign(pic, { paused: true, at: (pic.at + (ch === "," ? n - 1 : 1)) % n })
  } else if (is("left")) pan(-4, 0)
  else if (is("right")) pan(4, 0)
  else if (is("up") || ch === "k") pan(0, -2)
  else if (is("down") || ch === "j") pan(0, 2)
  else if (is("pageup") || ch === "u") pan(0, -page)
  else if (is("pagedown") || ch === "d" || ch === " ") pan(0, page)
  else if (ch === "g" || is("home")) pan(0, -1e6)
  else if (ch === "G" || is("end")) pan(0, 1e6)
  else return false
  return true
}

function age(ms: number) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000))
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`
}
/** The end of a name that is too long: what comes last tells more names apart, and says what kind of file it is. */
function nameTail(name: string, w: number) {
  let from = 0
  while (from < name.length && widthOf(name.slice(from)) > (from ? w - 1 : w)) from = clusterEnd(clusterAt(name, from))
  return (from ? "…" : "") + name.slice(from)
}
/** The end of a path: the file name matters more than where it starts. */
function pathTail(p: string, w: number) {
  if (widthOf(p) <= w) return p
  const parts = p.split(sep)
  while (parts.length > 1 && widthOf("…/" + parts.join(sep)) > w) parts.shift()
  return truncate("…/" + parts.join(sep), w)
}

let screen: Frame | undefined
/** Have the terminal forget its pictures. They are kept with the screen they were drawn on, so this comes before tui leaves it. */
function forgetPictures() {
  if (!screen) return
  for (const image of [...[...pic.frames, ...pic.coming].map((f) => f.image), ...inline.shots.values()]) freeImage(screen, image)
  for (const bytes of screen.graphicsOut.splice(0)) process.stdout.write(bytes)
}
/** The view is closing: tui draws once more on the way out, which would send the picture again. */
let closing = false
function quit(code: number) { closing = true; forgetPictures(); app.exit(code) }
process.on("exit", () => {
  forgetPictures() // the ways out that don't come by quit(): a signal, ctrl+c
  notePlace()
  try { rmSync(CONVERTED, { recursive: true, force: true }) } catch {}
})

function view(frame: Frame) {
  const W = frame.rect.columns
  const s = (fg: number, bg: number = C.bg, extra: StyleInput = {}) => frame.styles.style({ fg: hex(fg), bg: hex(bg), ...extra })
  paint(frame, frame.rect, s(C.text))
  const [head, rule, main, foot] = split(frame.rect, "rows", [1, 1, -1, 1])
  const d = state.doc
  MAIN = main
  state.narrow = W < NARROW
  frame.mouse = !state.select

  // Header.
  let x = text(frame, 1, head.y, " FILES ", s(C.bg, C.badge, { bold: true })) + 1
  if (following.on) x = text(frame, x, head.y, "following", s(C.accent)) + 1
  if (state.narrow) x = text(frame, x, head.y, state.focus === "tree" ? "1/2" : "2/2", s(C.faint)) + 1
  const facts = d?.diff ? ["diff", "hunks" in d.diff.data ? countsOf(d.diff.data) : "", against()].filter(Boolean).join(" · ") : d && !d.say ? d.kind === "image" ? `${d.raw ? "details" : "picture"} · changed ${age(d.at)} ago` : `${d.raw && d.kind !== "text" && !state.edit ? "raw · " : ""}${d.count} line${d.count === 1 ? "" : "s"} · changed ${age(d.at)} ago` : ""
  // That a page is shown as text matters more than the facts: without room for both, it stays.
  const asText = d?.kind === "html" && !d.raw && !d.say && !d.diff && !state.edit
  const served = state.preview ? `preview on :${state.preview.port}` : ""
  const says = asText ? [`shown as text, o opens the page · ${facts}`, "shown as text, o opens the page", "as text · o: page"] : [facts]
  const info = !asText && !served ? facts : [...says.map((t) => [served, t].filter(Boolean).join(" · ")), served].find((t) => W - x - t.length >= 24) ?? ""
  // What the tree starts at, then the open file, from there on when it is in the tree; where one of the two shows, its own.
  // There the open file's name comes after the root: o, e and c act on that file.
  const root = ROOTS.length > 1 ? `${ROOTS.length} folders` : tilde(ROOTS[0]!), listOnly = state.narrow && state.focus === "tree"
  const inTree = d && !state.narrow && ROOTS.length === 1 && isUnder(d.path, ROOTS[0]!)
  const title = !d ? root : listOnly ? basename(d.path) : state.edit ? `editing ${basename(state.edit.doc.path)}` : inTree ? relative(ROOTS[0]!, d.path) : tilde(d.path)
  const room = Math.max(8, W - x - (W > 60 || asText || served ? info.length + 3 : 1)), name = d && listOnly ? nameTail(title, Math.max(8, room - 3 - Math.min(widthOf(root), room >> 1))) : pathTail(title, room), left = room - widthOf(name) - 3
  if (d && (!state.narrow || listOnly) && left >= 8) {
    x = text(frame, x, head.y, pathTail(root, left), s(C.sub))
    x = text(frame, x, head.y, " › ", s(C.faint))
  }
  const end = text(frame, x, head.y, name, s(C.text, C.bg, { bold: true }))
  if (end + info.length + 2 < W) text(frame, W - info.length - 1, head.y, info, s(C.faint))
  text(frame, 0, rule.y, "─".repeat(W), s(C.rule))

  if (state.narrow) {
    state.tree = state.focus === "tree" ? main : NONE
    state.body = state.focus === "reader" ? main : NONE
  } else {
    const [tree, line, body] = split(main, "columns", [Math.min(clamp(Math.round(W * 0.26), 24, 44), W >> 1), 1, -1])
    state.tree = tree; state.body = body
    if (!state.select) for (let y = line.y; y < line.y + line.rows; y++) text(frame, line.x, y, "│", s(state.focus === "reader" ? C.accent : C.rule))
  }
  // In select mode the page keeps its rows, as wide as they were, and moves to the left edge: a selection of whole lines
  // holds page text only.
  if (state.select) { state.tree = NONE; state.body = { ...state.body, x: main.x } }
  if (state.tree.rows) drawTree(frame, s)
  if (find.doc && find.doc !== d) endFind()
  else if (find.doc && !state.edit && find.sig !== searchedSig(find.doc)) { // the text is another one: search it again, and stay
    const h = find.cur >= 0 ? hit(find.cur) : undefined
    findIn(find.doc, find, h ? { line: h.line, column: h.start } : find.near, find.go, find.listed)
  }
  if (pic.doc && (pic.doc !== d || d.say)) { dropPicture(); if (d?.kind !== "image") stopWorker() }
  if (state.body.rows) {
    if (state.edit) state.edit.ed.draw(frame, pageArea())
    else if (d && isPicture(d)) drawPicture(frame, d, s)
    else drawReader(frame, s)
  }
  if (inline.doc && inline.doc !== d) dropShots()
  for (const image of gone.splice(0)) freeImage(frame, image)
  screen = frame
  if (!typesHere() || state.help || state.list) frame.cursor = null
  if (state.help) return drawHelp(frame, main, foot.y, s)
  if (state.list) return drawList(frame, main, foot.y, s)

  if (prompt.on) return drawPrompt(frame, foot.y, W, s)

  // Footer: the keys of the pane with the focus, then a message or the place in the file.
  const other = state.side === "tree" ? "t newest" : "t tree"
  const page = d && !d.say ? outline(d) : undefined
  const mine = [
    ...(page?.links.length ? ["l links"] : []), ...(page?.heads.length ? ["h headings"] : []), ...(page?.images.length ? ["i images"] : []),
    ...(d ? [...OWN].map(([k, c]) => `${k} ${truncate(labelOf(k, c), 20)}`) : []), ...(state.back.length ? ["⌫ back"] : []),
  ]
  const editor = typesHere() ? state.edit!.ed : undefined, where = editor?.status() ?? ""
  const back = before ? [`\` back to ${truncate(placeName(before), 24)}`] : []
  // Where one of the two shows, w is what brings the other: it comes first.
  const swap = state.focus !== "tree" ? `w ${state.narrow ? "files" : state.side === "tree" ? "tree" : "list"}` : state.edit ? "w editor" : state.narrow ? "w page" : "w reader"
  const [first, later] = state.narrow ? [[swap], []] : [[], [swap]]
  const live = find.doc === d && find.q && !state.edit ? findSays() : ""
  const keys = editor ? (editor.asking ? [] : ["ctrl+s save · esc close", "⇧tab tree", "ctrl+z undo", "ctrl+f find"])
    : state.select ? ["select mode · s or esc to leave", "↑↓ scroll"]
    : state.typing ? [state.side === "tree" ? "file name, in the folders opened so far" : "file name, in this list", "↑↓ move", "⏎ open", "esc clears"]
    : state.focus === "tree" && state.side === "results" ? [...first, "↑↓ move", "⏎ go there", "S search", "esc tree", "J K next file", "/ filter", ...(state.filter ? ["x clears it"] : []), ...later, ...mine, "v move", "q close", "? keys"]
    : state.focus === "tree" && state.side === "changed" ? [...first, "↑↓ move", "⏎ open", ...(d && !isGone(d) ? [`D ${d.diff ? "file" : "diff"}`] : []), "M tree", ...(SINCE ? [`B ${git.ref === "HEAD" ? `since ${SINCE}` : "uncommitted"}`] : []), "/ filter", ...(state.filter ? ["x clears it"] : []), ...later, ...mine, "v move", "q close", "? keys"]
    : state.focus === "tree" ? [...first, "↑↓ move", "⏎ open", ...(state.side === "tree" ? ["← collapse"] : []), ...back, "/ filter", ...(state.filter ? ["x clears it"] : []), ...later, "S search", ...(results.q ? ["R results"] : []), ...(git.list.length ? ["M changed"] : []), ...(state.side === "tree" ? ["- folder above"] : []), other, ...mine, "v move", "q close", "? keys"]
    : d && isPicture(d) ? [...first, ...(animated() ? [`space ${pic.paused ? "play" : "pause"}`, ", . frame"] : []), "+ - zoom", ...(pic.scale ? ["0 fit"] : []), ...(pic.scale === 1 ? [] : ["1 real size"]), ...(larger() ? ["←↑↓→ move it"] : []),
      "J K next file", ...mine, ...back, "r details", "o browser", "c copy path", ...later, other, "v move", "q close", "? keys"]
    : state.sel && state.body.rows ? [...first, ...(OWN.has("a") ? [] : ["a whole page"]), "c copy the file", "↑↓ scroll", ...later, "? keys", "esc deselects"]
    : live ? [...first, "n p next match", find.listed ? "esc list" : "esc ends the search", "↑↓ scroll", "ctrl+f find", ...(d!.kind === "image" ? [] : ["e edit there"]), ...(find.listed ? ["J K next file"] : []), ...later, "v move", "q close", "? keys"]
    : d?.diff ? [...first, "↑↓ scroll", "n p next hunk", ...(isGone(d) ? [] : ["D file", "e edit there"]), "J K next file", ...(state.back.length ? ["⌫ back"] : []), "s select", "y copy path", ...later, "v move", "q close", "? keys"]
    : [...first, "↑↓ scroll", ...(d ? ["J K next file", "ctrl+f find"] : []), ...(d && git.files.has(d.path) ? ["D diff"] : []), ...mine, ...back, ...(d && d.kind !== "text" ? [`r ${d.kind === "image" ? "picture" : d.kind === "svg" ? (d.raw ? "source" : "details") : d.raw ? "rendered" : "raw"}`] : []),
      ...(d ? [`o ${isPage(d) ? "browser" : "its app"}`, ...(d.kind === "image" ? [] : ["e edit"]), "s select", "c copy", ...(page && codeBlocks(d).length ? ["C copy code"] : []), "y copy path"] : []), ...later, other, "g G ends", "v move", "q close", "? keys"]
  const top = Math.min(d?.offset ?? 0, maxTop())
  const wrote = news(!editor && !state.typing && !state.select && !choosing()), told = [state.flash || busy(), wrote].filter(Boolean).join(" · ")
  const place = editor ? [told, W < 70 ? where.replace(/line (\d+), column /, "$1:") : where].filter(Boolean).join(" · ") : told || (live && `“${truncate(find.q, 30)}” ${live}`) || (d && !state.edit && !said(d) && state.body.rows && state.total > state.body.rows ? `${top + 1}–${Math.min(state.total, top + state.body.rows)} of ${state.total}` : "")
  // What doesn't fit goes, the last key (? lists them all) staying; while editing, the first.
  const free = Math.max(0, W - widthOf(place) - 4)
  while (keys.length > (state.select || editor ? 1 : 2) && widthOf(keys.join(" · ")) > free) keys.splice(editor ? -1 : -2, 1)
  text(frame, 1, foot.y, truncate(keys.join(" · "), free), s(C.faint))
  if (place) text(frame, Math.max(1, W - widthOf(place) - 1), foot.y, truncate(place, W - 2), s(told ? C.accent : C.faint, C.bg, { bold: !!state.flash || !!wrote }))
}
/** Enter goes to a match of the list. */
const choosing = () => state.side === "results" && state.focus === "tree"
/** What your own commands are doing, while they run. */
const busy = () => (state.running.length ? `${state.running.join(", ")}…` : "")
type Style = (fg: number, bg?: number, extra?: StyleInput) => number

const WIDE_TREE = 34 // columns from which the left pane has room for a changed file's lines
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
  if (state.side === "results") {
    const t = state.tree, flags = [results.word ? "whole word" : "", results.regex ? "regular expression" : ""].filter(Boolean).join(", ")
    text(frame, t.x + 1, t.y, truncate(results.q ? `“${results.q}”${flags ? ` · ${flags}` : ""}` : "find in these files", t.columns - 2), s(C.text, C.bg, { bold: true }), t)
    text(frame, t.x + 1, t.y + 1, truncate(resultsSay(), t.columns - 2), s(results.error ? REMOVED.fg : C.faint), t)
    state.tree = { ...t, y: t.y + 2, rows: Math.max(0, t.rows - 2) }
  }
  if (state.side === "changed") {
    const t = state.tree, sum = (of: "added" | "removed") => [...git.files.values()].reduce((n, c) => n + (c[of] ?? 0), 0)
    text(frame, t.x + 1, t.y, truncate(!git.at ? "reading…" : `${git.list.length} changed · ${countsOf({ added: sum("added"), removed: sum("removed") })}`, t.columns - 2), s(C.text, C.bg, { bold: true }), t)
    text(frame, t.x + 1, t.y + 1, truncate(git.why || against(), t.columns - 2), s(C.faint), t)
    state.tree = { ...t, y: t.y + 2, rows: Math.max(0, t.rows - 2) }
  }
  const t = state.tree
  if (state.follow) state.treeTop = scrollIntoView(state.treeTop, state.idx, t.rows, all.length)
  state.follow = false
  state.treeTop = clamp(state.treeTop, 0, Math.max(0, all.length - t.rows))
  if (state.side === "recent" && !newest.files.length) wrap("No markdown, HTML or image files in these folders yet.", t.columns - 2).forEach((l, i) => text(frame, t.x + 1, t.y + i, l, s(C.faint), t))
  all.slice(state.treeTop, state.treeTop + t.rows).forEach((r, i) => {
    const y = t.y + i
    const on = state.treeTop + i === state.idx
    const bg = on ? (state.focus === "tree" ? C.sel : C.card) : C.bg
    if (on) paint(frame, { x: t.x, y, columns: t.columns, rows: 1 }, s(C.text, bg))
    if (r.match) return drawMatch(frame, r.match, { ...t, y, rows: 1 }, on, bg, s)
    const isOpen = !r.dir && r.path === state.doc?.path
    const x = text(frame, t.x + 1 + r.depth * 2, y, r.dir ? (r.open ? "▾ " : "▸ ") : isOpen ? "● " : isImage(r.path) ? "▦ " : "  ", s(isOpen ? C.badge : C.faint, bg), t)
    if (state.side === "recent") { // name, folder, age at the right edge; where there is room, a long name leaves some for the folder
      const end = t.x + t.columns - 1 - r.note.length, room = end - x - 1, dir = tilde(dirname(r.path))
      const nx = text(frame, x, y, truncate(r.name, Math.max(1, room > 30 ? room - 11 : room)), s(isOpen ? C.badge : on ? C.text : C.sub, bg, { bold: isOpen || (on && state.focus === "tree") }), t)
      if (end - nx > 5) text(frame, nx + 1, y, pathTail(dir, end - nx - 2), s(C.faint, bg), t)
      text(frame, end, y, r.note, s(C.faint, bg), t)
      return
    }
    // After the name: a file's mark, or how many changed files are in a closed folder; at the edge of a wide pane its lines.
    const mark = r.change && MARK[r.change.state], inside = r.dir && !r.open ? git.folders.get(r.path) ?? 0 : 0
    const after = r.note || (inside ? String(inside) : mark?.sign ?? ""), end = t.x + t.columns - 1, gone = r.change?.state === "deleted"
    const w = Math.max(1, end - x - (after ? after.length + 1 : 0)), lines = r.change && t.columns >= WIDE_TREE ? countsOf(r.change) : ""
    const name = (r.depth ? truncate : pathTail)(r.name, lines && w - lines.length - 1 >= 10 ? w - lines.length - 1 : w)
    const nx = text(frame, x, y, name, s(isOpen ? C.badge : gone ? C.faint : r.dir ? C.accent : on ? C.text : C.sub, bg, { bold: isOpen || (on && state.focus === "tree") }), t)
    if (after) text(frame, nx + 1, y, after, s(r.note ? C.faint : mark?.fg ?? C.code, bg, { bold: !!mark }), t)
    if (lines && end - lines.length > nx + 2) text(frame, end - lines.length, y, lines, s(C.faint, bg), t)
  })
}

/** A match in the list: its line number, and as much of the line as fits, with the match in it. */
function drawMatch(frame: Frame, m: FileMatch, t: Rect, on: boolean, bg: number, s: Style) {
  const flat = m.text.replace(/[\x00-\x1f\x7f]/g, " "), x = text(frame, t.x + 1, t.y, String(m.line + 1).padStart(5) + "  ", s(C.faint, bg), t), room = t.x + t.columns - 1 - x
  let from = Math.min(m.start, flat.search(/\S|$/))
  if (widthOf(flat.slice(from, m.end)) > room) { // too far on: some of what is before it, and the match
    from = m.start
    while (from > 0 && widthOf(flat.slice(from - 1, m.start)) < room / 3) from--
    if (!flat.slice(from).isWellFormed()) from++
  }
  const clip = { ...t, columns: t.columns - 1 }, lead = from > flat.search(/\S|$/) ? "…" : ""
  const a = text(frame, x, t.y, lead + flat.slice(from, m.start), s(on ? C.text : C.sub, bg), clip), b = text(frame, a, t.y, flat.slice(m.start, m.end), s(C.code, bg, { bold: true }), clip)
  text(frame, b, t.y, flat.slice(m.end), s(on ? C.text : C.sub, bg), clip)
}

function drawReader(frame: Frame, s: Style) {
  const b = state.body, area = pageArea()
  if (!state.doc) {
    state.total = 0
    text(frame, area.x, area.y, truncate(state.narrow ? "No file is open: w shows the list." : "Pick a file on the left with ↑↓.", area.columns), s(C.faint))
    return
  }
  const was = laid, lines = layout(frame, state.doc, area.columns)
  state.total = lines.length
  // Laid out again: a selection stays when the same text is still there, as when a line is added at the end.
  if (laid !== was && !(state.sel && laid.path === was.path && textOf(lines, state.sel) === textOf(was.lines, state.sel))) state.sel = state.drag = undefined
  land(state.doc)
  if (state.doc.toEnd) Object.assign(state.doc, { offset: maxTop(), toEnd: false })
  landFind(state.doc)
  // The offset itself is left alone: a file caught half-written, or gone for a moment, comes back where you were.
  const top = Math.min(state.doc.offset, maxTop())
  if (state.select) {
    // Line numbers aren't page text: they are left out, and the rows stay where they are.
    const numbered = state.doc.diff ? state.doc.diff.lines.length : state.doc.kind === "code" && !state.doc.raw && !state.doc.say && state.doc.source.trim()
    drawLines(frame, area, lines.slice(top, top + area.rows).map((r) => (numbered ? r.slice(1) : r)))
    return
  }
  drawLines(frame, area, lines, top)
  drawShots(frame, area, top, s)
  drawHits(frame, state.doc, area, top, s)
  if (state.lit?.doc === state.doc) {
    const row = rowOf(state.lit.line)
    for (let r = row; r === row || goesOn(lines[r]); r++) restyle(frame, area, r - top, 0, Infinity, s(C.bg, C.accent, { bold: true }))
  }
  if (state.sel) {
    const { from, to } = state.sel, reversed = s(C.text, C.bg, { inverse: true })
    for (let r = Math.max(top, from.row); r <= Math.min(to.row, top + area.rows - 1, lines.length - 1); r++) {
      if (!spotOf(lines[r])) restyle(frame, area, r - top, Math.max(startOf(lines[r]), r === from.row ? from.col : 0), r === to.row ? to.col : Infinity, reversed)
    }
  }
  // A match is marked at its own row: a paragraph's line isn't known better than by where the paragraph starts.
  const mine = find.doc === state.doc && find.cur >= 0 && hit(find.cur).line === state.doc.mark ? cellsOf(state.doc, find.cur)[0]!.row : rowOf(state.doc.mark)
  const y = state.doc.mark < 0 ? -1 : b.y + mine - top
  if (y >= b.y && y < b.y + b.rows) text(frame, b.x, y, "▸", s(C.badge, C.bg, { bold: true }))
}
const maxTop = () => Math.max(0, state.total - state.body.rows)
/** Where the page's rows are drawn: the reader without its margins. */
const pageArea = (): Rect => { const b = state.body; return { x: b.x + (state.select ? 0 : 2), y: b.y, columns: Math.max(1, b.columns - 4), rows: b.rows } }

/** Give the cells of one row, from column `a` to column `b`, another style. */
function restyle(frame: Frame, area: Rect, y: number, a: number, b: number, style: number) {
  if (y < 0 || y >= area.rows) return
  const { styles, widths, columns } = frame.cells, row = (area.y + y) * columns + area.x
  let from = row + a, to = row + Math.min(b, area.columns - 1)
  if (from > to) return
  if (a > 0 && !widths[from]) from-- // the second half of a wide character: all of it
  if (to < row + area.columns - 1 && !widths[to + 1]) to++
  styles.fill(style, from, to + 1)
}

/** Make the jumps asked for since the last frame. Only here is it known which row a line is on. */
function land(d: Doc) {
  const { jump, step } = d
  d.jump = -1; d.step = 0
  if (said(d)) return
  const go = (line: number) => { d.mark = line; d.offset = Math.min(rowOf(line), maxTop()) }
  if (d.diff) { // a hunk shows from the rule above it, with its first change marked
    const { diff } = d, hunks = diff.hunks, here = d.mark >= 0 ? d.mark : maxTop() && d.offset ? lineOfRow(Math.min(d.offset, maxTop())) : -1
    const show = (i: number) => { const h = hunks.findLast((h) => h.from <= i); go(i); if (h && i - h.from <= 3) d.offset = Math.min(rowOf(h.from) - 1, maxTop()) }
    if (jump >= 0 && diff.lines.length) show(diffLine(diff, jump))
    if (!step) return
    const i = step > 0 ? hunks.findIndex((h) => h.first > here) : hunks.findLastIndex((h) => h.first < here)
    if (i < 0) return say(!hunks.length ? "no changes here" : step > 0 ? "no hunk after this one" : "no hunk before this one")
    const to = clamp(i + step - Math.sign(step), 0, hunks.length - 1)
    show(hunks[to]!.first)
    return say(`hunk ${to + 1} of ${hunks.length}`)
  }
  if (jump >= 0) go(jump)
  if (!step) return
  // On a page that fits, no row is "where you are" until a heading is marked: n starts at the first one.
  const heads = outline(d).heads, here = d.mark >= 0 ? rowOf(d.mark) : maxTop() ? Math.min(d.offset, maxTop()) : -1
  const i = step > 0 ? heads.findIndex((h) => rowOf(h.line) > here) : heads.findLastIndex((h) => rowOf(h.line) < here)
  if (i < 0) say(!heads.length ? "no headings here" : step > 0 ? "no heading after this one" : "no heading before this one")
  else {
    const to = clamp(i + step - Math.sign(step), 0, heads.length - 1), h = heads[to]!, lit = { doc: d, line: h.line }
    go(h.line)
    say(`heading ${to + 1} of ${heads.length}: ${h.text || "(no text)"}`)
    state.lit = lit
    setTimeout(() => { if (state.lit === lit) { state.lit = undefined; if (!state.select) app.redraw() } }, 2000)
  }
}

const KEYS: [string, string][] = [
  ["⇥ / w", `switch between the tree and the reader${NARROW > 0 ? ` (in a pane under ${NARROW} columns: which one shows)` : ""}`],
  ["↑↓ / j k", "tree: move, and the file you stop on shows in the reader (not in a narrow pane) · reader: scroll"],
  ["⏎", "go to the reader with the file; expand or collapse a folder"],
  ["→ / d", "in the tree: go to the reader with the file; expand a folder"],
  ["← / u", "in the tree: collapse the folder, or go up to it; on the top row the same as -"],
  ["J K / ⇧↓ ⇧↑", "the next and previous file in the list, also from the reader; closed folders are skipped"],
  ["-", "start the tree one folder higher, up to the folder your home folder is in"],
  [".", "start the tree at the folder the cursor is on"],
  ["~", "start the tree at your home folder"],
  ["`", "back to where the tree started before, as you left it; again to come back here"],
  ["P", "the places used lately, also before this view was opened: ⏎ goes to one, with the file that was open there"],
  ["z Z", "close every folder; open the ones down to the open file again"],
  ["/", "filter by file name in the folders opened so far (esc or x clears it)"],
  ["PgUp PgDn u d", "in the reader: a page up or down; space is a page down too"],
  ["g G", "start and end of the file"],
  ["l", "the page's links: ⏎ opens a file here (at its heading or line), a web address in the browser"],
  ["h", "the page's headings: ⏎ goes to one"],
  ["i", "the images in a markdown page: ⏎ opens one, where a GIF plays. In the page each shows over its text (files.inlineImages)"],
  ["] [ / n p", "next and previous heading"],
  ["ctrl+f", "find in the open page, or in the text you edit: ⏎ and ⇧⏎ (or ↓ ↑) go to the next and previous match, alt+w looks for whole words, alt+r takes a regular expression, ⇥ goes to the page with the matches marked, esc ends the search. Capitals count only when you type one"],
  ["n N", "while matches are marked: the next and previous one (p goes back too)"],
  ["S", "find in the files of the tree (ctrl+shift+f does it too): the matches are listed in its place, ⏎ goes to one, esc or t shows the tree. What git ignores and linked folders are not searched"],
  ["R", "the results of that search again, or the tree"],
  ["M", "the changed files alone, the newest first, or the tree again. The marks: + new, ~ modified, - deleted, → renamed, ! conflict; a closed folder has the number of changed files in it"],
  ["B", "in the changed files: compare with the last commit, or with the branch or commit files.changes.since names"],
  ["D", "the open file's diff, or the file again. In a diff, n and p go to the next and previous hunk, and e edits at the marked line (a click marks one)"],
  ["⌫ / b", "back to the file that was open before, where you left it"],
  ["+ - 0 1", "on a picture, in the reader: larger, smaller, all of it, its real size; the arrows move one that is larger than the pane"],
  ["space , .", "on a GIF, in the reader: pause or play; a frame back or on"],
  ["r", "rendered or raw (a web page: its text or its source; a picture: its details)"],
  ["o", "open a markdown, HTML or image file in the browser, where a page follows its changes while this view is open; any other file in its own app"],
  ["O", "copy the address of that page (of any file in these folders)"],
  ["e", CFG_EDITOR ? `edit the file in a new pane with ${CFG_EDITOR} (files.editor)` : "edit the file here, in the reader's place (set files.editor to use another editor; $VISUAL and $EDITOR aren't used)"],
  ["E", "edit the file here, also when files.editor is set"],
  ["editing", "ctrl+s saves, esc closes and asks first when something isn't saved; ctrl+z and ctrl+y undo and redo, shift or the mouse selects, ctrl+c and ctrl+x copy and cut; shift+tab or a click goes to the tree, w back"],
  ["t", "the tree, or the newest markdown, HTML and image files in its folders"],
  ["F", "follow: a file that is written or changed in the tree's folders opens by itself. While you are using the page it waits: the footer names it, and ⏎ or F opens it"],
  ["drag", "in the reader: select text, copied when you let go; past the edge it scrolls. A double click takes the word, a triple click the line"],
  ...(OWN.has("a") ? [] : [["a", "select the whole page and copy it as it is shown"] as [string, string]]),
  ["esc", "clear the selection (without one: back to the tree)"],
  ["s", "select mode: only the page shows and the terminal has the mouse, so its own selection works (a long press on a phone); s or esc leaves"],
  ["c", "copy the whole file, as it is on disk (of a picture: its path)"],
  ["C", "copy one of the page's code blocks: ⏎ copies the one you choose"],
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
  const wrote = news(false)
  if (wrote) text(frame, Math.max(1, main.columns - widthOf(wrote) - 1), footY, wrote, s(C.accent, C.bg, { bold: true }))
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
  const at = [state.flash, news(false)].filter(Boolean).join(" · ") || (l.rows.length > fit ? `${l.cur + 1} of ${l.rows.length}` : "")
  text(frame, 1, footY, truncate(`↑↓ choose · ⏎ ${l.verb} · q close`, main.columns - widthOf(at) - 4), s(C.faint))
  if (at) text(frame, Math.max(1, main.columns - widthOf(at) - 1), footY, truncate(at, main.columns - 2), s(state.flash || following.next ? C.accent : C.faint, C.bg, { bold: !!state.flash || !!following.next }))
}
/** Where a list's rows are: under its title, its second line and an empty one. */
const listBox = (main: Rect): Rect => { const top = state.list?.sub ? 3 : 2; return { x: main.x, y: main.y + top, columns: main.columns, rows: main.rows - top } }

// ── keys ─────────────────────────────────────────────────────────────────────────────────
const say = (m: string, ms = 4000) => { state.flash = m; state.flashEnd = Date.now() + ms }
function flash(m: string, ms?: number) { say(m, ms); app.redraw() }

/** Put text on two clipboards: the terminal's (OSC 52), which is the one of whoever is attached, from a phone or a laptop
 *  too, and this machine's (macOS, Wayland or X). pbcopy reads its input in the locale's encoding, and a view opened by a
 *  ctrl+b key may have none: without UTF-8 an "é" would arrive as two other letters. */
function copyText(t: string | Buffer, frame: Frame) {
  frame.copy(t.toString()) // first: where both are one clipboard, the exact bytes come last
  for (const [cmd, args] of [["pbcopy", []], ["/usr/bin/pbcopy", []], ["wl-copy", []], ["xclip", ["-selection", "clipboard"]]] as [string, string[]][]) {
    try { execFileSync(cmd, args, { input: t, stdio: ["pipe", "ignore", "ignore"], timeout: 5000, env: { ...process.env, LC_ALL: "en_US.UTF-8" } }); return } catch {}
  }
}
const linesOf = (t: string) => { const n = t ? t.replace(/\n$/, "").split("\n").length : 0; return `${n} line${n === 1 ? "" : "s"}` }

/** c: the whole file, byte for byte. */
function copyFile(frame: Frame) {
  const d = state.doc
  if (!d) return flash("no file is open")
  if (d.kind === "image") { copyText(d.path, frame); return flash("path copied") }
  if (d.say) return flash("nothing copied: this file isn't shown")
  try {
    const bytes = readFileSync(d.path)
    copyText(bytes, frame)
    flash(`copied ${linesOf(bytes.toString())}`)
  } catch (e) { flash(`nothing copied: ${basename(d.path)} can't be read (${(e as NodeJS.ErrnoException).code})`) }
}

/** The page's code blocks, each as it is written, without the marks of the list or quote it is in. */
const codeBlocks = (d: Doc) => [...everyBlock(pageOf(d).blocks)].filter((b) => b.k === "code")
/** C: the page's code blocks; ⏎ copies one. */
function listCode(frame: Frame) {
  const d = state.doc
  if (!d) return flash("no file is open")
  const all = codeBlocks(d)
  if (!all.length) return flash(d.kind === "code" ? "this whole file is code: c copies it" : "no code blocks in this page")
  openList(`CODE BLOCKS · ${all.length}`, "", "copy it", all.map((b): Choice => {
    const source = b.lines.join("\n")
    return { text: b.lines.find((l) => l.trim())?.trim().replace(/\t/g, " ") ?? "(empty)", note: [linesOf(source), b.lang].filter(Boolean).join(" · "), act: () => { copyText(source, frame); flash(`copied ${linesOf(source)}`) } }
  }))
}

// ── selecting ────────────────────────────────────────────────────────────────────────────
/** Copy what is selected and say how much it was. A selection without any text in it goes. */
function copySelection(frame: Frame) {
  const text = state.sel ? textOf(laid.lines, state.sel) : ""
  if (!text.trim()) { state.sel = undefined; return }
  copyText(text, frame)
  flash(`copied ${amount(laid.lines, state.sel!)}`)
}

/** a: the whole page, as it is shown. */
function selectAll(frame: Frame) {
  const d = state.doc
  if (!d) return flash("no file is open")
  if (said(d)) return flash("nothing copied: this file isn't shown")
  if (isPicture(d)) return flash("a picture has no text: c copies its path, r shows its details")
  if (!d.diff && !d.source.trim()) return flash("nothing copied: this file is empty")
  state.focus = "reader"
  const lines = layout(frame, d, Math.max(1, (state.narrow ? MAIN : state.body).columns - 4))
  state.sel = { from: { row: 0, col: 0 }, to: { row: lines.length - 1, col: Infinity } }
  copySelection(frame)
}

/** The cell of the page under the pointer, or the nearest one. Under the page's last row it is one past the text. */
function cellAt(x: number, y: number): Pos {
  const a = pageArea(), row = Math.min(state.doc?.offset ?? 0, maxTop()) + clamp(y - a.y, 0, a.rows - 1)
  return row < state.total ? { row, col: clamp(x - a.x, 0, a.columns - 1) } : { row: state.total, col: 0 }
}

/** A press on the page: a new selection starts here. The second one on the same cell takes the word, the third the line. */
function pressPage(x: number, y: number) {
  state.sel = state.drag = undefined
  if (!state.doc || said(state.doc) || isPicture(state.doc)) return
  if (state.doc.diff?.lines.length) state.doc.mark = lineOfRow(cellAt(x, y).row) // for e
  const at = cellAt(x, y), last = state.press, time = Date.now()
  const count = same(at, last.at) && time - last.time < 500 ? last.count % 3 + 1 : 1
  state.press = { at, time, count }
  state.drag = { from: at, x, y, by: count === 1 ? undefined : count === 2 ? wordAt : lineAt }
  extend()
}

/** Select from where the button went down to where the pointer is. */
function extend() {
  const d = state.drag!, to = cellAt(d.x, d.y), by = d.by ?? ((_: Line[], p: Pos): Range => ({ from: p, to: p }))
  const a = by(laid.lines, d.from), b = by(laid.lines, to)
  const sel = !d.by && same(d.from, to) ? undefined : a && b ? union(a, b) : a ?? b
  if (!sel) { state.sel = undefined; return }
  // A picture is in it whole, with the text under it, or not at all.
  const first = spotOf(laid.lines[sel.from.row]), last = spotOf(laid.lines[sel.to.row])
  state.sel = { from: first ? { row: sel.from.row - first.at, col: 0 } : sel.from, to: last ? { row: sel.to.row - last.at + last.all - 1, col: Infinity } : sel.to }
}

let rolling: NodeJS.Timeout | undefined
/** While the pointer is held above or under the page, scroll that way, a row at a time. The terminal says nothing while
 *  it doesn't move, so this keeps its own time. */
function roll() {
  const d = state.drag, b = state.body, n = !d || state.select ? 0 : d.y < b.y ? -1 : d.y >= b.y + b.rows ? 1 : 0
  if (!n) { clearInterval(rolling); rolling = undefined; return }
  rolling ??= setInterval(roll, 40)
  const from = Math.min(state.doc?.offset ?? 0, maxTop())
  if (from + n < 0 || from + n > maxTop()) return
  scrollBy(n)
  extend()
  app.redraw()
}

/** The mouse while the button is down on the page: a drag, or the button let go. */
function dragPage(m: NonNullable<Key["mouse"]>, frame: Frame): boolean {
  const d = state.drag!
  if (m.button !== "left" && m.button !== "none") return false
  if (m.action === "drag" || m.action === "release") { d.x = m.x; d.y = m.y; extend() }
  if (m.action === "drag") { if (!rolling) roll(); return true }
  // A move without a button means it was let go where the terminal couldn't tell.
  state.drag = undefined
  roll()
  copySelection(frame)
  return true
}

// tui asks for every move of the mouse (1003). A terminal that only knows clicks (1000) gets that first; tui's own
// "mouse off" ends both.
const askForClicks = () => { if (process.stdout.isTTY && process.env.TERM?.toLowerCase() !== "dumb") process.stdout.write("\x1b[?1000h") }

/** s: hand the mouse to the terminal and show the page alone, or take it back. */
function selectMode(on: boolean) {
  if (on && !state.doc) return flash("no file is open")
  if (on && isPicture(state.doc)) return flash("a picture has no text to select: r shows its details")
  state.select = on
  state.sel = state.drag = undefined
  if (!on) askForClicks()
  if (on) { state.focus = "reader"; state.flash = "" } else if (state.doc) load(state.doc)
}

let rexBin = process.env.REX_BIN ?? ""
/** Run rex without stopping the view; `done` gets "" or the first line of what went wrong, and what rex printed. */
function rex(args: string[], done: (err: string, out: string) => void) {
  // As in place.ts: a view opened by a ctrl+b key may not have rex on its PATH.
  if (!rexBin) try { rexBin = execFileSync("/bin/sh", ["-lc", "command -v rex"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() } catch {}
  execFile(rexBin ||= "rex", args, { maxBuffer: 8 << 20 }, (e, out, err) => done(e ? (err.trim() || e.message).split("\n")[0]! : "", out))
}

/** What o opens in the browser: pages and pictures. */
const isPage = (d: Doc) => d.own !== "code" && d.own !== "text"
let server: undefined | { folders: string; up: Promise<Preview> }
/** The server of the pages in the folders the tree shows. It gets a copy of them: when the tree starts somewhere else, it
 *  is closed and another one started, so an address handed out before never opens more than it did then. */
function previewServer(): Promise<Preview> {
  const roots = [...ROOTS, ...[...came].filter((c) => ROOTS.some((r) => isUnder(c, r)))], folders = roots.join("\0"), old = server
  if (old?.folders === folders) return old.up
  const start = () => startPreview({ roots, bind: CFG.preview?.bind, host: CFG.preview?.host, ignore: CFG.ignore })
  const mine = server = { folders, up: old ? old.up.then((p) => p.close(), () => {}).then(start) : start() }
  mine.up.then((p) => {
    if (server !== mine) return
    state.preview = p
    if (old) flash("preview restarted")
  }, (e) => {
    if (server !== mine) return
    server = state.preview = undefined
    if (old) flash(`no preview: ${(e as Error).message}`)
  })
  return mine.up
}
/** The address of a file's page; undefined for a file outside this view's folders. The server starts with the first
 *  one, and goes with this process. */
async function pageUrl(file: string): Promise<string | undefined> {
  for (;;) {
    const up = previewServer(), preview = await up
    if (server?.up === up) return preview.urlOf(file) // else the tree went somewhere else meanwhile
  }
}

/** o: a page or a picture in the browser; any other file in its own app, on the computer the Rex app runs on. */
async function openOutside() {
  const d = state.doc
  if (!d) return flash("no file is open")
  const name = basename(d.path), opened = (err: string) => flash(err ? `couldn't open it: ${err}` : `opened ${name}`)
  try {
    const url = isPage(d) ? await pageUrl(d.path) : undefined, words = url ? commandWords(CFG.browser, "{url}", url) : []
    if (words.length) { flash(`opening ${name}…`); start(programPath(words[0]!), words.slice(1), dirname(d.path), opened) }
    else rex(["open", url ?? d.path], (err) => {
      // Rex opens a file only for an app on another computer, by downloading it. On this one, the system's opener does it.
      if (!err || url || !/another computer/i.test(err)) return opened(err)
      execFile(process.platform === "darwin" ? "open" : "xdg-open", [d.path], (e) => opened(e ? `no app on this computer opened ${name}` : ""))
    })
  } catch (e) { flash(`no preview: ${(e as Error).message}`) }
}

/** O: the address of the open file's page, copied and shown. */
async function copyUrl(frame: Frame) {
  const d = state.doc
  if (!d) return flash("no file is open")
  try {
    const url = await pageUrl(d.path)
    if (!url) return flash(`no preview: ${basename(d.path)} isn't a file in this view's folders`)
    copyText(url, frame)
    flash(`copied ${url}`, 10_000)
  } catch (e) { flash(`no preview: ${(e as Error).message}`) }
}

/** A command from the config as words, with `value` in place of its `slot`, or at the end when it has none. */
function commandWords(command: unknown, slot: string, value: string): string[] {
  const cmd = String(command ?? "").trim()
  // Split here, not by a shell, so nothing in a path needs quoting. Quotes hold words together; ~/ is the home folder.
  const words = (cmd.match(/(?:[^\s"']|"[^"]*"|'[^']*')+/g) ?? []).map((a) => a.replace(/"([^"]*)"|'([^']*)'/g, "$1$2").replace(/^~(?=\/)/, HOME))
  if (words.length && !cmd.includes(slot)) words.push(slot)
  return words.map((a) => a.replaceAll(slot, () => value))
}
/** Where a program is. As in rex(): the PATH of a view opened by a ctrl+b key may be short, a login shell's isn't. */
function programPath(name: string): string {
  if (name.includes("/")) return name
  try {
    const at = execFileSync("/bin/sh", ["-lc", 'command -v "$1"', "sh", name], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
    if (at.startsWith("/")) return at
  } catch {}
  return name
}

// ── editing ──────────────────────────────────────────────────────────────────────────────
const NOT_EDITED = "images aren't edited here: o opens it"
/** e with files.editor set: the open file in that editor, in a pane under this one that closes with it. */
function editOutside() {
  if (!state.doc) return flash("no file is open")
  if (state.doc.kind === "image") return flash(NOT_EDITED)
  const words = commandWords(CFG_EDITOR, "{file}", state.doc.path), pane = process.env.REX_BLOCK
  if (!pane) return flash("not running inside Rex: E edits it here")
  rex(["split", "-b", pane, "--split=below", "--ratio", "60", "--", ...words], (err) => { if (err) flash(`couldn't open the editor: ${err}`) })
}

/** An HTML page shown as text has lines of its own, which say nothing about the ones in its source. */
const sourceLines = (d: Doc) => !!d.diff || d.kind !== "html" || d.raw

/** E, and e without files.editor: the open file in the editor, in the reader's place and at the line it was showing. */
function editHere(frame: Frame) {
  const d = state.doc
  if (!d) return flash("no file is open")
  if (state.edit) { state.focus = "reader"; return }
  if (d.kind === "image") return flash(NOT_EDITED)
  try {
    // From disk, before its text: the reader's copy has other line ends, and none of what it doesn't show. A change
    // between the two is then found when saving.
    const st = statSync(d.path)
    if (!st.isFile()) return flash(`${basename(d.path)} isn't a regular file, so it can't be edited`)
    const text = readFileSync(d.path, "utf8")
    const known = !said(d) && laid.path === d.path && sourceLines(d), at = known ? lineInView(d) : 0
    const line = d.jump >= 0 ? d.jump + 1 : (known && d.diff ? fileLine(d.diff, at) : at) + 1
    const copy = (t: string) => { const n = [...t].length; copyText(t, frame); say(`copied ${t.includes("\n") ? linesOf(t) : `${n} character${n === 1 ? "" : "s"}`}`) }
    endFind()
    state.edit = { ed: createEditor({ path: d.path, text, mtimeMs: st.mtimeMs, line, copy }), doc: d }
    Object.assign(state, { focus: "reader", typing: false, sel: undefined, drag: undefined, flash: "" })
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    flash(code ? `${basename(d.path)} can't be read (${code})` : (e as Error).message) // EditorRefused says it in words
  }
}

/** The keys are the editor's: it has the focus, or it asked something. */
const typesHere = () => !!state.edit && !prompt.on && (state.focus === "reader" || state.edit.ed.asking)

/** Do something the editor is in the way of. With unsaved text it asks first, and `then` waits for its answer. */
function leave(then: () => void) {
  const e = state.edit
  if (!e) return then()
  if (prompt.on) closePrompt()
  e.then = then
  if (e.ed.leave()) closeEditor()
  else Object.assign(state, { focus: "reader", typing: false, flash: "" })
}

/** Back to the reader, at the line the cursor was on, and on to what waited for that. */
function closeEditor() {
  const { ed, doc, then } = state.edit!
  state.edit = undefined
  endFind()
  load(doc)
  changedOnDisk()
  if (doc.diff) void readDiff(doc, ed.line - 1)
  else if (sourceLines(doc)) {
    doc.jump = ed.line - 1
    if (laid.path === doc.path) doc.offset = rowOf(doc.jump) // for b, when it isn't drawn before the next file
  }
  then?.()
}

function editorKey(key: Key, ch: string): boolean {
  const e = state.edit!, unsaved = e.ed.dirty, did = e.ed.key(key, ch)
  if (did === "ignored") {
    if (!matchesShortcut(key, "shift+tab")) return false
    state.focus = "tree"
    return true
  }
  if (did === "saved") { load(e.doc); changedOnDisk() }
  if (did === "saved" || (did === "close" && unsaved && !e.ed.dirty)) say("saved") // s in its question saves too
  if (did === "close") closeEditor()
  else if (!e.ed.asking) e.then = undefined // the answer was to stay
  return true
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
    if (l.kind === "anchor") return { text, note, act: () => leave(() => { showOpen(); goToAnchor(d, l.anchor ?? "") }) }
    const { file, line } = linkFile(l.path!), st = stat(file)
    if (!st) return { text, note: `${l.target} · not there`, off: `${l.target} isn't there`, act() {} }
    return { text, note, act: () => (st.isDirectory() ? openFolder(file) : leave(() => followFile(file, line, l.anchor))) }
  }))
}
/** i: the page's images. */
function listImages() {
  const d = state.doc
  if (!d) return flash("no file is open")
  const all = outline(d).images
  if (!all.length) return flash(d.kind === "markdown" ? "no images in this page" : "images are listed in markdown pages only")
  openList(`IMAGES · ${all.length}`, "", "open", all.map((l): Choice => {
    const text = l.text || basename(l.path ?? l.target), note = l.target === text ? "" : l.target
    if (l.kind === "url") return { text, note, act: () => openUrl(l.target) }
    if (!stat(l.path!)) return { text, note: `${l.target} · not there`, off: `${l.target} isn't there`, act() {} }
    return { text, note, act: () => leave(() => followFile(l.path!, -1)) }
  }))
}
function followFile(file: string, line: number, anchor?: string) {
  if (state.doc) state.doc.passed = false // a page a link was followed from is one to come back to
  const d = openFile(file)
  showOpen()
  if (anchor !== undefined) goToAnchor(d, anchor)
  else if (line >= 0) {
    if (d.kind === "html") d.raw = true // the number counts the page's source lines
    d.diff = undefined
    d.jump = Math.min(line, Math.max(0, d.count - 1))
  }
}
/** A link to a folder: shown in the tree, when it is in there. */
function openFolder(dir: string) {
  const root = ROOTS.findIndex((r) => dir === r || isUnder(dir, r))
  if (root < 0) return flash(`${tilde(dir)} is a folder outside this tree`)
  if (state.side !== "tree") showSide("tree")
  state.filter = ""
  openTo(root, dir)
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
  openList(`HEADINGS · ${heads.length}`, "", "go there", heads.map((h) => ({ text: "  ".repeat(h.level - min) + (h.text || "(no text)"), note: "", act: () => leave(() => { showOpen(); goToLine(d, h.line) }) })), at)
}

/** ] and [: a heading on or back. */
function stepHeading(n: number) {
  const d = state.doc
  if (!d) return flash("no file is open")
  if (d.kind === "image" && !d.diff) return flash("a picture has no headings")
  if (d.kind === "html" && !d.diff) d.raw = false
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

/** Start a program that goes on when the view closes. It has no terminal, so it can't draw over this view. `done` gets
 *  "" or the first line of what went wrong. */
function start(program: string, args: string[], cwd: string, done: (err: string) => void) {
  let err = "", over = false
  const end = (said: string) => { if (!over) { over = true; done(said) } }
  const child = spawn(program, args, { cwd, detached: true, stdio: ["ignore", "ignore", "pipe"] })
  child.stderr.on("data", (b) => { if (err.length < 4096) err += b })
  child.on("error", (e) => end(e.message))
  child.on("close", (code, signal) => end(code === 0 ? "" : stripVTControlCharacters(err).split("\n").map((l) => l.trim()).find(Boolean) ?? `failed (${signal ?? `exit ${code}`})`))
}

/** Run a command on the open file, in the file's folder. */
function runCommand(label: string, run: string, file: string) {
  state.running.push(label)
  // A login shell, as in rex(): a view opened by a ctrl+b key may have a short PATH.
  start("/bin/sh", ["-lc", shellCommand(run), "sh", file], dirname(file), (err) => {
    state.running.splice(state.running.indexOf(label), 1)
    flash(`${label}: ${err || "done"}`)
  })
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
const step = (n: number) => { const all = rows(); moveTo(cursor(all) + n, all); rest() }
const selected = () => { const all = rows(); return all[cursor(all)] }
const scrollTo = (n: number) => { if (state.doc && !said(state.doc)) Object.assign(state.doc, { offset: clamp(n, 0, maxTop()), mark: -1 }) }
const scrollBy = (n: number) => isPicture(state.doc) ? pan(0, n) : scrollTo(Math.min(state.doc?.offset ?? 0, maxTop()) + n)

/** The reader's keys: scrolling. */
function scrollKey(key: Key, ch: string): boolean {
  const is = (k: string) => matchesShortcut(key, k), page = Math.max(1, state.body.rows - 2)
  if (is("up") || ch === "k") scrollBy(-1)
  else if (is("down") || ch === "j") scrollBy(1)
  else if (is("pageup") || ch === "u") scrollBy(-page)
  else if (is("pagedown") || ch === " " || ch === "d") scrollBy(page)
  else if (ch === "g" || is("home")) scrollTo(0)
  else if (ch === "G" || is("end")) scrollTo(maxTop())
  else return false
  return true
}

/** ⏎, → or a click on a row: read or fold a folder, open a file. */
function activate(r: Row | undefined, how: "enter" | "right" | "click") {
  if (!r) return
  if (r.dir) {
    if (expanded.has(r.key) && !state.filter) { if (how !== "right") expanded.delete(r.key) }
    else { expanded.add(r.key); list(r.path) }
    return
  }
  const open = () => {
    openFile(r.path)
    state.typing = false
    if (how !== "click" || state.narrow) state.focus = "reader"
    if (state.side === "results") showMatch(r)
  }
  if (r.path === state.edit?.doc.path) open() // the file that is being edited
  else leave(open)
}

/** ←: fold the folder the cursor is on, else go to the folder above, which for the tree's first row isn't in it yet. */
function collapse() {
  const all = rows(), at = cursor(all), r = all[at]
  if (!r) return
  if (r.dir && r.depth === 0) return treeKey("-")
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
function clearFilter() { state.filter = ""; state.typing = false; state.follow = true; if (state.side === "tree") pointAt(state.doc?.path) }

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
function mouse(m: NonNullable<Key["mouse"]>, frame: Frame): boolean {
  const turn = m.action === "scroll-up" ? -3 : m.action === "scroll-down" ? 3 : 0
  if (prompt.on && m.action === "press") closePrompt()
  // The editor's: all in its area, and a drag from there that goes past it.
  if (state.edit && (inside(state.body, m.x, m.y) || (!turn && m.action !== "press"))) {
    const press = m.action === "press" && m.button === "left"
    if (press) { state.focus = "reader"; state.typing = false }
    return state.edit.ed.mouse(m, pageArea()) || press
  }
  if (turn) {
    if (state.drag) { scrollBy(turn); Object.assign(state.drag, { x: m.x, y: m.y }); extend() }
    else if (inside(state.body, m.x, m.y)) scrollBy(turn)
    else if (inside(state.tree, m.x, m.y)) state.treeTop += turn // clamped when drawn; the cursor stays where it is
    else return false
    return true
  }
  if (state.drag && m.action !== "press") return dragPage(m, frame)
  if (m.action !== "press" || m.button !== "left") return false
  state.drag = undefined
  if (inside(state.body, m.x, m.y)) { state.focus = "reader"; state.typing = false; pressPage(m.x, m.y); return true }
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
if (START) { openTo(0, START); state.cur = keyOf(0, START) }
if (first) { openFile(expand(first)); reveal(expand(first)); state.focus = "reader" }
if (argv().includes("--recent")) showSide("recent")
notePlace()

askForClicks()
watchRoots()
watchGit()
const app = runApp({
  view,
  mouse: { motion: true },
  keys: (key, frame) => {
    if (key.name === "reply") { // the terminal's answer to askForGraphics()
      if (key.text !== "Gi=31;OK") return false
      return frame.graphics = true
    }
    if (key.mouse?.action !== "move") following.key = Date.now()
    const is = (k: string) => matchesShortcut(key, k)
    const ch = key.name === "char" && !key.ctrl && !key.alt ? key.text : ""
    // Any key but the ones that move on is about the file the cursor is on, also when that one isn't shown yet.
    if (!key.mouse && !is("up") && !is("down") && ch !== "j" && ch !== "k") showRested()
    if (state.focus === "reader" && state.doc) state.doc.passed = false
    // Ctrl+C ends the view wherever it is pressed; in the editor it is the editor's.
    if (is("ctrl+c") && state.edit?.ed.dirty && (state.help || state.list || !typesHere())) {
      state.help = false; state.list = undefined; prompt.on = ""
      leave(() => quit(130))
      return true
    }
    if (state.help) {
      const wheel = key.mouse?.action
      if (is("down") || ch === "j" || wheel === "scroll-down") state.helpTop++
      else if (is("up") || ch === "k" || wheel === "scroll-up") state.helpTop--
      else if (key.name === "mouse" && wheel !== "press") return false
      else { state.help = false; state.helpTop = 0 }
      return true
    }
    if (state.list) return listKey(state.list, key, ch)
    if (state.select) { // no other key: a c meant for the terminal would replace what was just selected and copied
      if (ch === "s" || ch === "q" || is("escape")) { selectMode(false); return true }
      return scrollKey(key, ch)
    }
    if (key.mouse) return mouse(key.mouse, frame)
    if (prompt.on) return promptKey(key, ch)
    if (is("ctrl+f") && !state.edit?.ed.asking) { openPrompt("page"); return true }
    if (is("ctrl+shift+f") && !state.edit?.ed.asking) { openPrompt("project"); return true }
    if (typesHere()) return editorKey(key, ch)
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
    if (following.next && ((is("enter") && !choosing()) || ch === "F")) { leave(() => openNext(true)); return true }
    if (ch === "F") { followKey(); return true }
    if (is("tab") || is("shift+tab") || ch === "w") { state.focus = state.focus === "tree" ? "reader" : "tree"; return true }
    if (ch === "?") { state.help = true; return true }
    if (ch === "q") { leave(() => quit(0)); return true }
    if (ch === "v") {
      // The new copy starts in another folder: name the root and the open file in full.
      const asConfig = FROM_CONFIG && (ROOTS.length > 1 || ROOTS[0] === CFG.roots[0])
      const args = [...(asConfig ? [] : [ROOTS[0]!]), ...(state.side === "recent" ? ["--recent"] : []), ...(following.on ? ["--follow"] : CFG.follow === true ? ["--no-follow"] : []), ...(state.doc ? ["--open", state.doc.path] : [])]
      leave(() => flash(moveSelf("files", args, () => quit(0))))
      return true
    }
    if (ch === "/") { state.focus = "tree"; state.typing = true; state.follow = true; return true }
    if (ch === "x") { if (state.filter) clearFilter(); else flash("no filter to clear"); return true }
    if (state.doc && isPicture(state.doc) && ((ch === " " && pause()) || (state.focus === "reader" && pictureKey(key, ch)))) return true
    if (is("escape")) {
      if (state.sel && state.body.rows) state.sel = state.drag = undefined
      else if (find.doc && !find.listed) endFind()
      else if (state.filter) clearFilter()
      else if (state.focus === "reader") state.focus = "tree"
      else if (state.side === "changed" || state.side === "results") showSide("tree")
      else return false
      return true
    }
    if (ch === "y") {
      if (state.doc) { copyText(state.doc.path, frame); flash("path copied") } else flash("no file is open")
      return true
    }
    if (ch === "s") { leave(() => selectMode(true)); return true }
    if (ch === "c") { copyFile(frame); return true }
    if (ch && "lhiCr".includes(ch) && state.doc && large(state.doc)) { flash(`over ${LARGE} MB a file is only shown raw`); return true }
    if (ch === "C") { listCode(frame); return true }
    if (ch === "l") { listLinks(); return true }
    if (ch === "h") { listHeadings(); return true }
    if (ch === "i") { listImages(); return true }
    if (find.doc && (ch === "n" || ch === "p" || ch === "N")) { stepFind(ch === "n" ? 1 : -1); return true }
    if (ch === "N") { flash("no search is on: ctrl+f starts one"); return true }
    if (ch === "]" || ch === "n") { leave(() => stepHeading(1)); return true }
    if (ch === "[" || ch === "p") { leave(() => stepHeading(-1)); return true }
    if (is("backspace") || ch === "b") { goBack(); return true }
    if (OWN.has(ch)) { runOwn(ch, OWN.get(ch)!); return true }
    if (ch === "a") { leave(() => selectAll(frame)); return true } // not one of FILES_KEYS: your own a comes first
    if (ch === "o") { void openOutside(); return true }
    if (ch === "O") { void copyUrl(frame); return true }
    if (ch === "e" && CFG_EDITOR) { editOutside(); return true }
    if (ch === "e" || ch === "E") { editHere(frame); return true }
    if (ch === "t") { showSide(state.side === "tree" ? "recent" : "tree"); state.focus = "tree"; return true }
    if (ch === "S") { openPrompt("project"); return true }
    if (ch === "R") { showResults(); return true }
    if (ch === "M") { showChanged(); return true }
    if (ch === "B") { nextBase(); return true }
    if (ch === "D") { leave(diffKey); return true }
    if (ch === "J" || is("shift+down")) { stepFile(1); return true }
    if (ch === "K" || is("shift+up")) { stepFile(-1); return true }
    if (ch && "-~.zZ".includes(ch)) { treeKey(ch); return true }
    if (ch === "`") { swapPlace(); return true }
    if (ch === "P") { listPlaces(); return true }
    if (ch === "r" && state.doc?.diff) { flash("this is the file's diff: D shows the file"); return true }
    if (ch === "r") {
      if (state.doc && state.doc.kind !== "text") leave(() => Object.assign(state.doc!, { raw: !state.doc!.raw, offset: 0, mark: -1, jump: -1 })); else flash(state.doc ? "this file has no rendered form" : "no file is open")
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
    return scrollKey(key, ch)
  },
})

let seconds = 0
setInterval(() => {
  if (state.select) return // anything drawn now would undo the selection in the terminal
  // A large file is laid out again as a whole, so a log that grows is looked at less often.
  if (state.doc && (!large(state.doc) || ++seconds % 5 === 0)) reload(state.doc)
  checkFacts()
  showNext()
  if (state.side === "recent" && state.tree.rows && Date.now() - newest.at >= RECENT_EVERY) readNewest()
  if (state.tree.rows && git.at && !git.why && Date.now() - git.at >= (state.side === "changed" ? LISTED_EVERY : CHANGES_EVERY)) void readChanges()
  for (const dir of listings.keys()) {
    list(dir)
    // A folder that went away is forgotten, unless it is one of the roots.
    if (listings.get(dir)!.at < 0 && !ROOTS.includes(dir)) listings.delete(dir)
  }
  if (state.flash && Date.now() > state.flashEnd) state.flash = ""
  app.redraw()
}, 1000)
