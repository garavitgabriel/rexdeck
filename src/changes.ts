// What changed in a project, from git: the changed files, one file's diff, and a word when to look again.
//
// It only ever reads. Git is asked not to take its optional locks: a `git status` that refreshed the index would set off
// the watcher that asked for it. The person's git config can't change an answer (the options that matter are always
// given), and no program named in a project's config is started to make a diff.
//
// Nothing here throws: a project git can't answer for in time gives `error`, a line for the person. Nothing makes the
// caller wait either, but for `watchChanges`, which asks git once where its folder is.
import { execFile, execFileSync } from "node:child_process"
import { lstatSync, statSync, watch, type FSWatcher } from "node:fs"
import { lstat, readdir, readFile } from "node:fs/promises"
import { dirname, join, relative, resolve } from "node:path"

export type State = "new" | "modified" | "deleted" | "renamed" | "conflict"
export type Change = {
  state: State
  /** Some of the change is in the index. */
  staged: boolean
  /** Lines, against the commit it is compared with. Not there for a binary file, or when they can't be known. */
  added?: number
  removed?: number
  /** Where a renamed file was. */
  from?: string
}
export type Changes = {
  git: true
  /** By whole path, for the whole project, also when `root` is a folder in it. A path under `root` starts the way
   *  `root` was written, so a view finds the paths it shows, also through a link. */
  files: Map<string, Change>
  /** How many changed files there are in `root` and in each folder under it, at any depth. */
  folders: Map<string, number>
  /** Only from `since` with a time: the project has more files than are looked at, and the deepest weren't. */
  truncated?: true
}
/** `error` is there when it is a git project, but git had no answer. */
export type NoChanges = { git: false; error?: string }

/** A changed part of a line, as offsets in its text. */
export type Span = { start: number; end: number }
export type DiffLine = {
  kind: "context" | "add" | "remove"
  /** Without its line end, so a line whose end alone changed is there twice with the same text. */
  text: string
  /** From 1. An added line has no old one, a removed line no new one. */
  oldLine?: number
  newLine?: number
  /** The words that changed, on a removed line and the added line that took its place. Not there when the two have too
   *  little in common: then the whole line changed. */
  spans?: Span[]
}
export type Hunk = { oldStart: number; newStart: number; lines: DiffLine[] }
/** No hunks: nothing changed in the text. `from` is where a renamed file was. */
export type FileDiff = { hunks: Hunk[]; added: number; removed: number; from?: string } | { binary: true } | { error: string }

const TIMEOUT = 10_000
const MAX_OUTPUT = 64 * 1024 * 1024
const MAX_FILE = 20 * 1024 * 1024 // a longer untracked file has no count
const MAX_READ = 100 * 1024 * 1024 // read for the counts of all untracked files together; a small file counts as a block
const BLOCK = 4096
const MAX_ENTRIES = 20_000 // looked at for their time, as in recent.ts
const MAX_LINE = 500 // characters; a longer line has no spans
const MAX_CELLS = 5_000_000 // compared for the spans of one diff, some 50 ms
const ALIKE = 0.3 // the share of two lines' text that must be the same for spans to say anything
const LOOK_EVERY = 3000
const SETTLE = 100
const AT_MOST = 1000

