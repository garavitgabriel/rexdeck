// rexdeck close-run — the chief's clean-up when a run is finished.
//   rexdeck close-run [RUN…] [--chief NAME] [--dry-run]
// For every packet in the named runs (or every run whose packets name --chief), it removes the builder's
// worktree and branch ONLY when the branch is merged into main, the worktree has nothing uncommitted, and
// no Claude session is running in it. Everything else is kept and listed with the reason. It never forces.
import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { expand, HOME, loadConfig, opt } from "./config.ts"

const args = process.argv.slice(2)
const dry = args.includes("--dry-run")
const chief = opt("--chief")[0]
const runs = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--chief")
if (!runs.length && !chief) { console.error("usage: rexdeck close-run [RUN…] [--chief NAME] [--dry-run]"); process.exit(2) }

const git = (cwd: string, ...a: string[]) => { try { return execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() } catch { return null } }
const real = (p: string) => { try { return realpathSync(p) } catch { return p } }

// Live Claude sessions by working folder.
const live = new Set<string>()
const sdir = join(HOME, ".claude/sessions")
for (const f of existsSync(sdir) ? readdirSync(sdir) : []) {
  try { const d = JSON.parse(readFileSync(join(sdir, f), "utf8")); process.kill(d.pid, 0); live.add(real(d.cwd)) } catch {}
}

type P = { id: string; run: string; branch: string; worktree: string; chief: string; repo: string; file: string }
const packets: P[] = []
for (const dir of (loadConfig().builders.packets ?? []).map(expand).filter(existsSync)) {
  const repo = git(dir, "rev-parse", "--show-toplevel") ?? dir
  const files: string[] = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isFile() && e.name.endsWith(".md")) files.push(join(dir, e.name))
    if (e.isDirectory() && e.name !== "returns") for (const f of readdirSync(join(dir, e.name))) if (f.endsWith(".md")) files.push(join(dir, e.name, f))
  }
  for (const f of files) {
    const fm = readFileSync(f, "utf8").match(/^---\n([\s\S]*?)\n---/)?.[1]
    if (!fm) continue
    const get = (k: string) => fm.match(new RegExp(`^${k}:\\s*(.*)$`, "m"))?.[1]?.trim().replace(/^["']|["']$/g, "") ?? ""
    if (!get("branch")) continue
    packets.push({ id: get("packet") || basename(f, ".md"), run: get("run") || basename(dirname(f)), branch: get("branch"), worktree: get("worktree") ? resolve(repo, expand(get("worktree"))) : "", chief: get("chief"), repo, file: f })
  }
}

const chosen = packets.filter((p) => runs.includes(p.run) || (chief && p.chief.toLowerCase() === chief.toLowerCase()))
if (!chosen.length) { console.log(`no packets found for ${runs.length ? "run " + runs.join(", ") : "chief " + chief}`); process.exit(0) }

let removed = 0, kept = 0
for (const p of chosen) {
  const base = git(p.repo, "rev-parse", "--verify", "-q", "origin/main") ? "origin/main" : "main"
  const hasBranch = git(p.repo, "rev-parse", "--verify", "-q", `refs/heads/${p.branch}`) !== null
  const wt = p.worktree && existsSync(p.worktree) ? real(p.worktree) : ""
  const say = (icon: string, msg: string) => console.log(`${icon} ${p.run}/${p.id}  ${msg}`)
  // Mark the packet closed in its own frontmatter, so the board knows the run is finished after the branch is gone.
  const markClosed = () => { if (dry) return; const t = readFileSync(p.file, "utf8"); if (!/^status:/m.test(t.split("\n---")[0]!)) writeFileSync(p.file, t.replace(/^---\n/, "---\nstatus: closed\n")); else writeFileSync(p.file, t.replace(/^status:.*$/m, "status: closed")) }
  if (!hasBranch && !wt) { markClosed(); say("·", "already cleaned up"); continue }
  const merged = hasBranch ? git(p.repo, "merge-base", "--is-ancestor", p.branch, base) !== null : true
  if (!merged) { kept++; say("◆", `kept: ${p.branch} is not merged into ${base}`); continue }
  if (wt) {
    if (live.has(wt)) { kept++; say("◆", "kept: a Claude session is still running in its worktree (exit it, then run this again)"); continue }
    const dirty = git(wt, "status", "--porcelain")
    if (dirty) { kept++; say("◆", `kept: ${dirty.split("\n").length} uncommitted file(s) in ${wt.replace(HOME, "~")}`); continue }
  }
  if (dry) { say("○", `would remove ${wt ? "worktree + " : ""}branch ${p.branch}`); continue }
  if (wt && git(p.repo, "worktree", "remove", wt) === null) { kept++; say("◆", "kept: git refused to remove the worktree"); continue }
  if (hasBranch) git(p.repo, "branch", "-d", p.branch)
  markClosed()
  removed++; say("✓", `removed ${wt ? "worktree + " : ""}branch ${p.branch}`)
}
console.log(`\n${dry ? "dry run · " : ""}${removed} cleaned up · ${kept} kept${kept ? " (see ◆ lines)" : ""}`)
