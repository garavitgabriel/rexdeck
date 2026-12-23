// The newest files under some folders: what agents wrote most recently, for the files view. And word of each file that is
// written there while the view is open.
import { execFile } from "node:child_process"
import { existsSync, lstatSync, opendirSync, realpathSync, statSync, watch, type FSWatcher } from "node:fs"
import { dirname, extname, join, relative, resolve, sep } from "node:path"

export type RecentFile = { path: string; mtimeMs: number; size: number }

/** The files that are pictures, by their extension. */
export const IMAGES = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp", ".avif", ".heic", ".tif", ".tiff", ".ico"]

/** Directory entries read in one call, over all roots, so a huge folder can't hang the view. */
const MAX_ENTRIES = 20_000

/** The names that are left out of a folder: dotfiles and dot folders (.git is one), node_modules, and those in `ignore`. */
export function leavesOut(ignore: string[] = []): (name: string) => boolean {
  const names = new Set(["node_modules", ...ignore])
  return (name) => name.startsWith(".") || names.has(name)
}

/** Files under `roots`, newest first. Dotfiles, node_modules and the names in `ignore` are skipped, and linked
 *  folders are not followed. `maxDepth` is how many folders below a root are entered (0: only the root's own
 *  files). Folders are read level by level, so when the entry limit is reached it is the deepest that are left out.
 *  A root or folder that can't be read is skipped. `also` names folders that are entered although they would be skipped,
 *  and `wants` picks the files by their path, in place of `extensions`. */
export function recentFiles(roots: string[], opts: { limit?: number; extensions?: string[]; ignore?: string[]; maxDepth?: number; also?: string[]; wants?: (path: string) => boolean } = {}): RecentFile[] {
  const { limit = 50, extensions = [".md", ".markdown", ".html", ...IMAGES], ignore = [], maxDepth = 6, also = [], wants } = opts
  const wanted = new Set(extensions.map((e) => (e.startsWith(".") ? e : "." + e).toLowerCase()))
  const skipped = leavesOut(ignore)
  // `real` tells one folder reached from two roots (one inside the other, or a link) apart from two folders.
  const queue: { dir: string; real: string; depth: number }[] = []
  for (const r of roots) {
    const dir = resolve(r)
    try { queue.push({ dir, real: realpathSync(dir), depth: 0 }) } catch {}
  }
  const seen = new Set<string>()
  const files: RecentFile[] = []
  let entries = 0
  for (let q = 0; q < queue.length && entries < MAX_ENTRIES; q++) {
    const { dir, real, depth } = queue[q]!
    if (seen.has(real)) continue
    seen.add(real)
    let d
    try { d = opendirSync(dir) } catch { continue }
    try {
      for (let e = d.readSync(); e; e = d.readSync()) {
        if (++entries > MAX_ENTRIES) break
        if (skipped(e.name) && !also.includes(e.name)) continue
        const path = join(dir, e.name)
        if (e.isDirectory()) { if (depth < maxDepth) queue.push({ dir: path, real: join(real, e.name), depth: depth + 1 }); continue }
        if (!(wants ? wants(path) : wanted.has(extname(e.name).toLowerCase()))) continue
        try { const s = statSync(path); if (s.isFile()) files.push({ path, mtimeMs: s.mtimeMs, size: s.size }) } catch {}
      }
    } catch {} finally { d.closeSync() }
  }
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.path < b.path ? -1 : 1)).slice(0, Math.max(0, limit))
}

// ── files as they are written ────────────────────────────────────────────────────────────
/** `time` is when it was last changed or, for a file that was moved here, when it came. */
export type Written = RecentFile & { time: number }
/** How long a file must stay the same before it counts as written, how often that is looked at, how long a written one waits
 *  for others that are still being written, so that only the newest is told of, and how far apart scans are. */
const SETTLED = 300, LOOK = 100, TOGETHER = 400, SCAN_GAP = 2000
/** Files waited for at once. What writes more than this isn't writing something to read. */
const MOST = 500

/** Tells of the files written under `roots` from now on, each once it has stopped changing; of several at a time, the newest.
 *  Dotfiles, node_modules, the names in `ignore`, links and what git ignores are left out, except in a folder named in
 *  `also`. `wants` picks files by their path, `fits` by what they are once written. Where the system can't watch folders, they
 *  are read again every `every` ms. */