// ── git ──
/** Read for each call. A view started from a git hook or alias has the place of another project in these. */
function env(): NodeJS.ProcessEnv {
  const { GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, GIT_COMMON_DIR, GIT_OBJECT_DIRECTORY, GIT_NAMESPACE, GIT_PREFIX, GIT_DIFF_OPTS, ...rest } = process.env
  return { ...rest, LC_ALL: "C", GIT_OPTIONAL_LOCKS: "0", GIT_LITERAL_PATHSPECS: "1", GIT_TERMINAL_PROMPT: "0" }
}
/** `error` is "" when git only said no, with its exit code. */
type Ran = { ok: true; out: string } | { ok: false; error: string }
const git = (cwd: string, ...args: string[]) => new Promise<Ran>((done) => {
  const failed = (e: any, err = ""): Ran => ({
    ok: false,
    error: e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? "too much changed to show" : e.killed ? `git took longer than ${TIMEOUT / 1000} seconds`
      : typeof e.code === "number" ? err.trim().split("\n")[0]!.replace(/^(fatal|error): /, "") : `git didn't run (${e.code ?? e.message})`,
  })
  try {
    execFile("git", ["-c", "core.fsmonitor=false", ...args], { cwd, env: env(), encoding: "utf8", timeout: TIMEOUT, maxBuffer: MAX_OUTPUT }, (e: any, out, err) => {
      // With --no-index 1 says that there is a difference. What is on stderr then may be a warning.
      done(!e || (e.code === 1 && args.includes("--no-index") && (out || !err)) ? { ok: true, out } : failed(e, err))
    })
  } catch (e) { done(failed(e)) } // a NUL in a path
})
const DIFF = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-relative", "-M"]

type Place = { git: true; root: string; top: string; prefix: string; /** A path from git, as a whole path. */ pathOf(name: string): string }
async function placeOf(folder: string): Promise<Place | NoChanges> {
  const root = resolve(folder), ran = await git(root, "rev-parse", "--show-toplevel", "--show-prefix")
  if (!ran.ok) return !ran.error || /^not a git repository|ENOENT|ENOTDIR/.test(ran.error) ? { git: false } : { git: false, error: ran.error }
  const [top = "", prefix = ""] = ran.out.split("\n")
  const outer = `${root}/`.endsWith(`/${prefix}`) ? `${root}/`.slice(0, -prefix.length || undefined) : top
  return { git: true, root, top, prefix, pathOf: (name) => (name.startsWith(prefix) ? join(root, name.slice(prefix.length)) : join(outer, name)) }
}
/** What to compare with: the commit's id, or the empty tree for HEAD before the first commit. */
async function baseOf(cwd: string, ref: string): Promise<{ id: string } | { error: string }> {
  const ran: Ran = ref.startsWith("-") ? { ok: false, error: "" } : await git(cwd, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`)
  if (ran.ok) return { id: ran.out.trim() }
  if (ran.error || ref !== "HEAD") return { error: ran.error || `git doesn't know ${ref}` }
  const empty = await git(cwd, "hash-object", "-t", "tree", "/dev/null")
  return empty.ok ? { id: empty.out.trim() } : { error: empty.error }
}

type Raw = { code: string; from?: string; added?: number; removed?: number }
/** `git diff --raw --numstat -z`: first a record for each file, then its counts. A rename has the old name, then the new. */
function readRaw(out: string): Map<string, Raw> {
  const parts = out.split("\0"), files = new Map<string, Raw>()
  for (let i = 0; i < parts.length - 1;) {
    const head = parts[i++]!
    if (head.startsWith(":")) {
      const code = head[head.lastIndexOf(" ") + 1]!, from = code === "R" ? parts[i++]! : undefined
      files.set(parts[i++]!, from === undefined ? { code } : { code, from })
      continue
    }
    const [, added, removed, name] = /^(-|\d+)\t(-|\d+)\t([^]*)$/.exec(head) ?? []
    const file = files.get(name || (i++, parts[i++]!))
    if (file && added !== "-") { file.added = Number(added); file.removed = Number(removed) }
  }
  return files
}

// ── the changed files ──
/** The lines of a file as git counts them; undefined for a binary file, a folder, or a file that is too long. */
async function countLines(path: string, budget: { left: number }): Promise<number | undefined> {
  try {
    const s = await lstat(path)
    if (s.isSymbolicLink()) return 1 // to git its text is where it points
    if (!s.isFile() || s.size > MAX_FILE || (budget.left -= Math.max(s.size, BLOCK)) < 0) return undefined
    const bytes = await readFile(path)
    if (bytes.subarray(0, 8000).includes(0)) return undefined
    let n = 0
    for (let at = bytes.indexOf(10); at >= 0; at = bytes.indexOf(10, at + 1)) n++
    return n + (bytes.length && bytes.at(-1) !== 10 ? 1 : 0)
  } catch { return undefined }
}
async function countNew(files: Map<string, Change>, paths: string[]) {
  const budget = { left: MAX_READ }
  let next = 0
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (next < paths.length) {
      const path = paths[next++]!, added = await countLines(path, budget)
      if (added !== undefined) Object.assign(files.get(path)!, { added, removed: 0 })
    }
  }))
}

