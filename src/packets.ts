// Packets: the files a chief writes, one per builder. Shared by the builders board and close-run.
//
// Two layouts are read:
//   Repo packets   inside the repo they build in, one folder per run (packets/r1/02-search-index.md), with
//                  exact frontmatter: packet, run, branch, worktree, chief, status, launch.
//   Notes packets  a flat notes folder outside the repos (for example a notes vault's handoffs folder, one
//                  folder for every repo). A packet there names its repo(s) in `repo:`/`repos:`, which makes it
//                  a notes packet. Its frontmatter is written by hand, so values may carry notes
//                  ("../shop-wt (the launch line makes it)") and a packet may name several repos and branches.
//                  The builder's return fills what the packet leaves out: `branch`, `origin_cwd` (the worktree)
//                  and `origin_project` (the repo). Only notes packets from the last `days` count, return files
//                  in the folder are skipped, each packet is its own run, and closing one is recorded in the
//                  state folder (closed-packets.txt), never by editing the note.
import { execFileSync } from "node:child_process"
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { expand, loadConfig, STATE_DIR } from "./config.ts"

export type Packet = {
  id: string; file: string; title: string; run: string; branch: string; worktree: string; chief: string; status: string
  repo: string; launch: string; raw: string
  /** Notes packet: the free text of its chief/from lines, for matching a chief by name. */
  chiefText: string; notes: boolean
}

const CLOSED = join(STATE_DIR, "closed-packets.txt")
const closedSet = () => new Set(existsSync(CLOSED) ? readFileSync(CLOSED, "utf8").split("\n").filter(Boolean) : [])
/** Record a notes packet as closed (its builder cleaned up). The note itself is never edited. */
export function markNotesPacketClosed(p: Packet) {
  mkdirSync(dirname(CLOSED), { recursive: true })
  appendFileSync(CLOSED, `${p.file}#${p.branch}\n`)
}

const git = (cwd: string, ...a: string[]) => { try { return execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() } catch { return "" } }
const real = (p: string) => { try { return realpathSync(p) } catch { return p } }
/** File name without .md and without a trailing return suffix: "x--return-1602.md" → "x". */
export const stem = (f: string) => basename(f).replace(/\.md$/i, "").replace(/[-_ ]*return[\w-]*$/i, "")