export function watchFiles(roots: string[], opts: { wants: (path: string) => boolean; fits?: (file: RecentFile) => boolean; ignore?: string[]; also?: string[]; every?: number }, found: (file: Written) => void): { close(): void } {
  const { wants, fits = () => true, ignore = [], also = [], every = 10_000 } = opts, skipped = new Set(["node_modules", ...ignore]), named = new Set(also)
  const from = Date.now(), watchers: FSWatcher[] = [], waiting = new Map<string, { sig: string; since: number; file: Written }>(), told = new Map<string, string>()
  /** Folders to look through with the next scan: new ones, whose files may have come with them. */
  const folders = new Set<string>()
  let closed = false, latest = 0, all = false, scanned = 0, held = 0
  const ready: Written[] = []
  let looking: NodeJS.Timeout | undefined, scanning: NodeJS.Timeout | undefined, repeating: NodeJS.Timeout | undefined
  const stat = (path: string) => { try { return lstatSync(path) } catch { return undefined } }
  const inside = (path: string, dir: string) => path.startsWith(dir.endsWith(sep) ? dir : dir + sep)
  const parts = (path: string) => relative(roots.find((r) => inside(path, r)) ?? dirname(path), path).split(sep)

  /** A file may have been written: wait until it stays as it is. One that is older than this watch is news only if it was moved. */
  const note = (path: string, moved: boolean) => {
    const st = stat(path)
    if (!st?.isFile() || !st.size) { waiting.delete(path); return } // an empty one is about to be written
    const time = st.mtimeMs >= from ? st.mtimeMs : moved && st.ctimeMs >= from ? st.ctimeMs : 0, sig = `${st.mtimeMs}:${st.size}`
    if (!time || told.get(path) === sig || waiting.get(path)?.sig === sig) return
    if (waiting.size >= MOST) waiting.delete(waiting.keys().next().value!)
    waiting.set(path, { sig, since: Date.now(), file: { path, mtimeMs: st.mtimeMs, size: st.size, time } })
    looking ??= setInterval(look, LOOK)
  }
  const look = () => {
    for (const [path, w] of [...waiting]) {
      note(path, w.file.time !== w.file.mtimeMs)
      if (waiting.get(path) !== w || Date.now() - w.since < SETTLED) continue
      waiting.delete(path)
      told.set(path, w.sig)
      if (!ready.length) held = Date.now()
      if (fits(w.file)) ready.push(w.file)
    }
    if (!waiting.size) { clearInterval(looking); looking = undefined }
    if (ready.length && (!waiting.size || Date.now() - held >= TOGETHER)) void tell(ready.splice(0))
  }
  const tell = async (files: Written[]) => {
    const asked = files.filter((f) => !parts(f.path).some((p) => named.has(p))).map((f) => f.path)
    // A root that is itself ignored was asked for: what is in it counts. One with a repo of its own has its own rules.
    const ignored = asked.length ? await gitIgnored([...asked, ...roots.filter((r) => !existsSync(join(r, ".git")))]) : new Set<string>()
    const left = files.filter((f) => !ignored.has(f.path) || roots.some((r) => ignored.has(r) && inside(f.path, r))).sort((a, b) => b.time - a.time)
    if (closed || !left[0] || left[0].time < latest) return
    latest = left[0].time
    found(left[0])
  }

  const scan = () => {
    scanning = undefined
    scanned = Date.now()
    const dirs = all ? roots : [...folders].filter((f) => stat(f)?.isDirectory())
    all = false
    folders.clear()
    if (dirs.length) for (const f of recentFiles(dirs, { wants, ignore, also })) note(f.path, false)
  }
  const scanSoon = () => { scanning ??= setTimeout(scan, Math.max(LOOK, scanned + SCAN_GAP - Date.now())) }
  const scanAlways = () => {
    if (closed || repeating) return
    for (const w of watchers.splice(0)) w.close()
    repeating = setInterval(() => { all = true; scanSoon() }, every)
  }
  try {
    for (const root of roots) {
      const w = watch(root, { recursive: true, persistent: false }, (event, name) => {
        if (closed) return
        if (!name) { all = true; return scanSoon() }
        if (name.split(sep).some((p) => (p.startsWith(".") || skipped.has(p)) && !named.has(p))) return
        const path = join(root, name)
        if (wants(path)) note(path, event === "rename")
        if (event === "rename" && folders.size < MOST && stat(path)?.isDirectory()) { folders.add(path); scanSoon() }
      })
      w.on("error", scanAlways)
      watchers.push(w)
    }
  } catch { scanAlways() } // not on this system, or not this folder
  return { close() { closed = true; for (const w of watchers) w.close(); clearInterval(looking); clearTimeout(scanning); clearInterval(repeating) } }
}

/** Which of these paths git ignores, by the rules of the repo each is in. None where there is no repo, or no git. */
export async function gitIgnored(paths: string[]): Promise<Set<string>> {
  const repos = new Map<string, Set<string>>(), out = new Set<string>(), env = { ...process.env, GIT_OPTIONAL_LOCKS: "0" } as NodeJS.ProcessEnv
  delete env.GIT_DIR; delete env.GIT_WORK_TREE; delete env.GIT_INDEX_FILE // another repo's
  for (const path of paths) {
    let repo = dirname(path)
    while (!existsSync(join(repo, ".git")) && repo !== dirname(repo)) repo = dirname(repo)
    if (!existsSync(join(repo, ".git"))) continue
    const known = repos.get(repo)
    if (known) known.add(relative(repo, path)); else repos.set(repo, new Set([relative(repo, path)]))
  }
  await Promise.all([...repos].map(([cwd, names]) => new Promise<void>((done) => {
    const git = execFile("git", ["check-ignore", "-z", "--stdin"], { cwd, env, timeout: 5000, maxBuffer: 8 << 20 }, (_, said) => {
      for (const name of String(said).split("\0")) if (name) out.add(join(cwd, name))
      done()
    })
    git.stdin?.on("error", () => {}) // it ended before it read all of them
    git.stdin?.end([...names].map((n) => n + "\0").join(""))
  })))
  return out
}
