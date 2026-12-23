// The newest files under some folders: what agents wrote most recently, for the files view.
import { opendirSync, realpathSync, statSync } from "node:fs"
import { extname, join, resolve } from "node:path"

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
 *  A root or folder that can't be read is skipped. */
export function recentFiles(roots: string[], opts: { limit?: number; extensions?: string[]; ignore?: string[]; maxDepth?: number } = {}): RecentFile[] {
  const { limit = 50, extensions = [".md", ".markdown", ".html", ...IMAGES], ignore = [], maxDepth = 6 } = opts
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
        if (skipped(e.name)) continue
        const path = join(dir, e.name)
        if (e.isDirectory()) { if (depth < maxDepth) queue.push({ dir: path, real: join(real, e.name), depth: depth + 1 }); continue }
        if (!wanted.has(extname(e.name).toLowerCase())) continue
        try { const s = statSync(path); if (s.isFile()) files.push({ path, mtimeMs: s.mtimeMs, size: s.size }) } catch {}
      }
    } catch {} finally { d.closeSync() }
  }
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.path < b.path ? -1 : 1)).slice(0, Math.max(0, limit))
}
