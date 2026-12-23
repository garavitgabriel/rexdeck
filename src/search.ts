// Search: a word or a pattern in one text (findInText), and in the files under some folders (searchFiles).
//
// Offsets are JavaScript string indexes into a line, as in src/selection.ts, so line.slice(start, end) is the match also
// after an emoji or a wide character. A line ends at \n, \r\n or a single \r, as in the reader. A match is always inside one line.
//
// A pattern is run by JavaScript's own engine. One that backtracks without end, like (a+)+$, can't be stopped from here.

import { execFile } from "node:child_process"
import { constants } from "node:fs"
import { open, readdir, realpath, type FileHandle } from "node:fs/promises"
import { extname, join, resolve } from "node:path"
import { promisify } from "node:util"
import { leavesOut } from "./recent.ts"

/** `line` counts from 0. `start` and `end` are offsets in that line. */
export type Match = { line: number; start: number; end: number }
/** `word`: only whole words. `regex`: the query is a regular expression, not text. */
export type QueryOptions = { word?: boolean; regex?: boolean }
/** Why a query can't be searched for: a pattern that isn't a regular expression, or that needs too much memory on a line of many MB. */
export type BadQuery = { error: string }

/** `line` and `column` count from 0. `text` is the line, or about 200 characters of it round the match with … where it was cut,
 *  as it is in the file: control characters too. `start` and `end` are where the match is in `text`. */
export type FileMatch = { path: string; line: number; column: number; text: string; start: number; end: number }
/** `truncated` comes last, when there are matches that were left out: over `limit` in all or over `perFile` in a file.
 *  `error` is the only item of a search for a bad pattern. */
export type SearchItem = FileMatch | { truncated: true } | BadQuery
export type SearchOptions = QueryOptions & {
  /** Only files with these extensions, with or without the dot. Every text file without it. */
  extensions?: string[]
  /** Names of files and folders to leave out, as files.ignore in the config. */
  ignore?: string[]
  /** Files over this many MB are left out, as files.maxSize in the config: 20 without it. */
  maxSize?: number
  /** Matches in all (2,000), and in one file (50). */
  limit?: number
  perFile?: number
  /** Aborting it ends the search, without an error and without a last item. */
  signal?: AbortSignal
}

const WIDTH = 200, BEFORE = 60 // characters of a line that are kept round a match, and how many of them come before it
const CHUNK = 32 * 1024 // bytes read at a time; also how long a line may get before it is searched in pieces
const OVERLAP = 2048 // characters of a piece that are searched again with the next one, for a match over the cut
const HEAD = 8192 // bytes in which a NUL means that a file is binary

// ── the query ────────────────────────────────────────────────────────────────────────────
const WORD = String.raw`\p{L}\p{M}\p{N}_`

/** The query as a regular expression for one line. It ignores case unless the query has an upper-case letter; in a pattern
 *  the letter of an escape like \S doesn't count. */