/** Files of the project last written after a time, by their name from its top. Left out are what the files view never
 *  shows (dotfiles, node_modules, the names in `ignore`) and other projects inside this one. Folders are read level by
 *  level, so at the limit it is the deepest that are left out. */
async function writtenAfter(top: string, after: number, ignore: string[]) {
  const skipped = new Set(["node_modules", ...ignore]), queue = [""], found: { name: string; born: boolean }[] = []
  let entries = 0
  for (let q = 0; q < queue.length; q++) {
    if (entries >= MAX_ENTRIES) return { found, truncated: true }
    const dir = queue[q]!, list = await readdir(join(top, dir), { withFileTypes: true }).catch(() => [])
    if (dir && list.some((e) => e.name === ".git")) continue
    entries += list.length
    const files: string[] = []
    for (const e of list) {
      if (e.name.startsWith(".") || skipped.has(e.name)) continue
      if (e.isDirectory()) queue.push(`${dir}${e.name}/`)
      else if (e.isFile()) files.push(dir + e.name)
    }
    for (let i = 0; i < files.length; i += 64) await Promise.all(files.slice(i, i + 64).map(async (name) => {
      const s = await lstat(join(top, name)).catch(() => undefined)
      if (s && s.mtimeMs > after) found.push({ name, born: s.birthtimeMs > after })
    }))
  }
  return { found, truncated: false }
}

