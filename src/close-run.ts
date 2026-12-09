// rexdeck close-run — the chief's clean-up when a run is finished.
//   rexdeck close-run [RUN…] [--chief NAME] [--chief-of BLOCK|PID|SESSION|self] [--dry-run]
// For every packet in the named runs (or every run whose packets name --chief, or the packets of the chief
// session given by --chief-of, see chief.ts), it removes the builder's worktree and branch ONLY when the branch
// is merged into main (or its PR was merged, which covers squash merges), the worktree has nothing uncommitted,
// and no Claude session is running in it. Everything else is kept and listed with the reason. It never forces:
// a squash-merged branch git won't delete with -d is kept and named.
// A closed repo packet gets `status: closed` in its frontmatter; a notes packet (see packets.ts) is recorded in
// the state folder instead, so notes are never edited.
import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expand, HOME, loadConfig, opt } from "./config.ts"
import { loadPackets, markNotesPacketClosed, readReturns, stem, type Packet } from "./packets.ts"
import { chiefPackets, resolveSession } from "./chief.ts"

const args = process.argv.slice(2)
const dry = args.includes("--dry-run")
const chief = opt("--chief")[0]
const chiefOf = opt("--chief-of")[0]
const runs = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--chief" && args[i - 1] !== "--chief-of")
if (!runs.length && !chief && !chiefOf) { console.error("usage: rexdeck close-run [RUN…] [--chief NAME] [--chief-of BLOCK|PID|SESSION|self] [--dry-run]"); process.exit(2) }

const git = (cwd: string, ...a: string[]) => { try { return execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() } catch { return null } }
const real = (p: string) => { try { return realpathSync(p) } catch { return p } }

// Live Claude sessions by working folder.
const live = new Set<string>()
const sdir = join(HOME, ".claude/sessions")
for (const f of existsSync(sdir) ? readdirSync(sdir) : []) {
  try { const d = JSON.parse(readFileSync(join(sdir, f), "utf8")); process.kill(d.pid, 0); live.add(real(d.cwd)) } catch {}
}

const cfg = loadConfig().builders
const rets = readReturns(cfg.returns)
const packets: Packet[] = loadPackets((cfg.packets ?? []).map(expand), rets)
const returned = (p: Packet) => rets.some((r) => r.packet === p.id || stem(r.packet || "") === p.run || stem(r.file) === p.run)
let chosen = packets.filter((p) => runs.includes(p.run) || (chief && p.chief.toLowerCase() === chief.toLowerCase()))
if (chiefOf) {
  const s = resolveSession(chiefOf)
  if (!s) { console.log(`no Claude session found for ${chiefOf}`); process.exit(0) }
  chosen = [...new Set([...chosen, ...chiefPackets(s, packets).packets])]
}
if (!chosen.length) { console.log(`no packets found for ${runs.length ? "run " + runs.join(", ") : chiefOf ? "this chief" : "chief " + chief}`); process.exit(0) }

// PRs merged per repo, by head branch (a squash merge never makes the branch an ancestor of main).
const mergedPRs = new Map<string, Set<string>>()
function prMerged(repo: string, branch: string) {
  if (!mergedPRs.has(repo)) {
    let heads: string[] = []
    try { heads = JSON.parse(execFileSync("gh", ["pr", "list", "--state", "merged", "--limit", "200", "--json", "headRefName"], { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })).map((x: any) => x.headRefName) } catch {}
    mergedPRs.set(repo, new Set(heads))
  }
  return mergedPRs.get(repo)!.has(branch)
}

let removed = 0, kept = 0
for (const p of chosen) {
  const base = git(p.repo, "rev-parse", "--verify", "-q", "origin/main") ? "origin/main" : "main"
  const hasBranch = git(p.repo, "rev-parse", "--verify", "-q", `refs/heads/${p.branch}`) !== null
  const wt = p.worktree && existsSync(p.worktree) ? real(p.worktree) : ""
  const say = (icon: string, msg: string) => console.log(`${icon} ${p.notes ? p.id : `${p.run}/${p.id}`}  ${msg}`)
  // Mark the packet closed so the board knows the run is finished after the branch is gone.
  const markClosed = () => {
    if (dry || p.status === "closed") return
    if (p.notes) return markNotesPacketClosed(p)
    const t = readFileSync(p.file, "utf8"); if (!/^status:/m.test(t.split("\n---")[0]!)) writeFileSync(p.file, t.replace(/^---\n/, "---\nstatus: closed\n")); else writeFileSync(p.file, t.replace(/^status:.*$/m, "status: closed"))
  }
  // No branch and no worktree: finished and cleaned up only if its builder returned (or its PR merged);
  // otherwise it was never launched and stays open.
  if (!hasBranch && !wt) {
    if (returned(p) || p.status === "closed" || prMerged(p.repo, p.branch)) { markClosed(); say("·", "already cleaned up"); continue }
    say("·", "not launched yet, left open"); continue
  }
  const ancestor = hasBranch ? git(p.repo, "merge-base", "--is-ancestor", p.branch, base) !== null : true
  const merged = ancestor || prMerged(p.repo, p.branch)
  if (!merged) { kept++; say("◆", `kept: ${p.branch} is not merged into ${base} and has no merged PR`); continue }
  if (wt) {
    if (live.has(wt)) { kept++; say("◆", "kept: a Claude session is still running in its worktree (exit it, then run this again)"); continue }
    const dirty = git(wt, "status", "--porcelain")
    if (dirty) { kept++; say("◆", `kept: ${dirty.split("\n").length} uncommitted file(s) in ${wt.replace(HOME, "~")}`); continue }
    // Squash-merged: anything committed after the merged PR would be lost with the worktree.
    if (!ancestor) {
      const after = git(wt, "log", "--format=%h", `${base}..HEAD`) ?? ""
      const pushed = git(wt, "rev-parse", "--verify", "-q", `origin/${p.branch}`) && git(wt, "rev-list", "--count", `origin/${p.branch}..HEAD`) === "0"
      if (after && !pushed) { kept++; say("◆", `kept: PR merged, but the worktree has commits not on origin/${p.branch}`); continue }
    }
  }
  if (dry) { say("○", `would remove ${wt ? "worktree + " : ""}branch ${p.branch}${ancestor ? "" : " (PR merged; git may keep a squash-merged branch)"}`); continue }
  if (wt && git(p.repo, "worktree", "remove", wt) === null) { kept++; say("◆", "kept: git refused to remove the worktree"); continue }
  const branchGone = !hasBranch || git(p.repo, "branch", "-d", p.branch) !== null
  markClosed()
  removed++; say("✓", `removed ${wt ? "worktree" + (branchGone ? " + " : "") : ""}${branchGone ? "branch " + p.branch : ` (branch ${p.branch} kept: squash-merged, delete it with git branch -D when sure)`}`)
}
console.log(`\n${dry ? "dry run · " : ""}${removed} cleaned up · ${kept} kept${kept ? " (see ◆ lines)" : ""}`)