function patternOf(query: string, { word = false, regex = false }: QueryOptions): RegExp | BadQuery {
  const exact = /\p{Lu}/u.test(regex ? query.replace(/\\[^pP]/g, "") : query)
  const source = regex ? query : query.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")
  // Text that starts or ends with a sign, like "total(", has no word to be whole on that side.
  const left = word && (regex || new RegExp(`^[${WORD}]`, "u").test(query)), right = word && (regex || new RegExp(`[${WORD}]$`, "u").test(query))
  const make = (chars: string, flags: string) =>
    new RegExp(left || right ? `${left ? `(?<![${chars}])` : ""}(?:${source})${right ? `(?![${chars}])` : ""}` : source, flags + (exact ? "" : "i"))
  try {
    new RegExp(source, "u") // by itself: what goes round it must not make a bad pattern good, or be in the message
    return make(WORD, "gsu")
  } catch (e) {
    // The strict syntax refuses what people do write in patterns: "{" as it is, "\-". The loose one has no \p{…}.
    if (!/\\[pP]\{/.test(source)) try { new RegExp(source); return make(String.raw`\w\u00c0-\u1fff`, "gs") } catch {}
    return { error: (e as Error).message.replace(/^Invalid regular expression: .*: /s, "") }
  }
}

// ── one text ─────────────────────────────────────────────────────────────────────────────
type Lines = { n: number; from: number; to: number; next(): boolean }

/** Goes through a text line by line: line `n` is from `from` up to `to`. next() is false when there is no other. */
function linesOf(text: string): Lines {
  const find = (c: string, at: number) => { const i = text.indexOf(c, at); return i < 0 ? text.length : i }
  let lf = find("\n", 0), cr = find("\r", 0)
  const at: Lines = {
    n: 0, from: 0, to: Math.min(lf, cr),
    next() {
      if (at.to === text.length) return false
      at.from = at.to + (at.to === cr && lf === cr + 1 && lf < text.length ? 2 : 1)
      if (lf < at.from) lf = find("\n", at.from)
      if (cr < at.from) cr = find("\r", at.from)
      at.to = Math.min(lf, cr)
      at.n++
      return true
    },
  }
  return at
}

/** The matches in the lines of `text` from where `lines` is, that start at `from` or later and before `stop`. Empty ones are left out. */
function* matchesIn(text: string, lines: Lines, pattern: RegExp, from = 0, stop = Infinity): Generator<Match> {
  do {
    if (lines.from >= stop) return
    const line = text.slice(lines.from, lines.to)
    pattern.lastIndex = Math.max(0, from - lines.from)
    for (let m = pattern.exec(line); m; m = pattern.exec(line)) {
      const start = m.index, end = start + m[0].length
      if (lines.from + start >= stop) return
      if (end > start) yield { line: lines.n, start, end }
      else pattern.lastIndex = start + (line.codePointAt(start)! > 0xffff ? 2 : 1)
    }
  } while (lines.to < stop && lines.next())
}

/** Every match in a text, from the top; at most `limit` of them. A bad pattern gives `{ error }`. */
export function findInText(text: string, query: string, opts: QueryOptions & { limit?: number } = {}): Match[] | BadQuery {
  const pattern = patternOf(query, opts), { limit = Infinity } = opts, found: Match[] = []
  if ("error" in pattern) return pattern
  if (!query || limit <= 0) return found
  try {
    for (const m of matchesIn(text, linesOf(text), pattern)) if (found.push(m) >= limit) break
  } catch { return { error: "This pattern needs too much memory on a line this long" } } // the engine's own stack is full
  return found
}

// ── the files under some folders ─────────────────────────────────────────────────────────
/** The matches in every file under `roots`, folder by folder in the order of the files view's tree: in a folder, its folders
 *  first. What the view doesn't show is left out (dotfiles, node_modules, `ignore`), and so is what git ignores when the root is in a
 *  git project, linked folders, binary files and files over `maxSize`. What can't be read is skipped.
 *
 *  Matches come one by one, as they are found. Files are read without blocking and large ones in parts, so timers and drawing
 *  get their turn between any two files, and between the parts. */
export async function* searchFiles(roots: string[], query: string, opts: SearchOptions = {}): AsyncGenerator<SearchItem, void, undefined> {
  const { limit = 2000, perFile = 50, maxSize = 20, signal } = opts
  const pattern = patternOf(query, opts)
  if ("error" in pattern) { yield pattern; return }
  if (!query) return
  const entries = lister(opts), seen = new Set<string>()
  let total = 0, cut = false
  for (const r of roots) {
    const root = resolve(r)
    let real: string
    try { real = await realpath(root) } catch { continue }
    const ignored = await gitIgnored(root, signal)
    const todo = [{ path: root, dir: true }] // the next one is the last
    for (let at = todo.pop(); at; at = todo.pop()) {
      if (signal?.aborted) return
      if (at.dir) {
        const id = real + at.path.slice(root.length) // one folder under two roots is searched once
        if (seen.has(id)) continue
        seen.add(id)
        const found = await entries(at.path, (path) => ignored.has(nfc(path.slice(root.length).replace(/^\//, ""))))
        for (let i = found.length - 1; i >= 0; i--) todo.push(found[i]!)
        continue
      }
      let n = 0
      for await (const m of matchesInFile(at.path, pattern, maxSize * 1024 * 1024, signal)) {
        if (total >= limit) { yield { truncated: true }; return }
        if (n >= perFile) { cut = true; break }
        n++; total++
        yield m
        if (signal?.aborted) return
      }
    }
  }
  if (cut && !signal?.aborted) yield { truncated: true }
}

type Entry = { path: string; dir: boolean }
/** The tree's order of names: byName in src/apps/files.ts. */
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })
/** git writes names composed, a disk may hold them decomposed. */
const nfc = (s: string) => s.normalize("NFC")

/** Reads a folder: the entries to search, in the order of the tree. */
function lister({ extensions, ignore }: SearchOptions) {
  const out = leavesOut(ignore), wanted = extensions && new Set(extensions.map((e) => (e.startsWith(".") ? e : "." + e).toLowerCase()))
  return async (dir: string, ignored: (path: string) => boolean): Promise<Entry[]> => {
    const found = await readdir(dir, { withFileTypes: true }).catch(() => [])
    return found
      .filter((e) => !out(e.name) && (e.isDirectory() || ((e.isFile() || e.isSymbolicLink()) && (!wanted || wanted.has(extname(e.name).toLowerCase())))))
      .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || byName.compare(a.name, b.name))
      .map((e) => ({ path: join(dir, e.name), dir: e.isDirectory() }))
      .filter((e) => !ignored(e.path))
  }
}

const run = promisify(execFile)
/** What git ignores under `dir`: paths from there, a folder that is ignored as a whole by its own path only. A file that is
 *  tracked isn't ignored. Nothing without git, outside a project, and in a folder that is itself ignored: that one was asked for. */
async function gitIgnored(dir: string, signal?: AbortSignal): Promise<Set<string>> {
  try {
    const { stdout } = await run("git", ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"], { cwd: dir, signal, maxBuffer: 256 * 1024 * 1024 })
    return new Set(stdout.split("\0").map((p) => nfc(p.replace(/\/$/, ""))))
  } catch { return new Set() }
}

/** The matches in one file; none when it is binary, over `max` bytes, not a regular file or can't be read. */
async function* matchesInFile(path: string, pattern: RegExp, max: number, signal?: AbortSignal): AsyncGenerator<FileMatch> {
  let file: FileHandle
  // Without O_NONBLOCK, opening a link to a named pipe waits until something writes to it.
  try { file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK) } catch { return }
  try {
    const st = await file.stat()
    if (!st.isFile() || st.size > max) return
    const bytes = Buffer.allocUnsafe(CHUNK), utf8 = new TextDecoder() // it leaves out a byte order mark, as the reader does
    // `text` is what is still to be searched: from `from`, on line `line`, in which it starts at `column`.
    let text = "", from = 0, line = 0, column = 0
    for (let first = true, last = false; !last; first = false) {
      const { bytesRead } = await file.read(bytes, 0, CHUNK, null)
      if (signal?.aborted) return
      const part = bytes.subarray(0, bytesRead)
      if (first && part.subarray(0, HEAD).includes(0)) return
      last = bytesRead === 0
      text += utf8.decode(part, { stream: !last })
      // Up to where it can be searched now: the end of the last whole line (a \r at the very end may be half of \r\n), or
      // into the line after it, when that one is long.
      const whole = last ? text.length : Math.max(text.lastIndexOf("\n"), text.slice(0, -1).lastIndexOf("\r")) + 1
      const stop = last ? Infinity : text.length - whole > CHUNK ? text.length - OVERLAP : whole
      const lines = linesOf(text)
      for (const m of matchesIn(text, lines, pattern, from, stop)) {
        const inLine = m.line === 0 ? column : 0
        yield { path, line: line + m.line, column: inLine + m.start, ...around(text, lines, m, inLine > 0, !last && lines.to === text.length) }
        from = lines.from + m.end
      }
      if (last) return
      while (lines.from < whole && lines.next());
      // Keep what is left, with some of what came before it when that is the same line: for `text`, and for what looks back.
      from = Math.max(from, stop)
      const keep = Math.max(whole, from - WIDTH)
      line += lines.n
      column = (whole ? 0 : column) + keep - whole
      text = text.slice(keep)
      from -= keep
    }
  } catch {} finally { await file.close() }
}

/** The line of a match, cut to WIDTH characters round it. `before` and `after`: the line goes on outside `text`. */
function around(text: string, { from, to }: Lines, { start, end }: Match, before: boolean, after: boolean): Pick<FileMatch, "text" | "start" | "end"> {
  const at = from + start
  let a = from, b = to
  if (to - from > WIDTH) {
    a = Math.max(from, Math.min(at - BEFORE, to - WIDTH))
    b = Math.min(to, a + WIDTH)
    // Not in the middle of a character that takes two.
    if (a > from && low(text, a)) a++
    if (b < to && low(text, b)) b--
  }
  const lead = before || a > from ? "…" : ""
  return { text: lead + text.slice(a, b) + (after || b < to ? "…" : ""), start: at - a + lead.length, end: Math.min(from + end, b) - a + lead.length }
}
const low = (text: string, at: number) => { const c = text.charCodeAt(at); return c >= 0xdc00 && c < 0xe000 }

// ── for drawing ──────────────────────────────────────────────────────────────────────────
export type FileGroup = { path: string; matches: FileMatch[]; count: number }

/** The matches of a search by file, in the order the files came in. An item that isn't a match is passed over. */
export function groupByFile(items: Iterable<SearchItem>): FileGroup[] {
  const groups = new Map<string, FileGroup>()
  for (const m of items) {
    if (!("path" in m)) continue
    const g = groups.get(m.path) ?? { path: m.path, matches: [], count: 0 }
    groups.set(m.path, g)
    g.count = g.matches.push(m)
  }
  return [...groups.values()]
}