async function read(folder: string, ref: string, after?: number, ignore: string[] = []): Promise<Changes | NoChanges> {
  const place = await placeOf(folder)
  if (!place.git) return place
  const { top, root, pathOf } = place, base = await baseOf(top, ref)
  if ("error" in base) return { git: false, error: base.error }
  const [status, diff, written] = await Promise.all([
    git(top, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"),
    git(top, ...DIFF, "--raw", "--numstat", "-z", base.id),
    after === undefined ? undefined : writtenAfter(top, after, ignore),
  ])
  if (!status.ok) return { git: false, error: status.error }
  if (!diff.ok) return { git: false, error: diff.error }

  // Two letters for each file: what is in the index against HEAD, and what is on disk against the index.
  const letters = new Map<string, string>(), untracked: string[] = []
  for (const s of status.out.split("\0")) if (s) { if (s.startsWith("??")) untracked.push(s.slice(3)); else letters.set(s.slice(3), s.slice(0, 2)) }
  const conflict = (xy: string) => xy.includes("U") || xy === "AA" || xy === "DD"
  const staged = (name: string) => { const xy = letters.get(name) ?? "  "; return xy[0] !== " " && !conflict(xy) }

  const files = new Map<string, Change>(), moved = new Set<string>(), raw = readRaw(diff.out)
  for (const [name, { code, from, added, removed }] of raw) {
    if (from !== undefined) moved.add(from)
    files.set(pathOf(name), {
      state: conflict(letters.get(name) ?? "") || code === "U" ? "conflict" : code === "A" ? "new" : code === "D" ? "deleted" : from !== undefined ? "renamed" : "modified",
      staged: staged(name) || (from !== undefined && staged(from)),
      ...(added === undefined ? {} : { added, removed }),
      ...(from === undefined ? {} : { from: pathOf(from) }),
    })
  }
  // What only `status` tells: a conflict; and against HEAD, a file whose change is in the index but not on disk any more.
  for (const [name, xy] of letters) {
    if (raw.has(name) || moved.has(name)) continue
    if (conflict(xy)) files.set(pathOf(name), { state: "conflict", staged: false })
    else if (ref === "HEAD") files.set(pathOf(name), { state: xy[1] === "D" ? "deleted" : "modified", staged: staged(name), added: 0, removed: 0 })
  }
  const fresh: string[] = []
  for (const name of untracked) {
    const path = pathOf(name.replace(/\/$/, "")) // another project inside this one is a folder: it is one entry
    // Taken out of the index and still on disk: git calls it deleted and untracked, but for a reader it is there.
    if (raw.get(name)?.code === "D" || moved.has(name)) files.set(path, { state: "modified", staged: staged(name) })
    else { files.set(path, { state: "new", staged: false }); fresh.push(path) }
  }
  for (const { name, born } of written?.found ?? []) {
    const path = pathOf(name)
    if (files.has(path)) continue
    files.set(path, { state: born ? "new" : "modified", staged: false })
    if (born) fresh.push(path)
  }
  await countNew(files, fresh)

  const folders = new Map<string, number>(), under = root.endsWith("/") ? root : `${root}/`
  for (const path of files.keys()) {
    if (path.startsWith(under)) for (let d = dirname(path); ; d = dirname(d)) { folders.set(d, (folders.get(d) ?? 0) + 1); if (d === root) break }
  }
  return { git: true, files, folders, ...(written?.truncated ? { truncated: true as const } : {}) }
}

/** The files of the git project around `root` that aren't as in its last commit: staged, not staged and untracked. */
export const changedFiles = (root: string): Promise<Changes | NoChanges> => read(root, "HEAD")

/** The same between a commit or branch and the files on disk. With `after` (ms, as in Date.now()) also the files last
 *  written after it that git has nothing to say of: ignored ones, and those committed since. Such a file is "new" when it
 *  was made after that time, which is also so for one that a program replaced whole, and has no counts when "modified".
 *  The ref "session" is for when there is only a time: what isn't committed, and what was written after it. (A branch
 *  of that name is "refs/heads/session".) `ignore`: names of files and folders not to look in for the time. */
export const since = (root: string, ref: string, opts: { after?: number; ignore?: string[] } = {}): Promise<Changes | NoChanges> =>
  read(root, ref === "session" ? "HEAD" : ref, opts.after, opts.ignore)

// ── one file's diff ──
/** Undefined when it isn't there, also when a file is now where its folder was, for which throwIfNoEntry still throws. */
const onDisk = (path: string, look: typeof lstatSync | typeof statSync = lstatSync) => { try { return look(path) } catch { return undefined } }
/** A file on disk against HEAD, or `ref`. `context` is how many lines are kept around a change (3). A renamed file is
 *  compared with what it was; a file git doesn't have, ignored or not, is all additions. */
export async function fileDiff(path: string, opts: { ref?: string; context?: number } = {}): Promise<FileDiff> {
  const file = resolve(path), here = onDisk(file)
  if (here?.isDirectory()) return { error: "a folder has no diff" }
  let dir = dirname(file) // a deleted file's folder may be gone too
  while (dir !== dirname(dir) && !onDisk(dir, statSync)?.isDirectory()) dir = dirname(dir)
  const place = await placeOf(dir)
  if (!place.git) return { error: place.error ?? "not in a git project" }
  const { top, prefix } = place, name = prefix + relative(dir, file), base = await baseOf(top, opts.ref ?? "HEAD")
  if ("error" in base) return base
  const [index, before] = await Promise.all([git(top, "ls-files", "-z", "--", name), git(top, "cat-file", "-e", `${base.id}:${name}`)])
  if (!index.ok) return { error: index.error }
  const tracked = index.out !== ""
  if (!here && !tracked && !before.ok) return { error: "no such file" }

  const diff = [...DIFF, `-U${Math.min(Math.max(0, Math.floor(opts.context ?? 3)), 1_000_000)}`, "--inter-hunk-context=0"]
  let from: string | undefined, what = [base.id, "--", name]
  if (here && !tracked) what = before.ok ? [`${base.id}:${name}`, "--", name] : ["--no-index", "--", "/dev/null", name]
  else if (here && !before.ok) {
    const all = await git(top, ...DIFF, "--raw", "-z", "--diff-filter=R", base.id)
    from = all.ok ? readRaw(all.out).get(name)?.from : undefined
    if (from !== undefined) what = [base.id, "--", from, name]
  }
  const ran = await git(top, ...diff, ...what)
  if (!ran.ok) return { error: ran.error }
  const hunks = readHunks(ran.out)
  if (!hunks) return { binary: true }
  markWords(hunks)
  const count = (kind: DiffLine["kind"]) => hunks.reduce((n, h) => n + h.lines.filter((l) => l.kind === kind).length, 0)
  return { hunks, added: count("add"), removed: count("remove"), ...(from === undefined ? {} : { from: place.pathOf(from) }) }
}

/** The hunks of one file's diff; undefined when git says it is binary. A hunk's header says how many lines it has, so a
 *  line of the file that looks like a header is never taken for one. */
function readHunks(out: string): Hunk[] | undefined {
  const rows = out.split("\n"), hunks: Hunk[] = []
  for (let i = 0; i < rows.length;) {
    const row = rows[i++]!, m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(row)
    if (!m) { if (/^Binary files .* differ$/.test(row)) return undefined; continue }
    let oldLine = Number(m[1]), newLine = Number(m[3])
    const oldEnd = oldLine + Number(m[2] ?? 1), newEnd = newLine + Number(m[4] ?? 1), lines: DiffLine[] = []
    hunks.push({ oldStart: oldLine, newStart: newLine, lines })
    while ((oldLine < oldEnd || newLine < newEnd) && i < rows.length) {
      const line = rows[i++]!, text = line.slice(1).replace(/\r$/, "")
      if (line[0] === "\\") continue // "\ No newline at end of file"
      if (line[0] === "+") lines.push({ kind: "add", text, newLine: newLine++ })
      else if (line[0] === "-") lines.push({ kind: "remove", text, oldLine: oldLine++ })
      else lines.push({ kind: "context", text, oldLine: oldLine++, newLine: newLine++ })
    }
  }
  return hunks
}

// ── the words that changed in a line ──
/** Marks the words in lines that were changed, not only added or removed: a run of removed lines with a run of added
 *  ones right after it. As many of both are taken in order; else each removed line looks for one like it a little on. */
function markWords(hunks: Hunk[]) {
  const budget = { left: MAX_CELLS }
  for (const { lines } of hunks) {
    for (let i = 0; i < lines.length;) {
      const removed: DiffLine[] = [], added: DiffLine[] = []
      while (lines[i]?.kind === "remove") removed.push(lines[i++]!)
      while (lines[i]?.kind === "add") added.push(lines[i++]!)
      if (!removed.length && !added.length) i++
      const reach = removed.length === added.length ? 1 : 5
      for (let r = 0, a = 0; r < removed.length && a < added.length; r++) {
        for (let k = a; k < Math.min(a + reach, added.length); k++) {
          const spans = wordSpans(removed[r]!.text, added[k]!.text, budget)
          if (!spans) continue
          if (spans[0].length) removed[r]!.spans = spans[0]
          if (spans[1].length) added[k]!.spans = spans[1]
          a = k + (reach === 1 ? 0 : 1)
          break
        }
        if (reach === 1) a++
      }
    }
  }
}
const WORDS = /[\p{L}\p{N}\p{M}_]+|\s+|\p{RGI_Emoji}|./gv
/** What changed between two lines, in each of them; undefined when they have too little in common, or are too long. */
function wordSpans(before: string, after: string, budget: { left: number }): [Span[], Span[]] | undefined {
  if (before.length >= MAX_LINE || after.length >= MAX_LINE) return undefined
  const a = before.match(WORDS) ?? [], b = after.match(WORDS) ?? []
  let head = 0, tail = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  // The longest run of words that both have, for what is between the parts that are the same.
  const n = a.length - head - tail, m = b.length - head - tail, w = m + 1
  if ((budget.left -= n * m) < 0) return undefined
  const best = new Uint16Array((n + 1) * w)
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    best[i * w + j] = a[head + i] === b[head + j] ? best[(i + 1) * w + j + 1]! + 1 : Math.max(best[(i + 1) * w + j]!, best[i * w + j + 1]!)
  }
  const sameA = a.map((_, i) => i < head || i >= a.length - tail), sameB = b.map((_, j) => j < head || j >= b.length - tail)
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[head + i] === b[head + j]) { sameA[head + i++] = true; sameB[head + j++] = true }
    else if (best[(i + 1) * w + j]! >= best[i * w + j + 1]!) i++
    else j++
  }
  const size = (words: string[], keep: (i: number) => boolean) => words.reduce((sum, t, i) => sum + (keep(i) ? t.trim().length : 0), 0)
  if (2 * size(a, (i) => sameA[i]!) < ALIKE * (size(a, () => true) + size(b, () => true))) return undefined
  return [spansOf(a, sameA), spansOf(b, sameB)]
}
/** Where the words are that aren't the same. Two with only a space between them are one span. */
function spansOf(words: string[], same: boolean[]): Span[] {
  const spans: Span[] = []
  let at = 0, gap = false // what is between the last span and here is only space
  words.forEach((t, i) => {
    if (same[i]) gap &&= !t.trim()
    else { if (gap) spans.at(-1)!.end = at + t.length; else spans.push({ start: at, end: at + t.length }); gap = true }
    at += t.length
  })
  return spans
}