function frontmatter(raw: string) {
  const fm = raw.match(/^---\n([\s\S]*?)\n---/)?.[1]
  const get = (k: string) => fm?.match(new RegExp(`^${k}:\\s*(.*)$`, "m"))?.[1]?.trim().replace(/^(["'])(.*)\1$/, "$2") ?? ""
  return { fm, get }
}

/** The main checkout of the repo a path belongs to (a worktree resolves to its main repo). */
const repoCache = new Map<string, string>()
function mainRepo(path: string): string {
  if (repoCache.has(path)) return repoCache.get(path)!
  const common = existsSync(path) ? git(path, "rev-parse", "--path-format=absolute", "--git-common-dir") : ""
  const r = common ? real(dirname(common)) : ""
  repoCache.set(path, r)
  return r
}

/** A repo named by path (~/x, /x), by owner/name, or by folder name under one of `roots`. */
function repoOf(token: string, roots: string[]): string {
  const t = token.replace(/[),;.:]+$/, "")
  if (!t) return ""
  if (/^[~/]/.test(t) && existsSync(expand(t))) return mainRepo(expand(t))
  for (const r of roots) { const p = join(r, basename(t)); if (existsSync(join(p, ".git"))) return mainRepo(p) }
  return ""
}

/** The repo a worktree path belongs to: the path itself if it exists, else the longest folder-name prefix
 *  that is a repo under `roots` ("../shop-r2" → shop). */
function repoOfWorktree(path: string, roots: string[]): string {
  if (existsSync(path)) return mainRepo(path)
  let name = basename(path)
  while (name.includes("-")) {
    name = name.slice(0, name.lastIndexOf("-"))
    const r = repoOf(name, roots)
    if (r) return r
  }
  return ""
}

export type Ret = { file: string; branch: string; packet: string; repo: string; cwd: string }
/** Minimal read of the return files in `dirs`, for filling in what notes packets leave out. */
export function readReturns(dirs: string[]): Ret[] {
  const out: Ret[] = []
  for (const dir of dirs) for (const f of existsSync(dir) ? readdirSync(dir) : []) {
    if (!f.endsWith(".md") || !/return/i.test(f)) continue
    const { get } = frontmatter(readFileSync(join(dir, f), "utf8").slice(0, 4000))
    out.push({ file: join(dir, f), branch: get("branch").split(/\s/)[0] ?? "", packet: get("packet"), repo: get("origin_project") || get("repo"), cwd: get("origin_cwd") })
  }
  return out
}

/** Every packet in the configured folders. Pass returns (from readReturns) to complete notes packets. */
export function loadPackets(dirs: string[], returns: Ret[] = []): Packet[] {
  const cfg = loadConfig().builders
  const roots = [...new Set([cfg.scanRoot, ...cfg.repos.map((r) => dirname(r))])]
  const cutoff = Date.now() - cfg.days * 86400e3
  const closed = closedSet()
  const out: Packet[] = []
  for (const dir of dirs.filter(existsSync)) {
    const dirRepo = real(git(dir, "rev-parse", "--show-toplevel") || dir)
    const files: string[] = []
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isFile() && e.name.endsWith(".md") && !/^readme/i.test(e.name)) files.push(join(dir, e.name))
      if (e.isDirectory() && e.name !== "returns") for (const f of readdirSync(join(dir, e.name))) if (f.endsWith(".md") && !/^readme/i.test(f)) files.push(join(dir, e.name, f))
    }
    // A notes folder holds returns beside its packets (one flat folder for every repo). Everything in it is
    // read as a notes packet, and only recent files count.
    const notesDir = files.some((f) => dirname(f) === dir && /return/i.test(basename(f)))
    for (const f of files) {
      if (/return/i.test(basename(f))) continue
      if (notesDir && statSync(f).mtimeMs < cutoff) continue
      const raw = readFileSync(f, "utf8")
      const { fm, get } = frontmatter(raw)
      if (!fm || get("returned_at") || /return/i.test(get("type"))) continue
      const common = {
        file: f, raw, title: raw.match(/^# (.*)$/m)?.[1] ?? basename(f, ".md"), status: get("status"), launch: get("launch"),
      }
      const repoText = [get("repo"), get("repos"), get("target_project")].join(" ")
      // Worktree paths from worktree(s): and from notes beside repo: ("(worktree ../shop-r2, …)").
      const wtPaths = [...[get("worktree"), get("worktrees"), repoText].join(" ").matchAll(/(?:\.\.\/|~\/|\/[\w.-]+\/)[^\s,;()]+/g)].map((m) => m[0].replace(/[).,;:]+$/, ""))
      const named = [...new Set([
        ...[...repoText.matchAll(/[~/][^\s,;()]+|[\w.-]+\/[\w.-]+|\b[\w.-]+\b/g)].map((m) => repoOf(m[0], roots)),
        ...wtPaths.map((w) => repoOfWorktree(w.startsWith("..") ? resolve(dirRepo, w) : expand(w), roots)),
      ].filter(Boolean))]
      // A repo packet: inside the repo it builds in.
      if (!notesDir && (!named.length || (named.length === 1 && named[0] === dirRepo))) {
        const branch = get("branch").split(/\s/)[0] ?? ""
        if (!branch) continue
        const wt = get("worktree").replace(/\s+[(#].*$/, "")
        out.push({ ...common, id: get("packet") || basename(f, ".md"), run: get("run") || basename(dirname(f)), branch, worktree: wt ? resolve(dirRepo, expand(wt)) : "", chief: get("chief"), repo: dirRepo, chiefText: get("chief"), notes: false })
        continue
      }
      // A notes packet.
      const id = stem(f)
      const from = get("from"), type = get("type"), origin = get("origin_project")
      const chiefText = [get("chief"), from, type, origin].filter(Boolean).join(" ")
      const chief = get("chief") || from.match(/"([^"]+)"/)?.[1] || from.replace(/\s*\(.*$/, "").trim()
        || type.match(/\(([^)→>]+?)\s*(?:→|->)/)?.[1]?.trim() || origin.match(/\(([^)]+)\)/)?.[1] || ""
      type T = { repo: string; branch: string; worktree: string }
      const targets: T[] = []
      // Work done straight on main is not a builder branch; a worktree is never the repo's own checkout.
      const add = (t: T) => {
        if (!t.repo || !t.branch || /^(main|master|origin\/.*)$/.test(t.branch) || targets.some((x) => x.repo === t.repo && x.branch === t.branch)) return
        targets.push({ ...t, worktree: t.worktree && real(t.worktree) !== t.repo ? t.worktree : "" })
      }
      const forRepo = (q: string) => named.find((r) => basename(r) === q) ?? ""
      const wtFor = (repo: string) => wtPaths.map((w) => (w.startsWith("..") ? resolve(repo, w) : expand(w)))
        .find((w) => real(w) !== repo && (basename(w).startsWith(basename(repo) + "-") || named.length === 1)) ?? ""
      // Branches: "feat/x (shop), feat/x (shop-web)" or one branch for every named repo.
      // A one-word parenthesis names the repo; a longer one is a note and is dropped before splitting.
      const btext = [get("branch"), get("branches")].join(",").replace(/\(([^)]*)\)/g, (m, inner: string) => (/^\s*[\w.-]+\s*$/.test(inner) ? m : ""))
      for (const part of btext.split(/,|\s+and\s+/)) {
        const b = part.trim().match(/^([\w./-]+)(?:\s*\(([^)]*)\))?/)
        if (!b) continue
        const q = b[2] ? forRepo(b[2].trim()) : ""
        for (const r of q ? [q] : named) add({ repo: r, branch: b[1]!, worktree: wtFor(r) })
      }
      // What the builder's return recorded.
      for (const r of returns.filter((x) => stem(x.packet || "") === id || stem(x.file) === id)) {
        const repo = (r.cwd && mainRepo(r.cwd)) || repoOf(r.repo, roots)
        if (repo && r.branch) add({ repo, branch: r.branch, worktree: r.cwd && existsSync(r.cwd) && mainRepo(r.cwd) === repo ? real(r.cwd) : wtFor(repo) })
      }
      // A worktree that exists but no branch named anywhere: use its branch.
      if (!targets.length) for (const r of named) {
        const w = wtFor(r)
        const b = w && existsSync(w) ? git(w, "branch", "--show-current") : ""
        if (b) add({ repo: r, branch: b, worktree: real(w) })
      }
      for (const t of targets) out.push({
        ...common, id: targets.length > 1 ? `${id}@${basename(t.repo)}:${t.branch}` : id, run: id, branch: t.branch, worktree: t.worktree, repo: t.repo,
        chief, chiefText, notes: true, status: closed.has(`${f}#${t.branch}`) ? "closed" : common.status,
      })
    }
  }
  return out.sort((a, b) => a.run.localeCompare(b.run) || a.id.localeCompare(b.id))
}