// ── when to look again ──
/** Call it to stop. `changed` is for the caller to say that a file it shows was written: git's own files don't tell. */
export type Watch = { (): void; changed(): void }

/** Calls back when what `changedFiles` says may be different, a moment after it happened and at most once a second. It
 *  sees what git does (add, commit, checkout), also in a linked worktree; of the files themselves it only knows what
 *  `changed` tells it. It doesn't keep the program running. */
export function watchChanges(root: string, onChange: () => void): Watch {
  let dir = ""
  try { dir = execFileSync("git", ["rev-parse", "--absolute-git-dir"], { cwd: root, env: env(), encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] }).replace(/\n$/, "") } catch {}
  let timer: NodeJS.Timeout | undefined, last = -Infinity, stopped = false, watcher: FSWatcher | undefined
  const changed = () => {
    if (stopped || timer) return
    timer = setTimeout(() => { timer = undefined; last = performance.now(); onChange() }, Math.max(SETTLE, last + AT_MOST - performance.now())).unref()
  }
  // Git writes a new index and puts it in the place of the old one, so it is the folder that is watched. Most of what
  // happens there is lock files; logs/HEAD is for a commit that leaves the index as it is.
  const now = () => ["index", "HEAD", "logs/HEAD"].map((f) => { try { const s = statSync(join(dir, f)); return `${s.ino} ${s.size} ${s.mtimeMs}` } catch { return "" } }).join()
  let seen = dir && now()
  const look = () => { const to = now(); if (to !== seen) { seen = to; changed() } }
  if (dir) try { watcher = watch(dir, { persistent: false }, look).on("error", () => watcher?.close()) } catch {}
  const poll = dir ? setInterval(look, LOOK_EVERY).unref() : undefined // for a disk that doesn't tell
  return Object.assign(() => { stopped = true; clearTimeout(timer); clearInterval(poll); watcher?.close() }, { changed })
}
