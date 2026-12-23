// rexdeck builders — chief's triage board for parallel builders. Built on vercel-labs/tui.
//
//   rexdeck builders [--repo PATH]... [--returns DIR]... [--hours N] [--days N] [--every SECONDS]
//
// Defaults come from config.json → builders (returns folders, repos, or every repo under scanRoot
// with more than one worktree). Read-only: it never pushes, merges or writes, except its own
// handled-returns list in the state folder.
//
// One card per builder worktree, triaged:
//   NEEDS YOU  return has open questions · builder waiting on a prompt · PR checks failing ·
//              pushed after its review verdict · PR based on a branch other than main
//   READY      PR open, checks green → only your merge left ("no review on record" is a note, not a block)
//   WORKING    a live Claude session is running in the worktree
//   SILENT     work in the worktree, no live session, no return, quiet for > --hours
//   CLEAN UP   PR merged/closed, or nothing ahead and clean → worktree can go
// Plus orphan returns (recent returns with open items that match no worktree).
//
// Packet mode (config builders.packets or --packets DIR): the chief's packet files are the source of
// truth. One card per packet, joined to its builder by the packet's own frontmatter — branch →
// worktree → live session, and a return whose `packet:` names it. Adds NOT LAUNCHED and MERGED.

import { execFile, execFileSync } from "node:child_process"
import { moveSelf } from "../place.ts"
import { readFileSync, readdirSync, statSync, existsSync, realpathSync, mkdirSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, basename, resolve, dirname } from "node:path"
import { createMarkdown, drawLines, matchesShortcut, runApp, split, text, paint, truncate, type Frame, type Line, type StyleInput } from "tui"

// tui reads a plain number as a 256-palette index; truecolor must be "#rrggbb".
const hex = (n?: number) => (n === undefined ? undefined : (`#${n.toString(16).padStart(6, "0")}` as `#${string}`))

import { DEFAULT_HEADINGS, expand, loadConfig, opt, STATE_DIR } from "../config.ts"
import { loadPackets as readPackets, readReturns, stem, type Packet as SharedPacket } from "../packets.ts"
import { chiefPackets, liveStatus, resolveSession, touchedFiles } from "../chief.ts"
import { sessionColor } from "../session-color.ts"
import { printedLaunchLine, shellWrap } from "../launch-line.ts"
const HOME = homedir()
const CFG = loadConfig().builders
const RETURNS = opt("--returns").length ? opt("--returns").map((p) => resolve(p)) : CFG.returns
const SILENT_H = Number(opt("--hours")[0] ?? CFG.silentHours)
const RECENT_DAYS = Number(opt("--days")[0] ?? CFG.days)

// ── data ─────────────────────────────────────────────────────────────────────────────────
type Packet = SharedPacket & { about: string }
type Ret = { file: string; title: string; branch: string; packet: string; repo: string; at: number; open: string[]; left: string[]; gaps: string[]; decisions: string[]; deviations: string[]; shipped: string[] }
type PR = { number: number; state: string; isDraft: boolean; reviewDecision: string; baseRefName: string; url: string; title: string; checks: "pass" | "fail" | "pending" | "none"; updatedAt: string; headRefOid?: string }
type Card = {
  bucket: "needs" | "goaldone" | "ready" | "working" | "silent" | "cleanup" | "quiet" | "notlaunched" | "merged"
  packet?: Packet; chief?: { status: string; pid: number; sessionId: string; since?: number }
  repo: string; path: string; branch: string; ahead: number; dirty: number; lastCommit: number
  session?: Live; pr?: PR; ret?: Ret; reasons: string[]
}

const ok = (cmd: string, args: string[], cwd?: string) => new Promise<boolean>((res) => execFile(cmd, args, { cwd, timeout: 15000 }, (e) => res(!e)))
function sh(cmd: string, args: string[], cwd?: string): Promise<string> {
  return new Promise((res) => execFile(cmd, args, { cwd, timeout: 15000, maxBuffer: 16 << 20 }, (e, out) => res(e ? "" : out)))
}

async function discoverRepos(): Promise<string[]> {
  if (opt("--repo").length) return opt("--repo").map((p) => realpathSync(resolve(p)))
  if (CFG.repos.length) return CFG.repos.filter(existsSync).map((p) => realpathSync(p))
  const root = CFG.scanRoot
  const out: string[] = []
  await Promise.all(readdirSync(root).map(async (d) => {
    const p = join(root, d)
    if (!existsSync(join(p, ".git")) || !statSync(join(p, ".git")).isDirectory()) return
    const wt = await sh("git", ["worktree", "list", "--porcelain"], p)
    if ((wt.match(/^worktree /gm) ?? []).length > 1) out.push(p)
  }))
  return out.sort()
}

// Builders title a return's sections in their own words ("Gaps / open", "Decisions (say them if asked)",
// "Unilateral calls"), so headings are matched by meaning. Only questions stop the run (NEEDS YOU); open gaps,
// decisions and deviations are notes to read while reviewing.
// The question, decision, deviation and shipped headings come from config (builders.questionPattern / builders.headings).
const headingRe = (k: keyof typeof DEFAULT_HEADINGS) => {
  try { return new RegExp(CFG.headings[k], "i") } catch { console.error(`rexdeck: bad builders heading pattern for ${k}; using the default`); return new RegExp(DEFAULT_HEADINGS[k], "i") }
}
const QUESTION_H = headingRe("questions")
// A section saying the goal was not met ("What is left", "Not done"): the only return content that makes a card NEEDS YOU.
const LEFT_H = /what('?s| is)? left|left to do|not (done|finished|met)|unfinished|incomplete|remaining work/i
const GAPS_H = /\bopen\b|\bgaps?\b|unverified|not (fixed|proven|verified)|watch for|follow.?ups?|caveats?|\brisks?\b/i
const DECISION_H = headingRe("decisions")
const DEVIATION_H = headingRe("deviations")
const SHIPPED_H = headingRe("shipped")

/** Top-level bullets under every "## " heading matching `heading` (and not `not`). Sub-bullets belong to their parent. */
function section(body: string, heading: RegExp, not?: RegExp): string[] {
  return body.split(/^## /m).slice(1).filter((s) => { const h = s.split("\n")[0] ?? ""; return heading.test(h) && !not?.test(h) })
    .flatMap((m) => m.split("\n").slice(1).filter((l) => /^([-*]\s|\d+\.\s)/.test(l) && !/^[-*]\s*(none|n\/a|—|-)\.?$/i.test(l.trim()))
      .map((l) => l.trim().replace(/^[-*]\s*|^\d+\.\s*/, "").replace(/\*\*/g, "")))
}

/** The raw lines under a "## Heading" (up to the next "## "), without the heading. */
function sectionText(body: string, heading: RegExp): string[] {
  const m = body.split(/^## /m).slice(1).find((s) => heading.test(s.split("\n")[0] ?? ""))
  if (!m) return []
  const lines = m.split("\n").slice(1)
  while (lines.length && !lines.at(-1)!.trim()) lines.pop()
  while (lines.length && !lines[0]!.trim()) lines.shift()
  return lines
}
const plain = (t: string) => t.replace(/\*\*/g, "").replace(/`/g, "").replace(/\s+/g, " ").trim()
function firstSentence(t: string): string {
  const p = plain(t)
  return p.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? p
}
/** Top-level list items of a section ("- x" or "1. x"), with their indented continuation lines joined on. */
function sectionItems(body: string, heading: RegExp, numbered: boolean): string[] {
  const out: string[] = []
  const start = numbered ? /^\d+\.\s+(.*)$/ : /^[-*]\s+(.*)$/
  for (const l of sectionText(body, heading)) {
    const m = l.match(start)
    if (m) out.push(m[1]!)
    else if (out.length && /^\s+\S/.test(l) && !(numbered && /^\s+[-*]\s/.test(l))) out[out.length - 1] += " " + l.trim()
    else if (numbered && /^\s+[-*]\s/.test(l)) continue
  }
  return out
}

function loadReturns(): Ret[] {
  const out: Ret[] = []
  const cutoff = Date.now() - RECENT_DAYS * 86400e3
  for (const dir of RETURNS) {
    if (!existsSync(dir)) continue
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(".md") || !/return/i.test(f)) continue
      const p = join(dir, f)
      const st = statSync(p)
      const raw = readFileSync(p, "utf8")
      const fm = raw.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? ""
      const get = (k: string) => fm.match(new RegExp(`^${k}:\\s*(.*)$`, "m"))?.[1]?.trim().replace(/^(["'])(.*)\1$/, "$2") ?? ""
      const at = Date.parse(get("returned_at").replace(" ", "T")) || st.mtimeMs
      if (at < cutoff && opt("--returns").length === 0 && out.length > 400) continue
      out.push({
        file: p, title: (get("title") || f).replace(/^Builder return —\s*/i, ""), branch: get("branch"), packet: get("packet"), repo: get("repo") || get("origin_project"), at,
        open: section(raw, QUESTION_H), left: section(raw, LEFT_H, QUESTION_H), gaps: section(raw, GAPS_H, new RegExp(`${QUESTION_H.source}|${LEFT_H.source}`, "i")), decisions: section(raw, DECISION_H), deviations: section(raw, DEVIATION_H), shipped: section(raw, SHIPPED_H),
      })
    }
  }
  return out.sort((a, b) => b.at - a.at)
}

const PACKETS_CONFIGURED = (opt("--packets").length ? opt("--packets") : CFG.packets ?? []).map(expand)
// Packets live on the machine where the chief writes them. A configured folder that doesn't exist here still
// means "this board follows packets", so another machine shows "no run in progress", not every old worktree.
const PACKET_DIRS = PACKETS_CONFIGURED.filter(existsSync)
// --chief-of BLOCK|PID|SESSION|self: only the packets of the chief session in that pane (see chief.ts).
const CHIEF_OF = opt("--chief-of")[0]
const CHIEF = CHIEF_OF ? resolveSession(CHIEF_OF) : undefined
let chiefNote = ""
/** repo + branch of every loaded packet, any chief's: a worktree on one of these branches belongs to that packet. */
let packetBranches = new Set<string>()
const branchKey = (repo: string, branch: string) => `${repo}\0${branch}`
async function loadPackets(): Promise<Packet[]> {
  const all = readPackets(PACKET_DIRS, readReturns(RETURNS)).map((p) => ({ ...p, about: firstSentence(sectionText(p.raw, /^(why|goal|context)\b/i).join(" ")) }))
  packetBranches = new Set(all.map((p) => branchKey(p.repo, p.branch)))
  if (!CHIEF_OF) return all
  if (!CHIEF) { chiefNote = `no Claude session found for ${CHIEF_OF}; showing every packet`; return all }
  const mine = chiefPackets(CHIEF, all)
  const name = liveStatus(CHIEF).name || CHIEF.sessionId.slice(0, 8)
  chiefNote = mine.packets.length ? "" : `no packets found for "${name}" yet; showing every packet`
  return mine.packets.length ? mine.packets : all
}

/** The chief session of a packet: the --chief-of session when given, else the live session named in the packet. */
function chiefFor(p: Packet) {
  if (CHIEF) { const l = liveStatus(CHIEF); return l.status === "not running" ? undefined : { status: l.status, pid: CHIEF.pid, sessionId: CHIEF.sessionId, since: l.since } }
  return sessionByName(p.chief)
}
function sessionByName(name: string) {
  if (!name) return undefined
  const dir = join(HOME, ".claude/sessions")
  for (const f of existsSync(dir) ? readdirSync(dir) : []) {
    try {
      const d = JSON.parse(readFileSync(join(dir, f), "utf8"))
      if ((d.name ?? "").toLowerCase() !== name.toLowerCase()) continue
      try { process.kill(d.pid, 0) } catch { continue }
      return { status: d.status ?? "idle", pid: d.pid as number, sessionId: d.sessionId as string, since: d.statusUpdatedAt ?? d.updatedAt }
    } catch {}
  }
  return undefined
}

// Handled returns: the chief pressed x. Kept in the board's own state file; return files are never edited.
const HANDLED = join(STATE_DIR, "handled.txt")
const handled = new Set<string>()
// Re-read on every scan: a chief's end-of-session (or another board) may have marked returns handled meanwhile.
function loadHandled() {
  if (!existsSync(HANDLED)) return
  for (const f of readFileSync(HANDLED, "utf8").split("\n").filter(Boolean)) handled.add(f)
}
loadHandled()
function markHandled(file: string) {
  if (handled.has(file)) { handled.delete(file) } else handled.add(file)
  mkdirSync(dirname(HANDLED), { recursive: true })
  writeFileSync(HANDLED, [...handled].join("\n") + "\n")
}

// Review verdict files (packet flow): any .md in the returns folders with a "## Verdict" heading.
let verdicts: { text: string; at: number }[] = []
function loadVerdicts() {
  verdicts = []
  for (const dir of RETURNS) {
    if (!existsSync(dir)) continue
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(".md") || !/review/i.test(f)) continue
      const p = join(dir, f), t = readFileSync(p, "utf8")
      if (/^## Verdict/m.test(t)) verdicts.push({ text: t, at: statSync(p).mtimeMs })
    }
  }
}

type Live = { pid: number; status: string; waitingFor?: string; since?: number; name?: string; sessionId?: string }
function liveSessions(): Map<string, Live> {
  const m = new Map<string, Live>()
  const dir = join(HOME, ".claude/sessions")
  if (!existsSync(dir)) return m
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".json")) continue
    try {
      const d = JSON.parse(readFileSync(join(dir, f), "utf8"))
      try { process.kill(d.pid, 0) } catch { continue } // dead process
      let cwd = d.cwd
      try { cwd = realpathSync(cwd) } catch {}
      m.set(cwd, { pid: d.pid, status: d.status ?? "idle", waitingFor: d.waitingFor, since: d.statusUpdatedAt ?? d.updatedAt, name: d.name, sessionId: d.sessionId })
    } catch {}
  }
  return m
}

function checksOf(rollup: any[]): PR["checks"] {
  if (!rollup?.length) return "none"
  const v = rollup.map((c) => (c.conclusion || c.state || c.status || "").toUpperCase())
  if (v.some((x) => /FAIL|ERROR|CANCEL|TIMED_OUT|ACTION_REQUIRED/.test(x))) return "fail"
  if (v.some((x) => /PENDING|QUEUED|IN_PROGRESS|EXPECTED/.test(x) || x === "")) return "pending"
  return "pass"
}

async function scanRepo(repo: string, sessions: Map<string, any>, returns: Ret[], packets: Packet[] = [], skip = new Set<string>()): Promise<Card[]> {
  const porcelain = await sh("git", ["worktree", "list", "--porcelain"], repo)
  const wts = porcelain.split("\n\n").map((b) => ({
    path: b.match(/^worktree (.*)$/m)?.[1] ?? "", branch: (b.match(/^branch refs\/heads\/(.*)$/m)?.[1] ?? "(detached)"),
  })).filter((w) => w.path && w.path !== repo).map((w) => { try { return { ...w, path: realpathSync(w.path) } } catch { return w } })
    .filter((w) => !skip.has(w.path))
  const main = (await sh("git", ["rev-parse", "--verify", "-q", "origin/main"], repo)).trim() ? "origin/main" : "main"
  const prsRaw = await sh("gh", ["pr", "list", "--state", "all", "--limit", "100", "--json", "number,state,isDraft,reviewDecision,statusCheckRollup,baseRefName,headRefName,headRefOid,url,title,updatedAt"], repo)
  const prs = new Map<string, PR>()
  try {
    for (const p of JSON.parse(prsRaw || "[]")) if (!prs.has(p.headRefName)) prs.set(p.headRefName, { ...p, checks: checksOf(p.statusCheckRollup) })
  } catch {}
  const packetCards: Card[] = await Promise.all(packets.map(async (p) => {
    // By branch first. By the packet's worktree path only when that worktree's branch is not another packet's:
    // a chief that reuses a finished builder's folder for a new packet must not give the old packet the new
    // builder (the same session showed on two cards).
    const otherPackets = (x: { branch: string }) => x.branch !== p.branch && packetBranches.has(branchKey(p.repo, x.branch))
    const w = wts.find((x) => x.branch === p.branch) ?? wts.find((x) => samePath(x.path, p.worktree) && !otherPackets(x))
    const reused = !w && wts.some((x) => samePath(x.path, p.worktree) && otherPackets(x))
    const ret = returns.find((r) => r.packet === p.id || stem(r.packet || "") === p.id) ?? returns.find((r) => p.notes && (stem(r.packet || "") === p.run || stem(r.file) === p.run) && (!r.branch || r.branch === p.branch)) ?? returns.find((r) => r.branch === p.branch)
    if (w) {
      const c: Card = { ...(await cardFor(w)), packet: p, ret, chief: chiefFor(p) }
      // Merged into main while the worktree still exists: done, the worktree can go.
      if (c.ahead === 0 && c.dirty === 0 && c.ret && (await ok("git", ["merge-base", "--is-ancestor", "HEAD", main], w.path))) { c.bucket = "merged"; c.reasons.push(c.session ? "returned · nothing left here · exit its session, then the worktree can go" : "merged into main · worktree can go") }
      // A squash merge leaves HEAD off main, so its merged PR says it instead, when the worktree still holds the
      // commit that was merged and nothing since. Questions left in the return were read before the merge: notes now.
      else if (c.pr?.state === "MERGED" && c.dirty === 0 && c.session?.status !== "busy" && c.session?.status !== "waiting" && (!c.pr.headRefOid || (await sh("git", ["rev-parse", "HEAD"], w.path)).trim() === c.pr.headRefOid)) {
        const q = c.ret?.open.length ?? 0
        c.bucket = "merged"
        c.reasons.push(`PR #${c.pr.number} merged${q ? ` · ${q} question${q > 1 ? "s" : ""} left in its return (e)` : ""} · ${c.session ? "exit its session, then the worktree can go" : "worktree can go"}`)
      }
      return c
    }
    const exists = (await sh("git", ["rev-parse", "--verify", "-q", `refs/heads/${p.branch}`], repo)).trim()
    const merged = !!exists && (await ok("git", ["merge-base", "--is-ancestor", p.branch, main], repo))
    const pr = prs.get(p.branch)
    const c: Card = { bucket: "notlaunched", repo: basename(repo), path: p.worktree, branch: p.branch, ahead: 0, dirty: 0, lastCommit: 0, pr, ret, reasons: [], packet: p, chief: chiefFor(p) }
    if (p.status === "merged" || p.status === "closed" || pr?.state === "MERGED" || (merged && exists && ret)) c.bucket = "merged"
    // Returned, and its branch and worktree are already gone: finished and cleaned up.
    else if (ret && !exists && reused) { c.bucket = "merged"; c.reasons.push("returned · branch removed · its worktree folder now holds another packet") }
    else if (ret && !exists && !(p.worktree && existsSync(p.worktree))) { c.bucket = "merged"; c.reasons.push("returned · branch and worktree already removed") }
    // Its branch has work but no worktree (removed, or never made here): launched, not "not launched".
    else if (exists && !merged) {
      const ahead = Number((await sh("git", ["rev-list", "--count", `${main}..${p.branch}`], repo)).trim() || 0)
      if (ahead) { c.ahead = ahead; c.bucket = "silent"; c.reasons.push(`branch has ${ahead} commit${ahead > 1 ? "s" : ""}, no worktree${pr ? "" : ", no PR"}`) }
    }
    return c
  }))
  const wtCards = await Promise.all(wts.filter((w) => !packets.some((p) => p.branch === w.branch)).map(cardFor))
  for (const c of packetCards) triage(c)
  for (const c of wtCards) triage(c)
  return [...packetCards, ...wtCards]

  async function cardFor(w: { path: string; branch: string }): Promise<Card> {
    const [ahead, dirty, last] = await Promise.all([
      sh("git", ["rev-list", "--count", `${main}..HEAD`], w.path),
      sh("git", ["status", "--porcelain"], w.path),
      sh("git", ["log", "-1", "--format=%ct"], w.path),
    ])
    const card: Card = {
      bucket: "quiet", repo: basename(repo), path: w.path, branch: w.branch,
      ahead: Number(ahead.trim() || 0), dirty: dirty.split("\n").filter(Boolean).length, lastCommit: Number(last.trim() || 0) * 1000,
      session: sessions.get(w.path), pr: prs.get(w.branch), reasons: [],
      ret: returns.find((r) => r.branch && r.branch === w.branch) ?? returns.find((r) => r.file.includes(basename(w.path))),
    }
    return card
  }
}

/** The chief's next action for a card, in one line. */
function nextMove(c: Card): { say: string; color: number } {
  const q = c.ret?.open.length ?? 0, d = c.ret?.decisions.length ?? 0
  const amber = 0xffb224, green = 0x62c073, blue = 0x52a8ff
  switch (c.bucket) {
    case "notlaunched": return { say: c.packet?.launch ? "launch it — press l twice" : "y shows its launch line to paste", color: 0x7cc4ff }
    case "merged": return { say: c.path && existsSync(c.path) ? "done — remove the worktree when its session is closed" : "done", color: green }
    case "working": return { say: "nothing — the builder is working", color: blue }
    case "silent": return { say: c.session ? "builder stopped without a return — ⏎ jump in" : c.path && existsSync(c.path) ? "builder isn't running — l (twice) restarts it in its worktree" : "work sits on the branch with no worktree — review it, open a PR or drop it", color: 0xff6166 }
    case "cleanup": return { say: "remove the worktree (nothing left in it)", color: 0x9aa3ae }
    case "ready": return { say: "merge it — o opens the PR (checks green)", color: green }
    case "goaldone": {
      const notes = (c.ret?.gaps.length ?? 0) + (c.ret?.decisions.length ?? 0) + (c.ret?.deviations.length ?? 0)
      const then = c.pr?.state === "OPEN" ? "merge (o opens the PR)" : "merge"
      if (q) return { say: `goal done — answer ${q} question${q > 1 ? "s" : ""} (e, ⏎ replies in the builder), then ${then}`, color: amber }
      return { say: `goal done — ${notes ? "skim its notes (e), " : ""}${c.pr?.state === "OPEN" ? "review the diff and merge (o opens the PR)" : "review the branch and open a PR"}`, color: green }
    }
  }
  if (c.session?.status === "waiting") return { say: "the builder is waiting on a prompt — ⏎ to answer it", color: amber }
  const left = c.ret?.left.length ?? 0
  if (left) return { say: `goal not met — ${left} thing${left > 1 ? "s" : ""} left (e); ⏎ to continue in the builder, or l relaunches it`, color: amber }
  if (q) return { say: `answer ${q} question${q > 1 ? "s" : ""} — ⏎ to reply in the builder, then merge`, color: amber }
  if (d) return { say: `check ${d} decision${d > 1 ? "s" : ""} it made alone, then merge (x when handled)`, color: amber }
  if (c.ret) return { say: "returned clean — review the diff and merge", color: green }
  if (c.pr?.checks === "fail") return { say: "PR checks failing — o opens the PR", color: amber }
  return { say: c.reasons[0] ?? "—", color: 0x9aa3ae }
}

/** "1 question · 4 open · 7 decisions · 3 deviations", nonzero parts only. */
function retCounts(r: Ret) {
  const p = (k: number, w: string, pl = w + "s") => k ? `${k} ${k > 1 ? pl : w}` : ""
  return [r.left.length ? `${r.left.length} left` : "", p(r.open.length, "question"), r.gaps.length ? `${r.gaps.length} open` : "", p(r.decisions.length, "decision"), p(r.deviations.length, "deviation")].filter(Boolean).join(" · ") || "clean"
}

function triage(c: Card) {
  const r = c.reasons
  if (c.bucket === "notlaunched") { r.push(c.packet?.launch ? "ready to launch · l launches it" : "no worktree yet · y shows its launch line"); return }
  if (c.bucket === "merged") { if (!r.length) r.push("merged · done"); return }
  if (c.bucket === "silent" && !(c.path && existsSync(c.path))) return // work on a branch with no worktree (set in scanRepo)
  if (c.packet && c.ret && !handled.has(c.ret.file)) {
    if (c.session?.status === "waiting") r.push(`builder waiting for ${c.session.waitingFor ?? "you"}`)
    const n = c.ret.left.length + c.ret.open.length + c.ret.gaps.length + c.ret.decisions.length + c.ret.deviations.length
    const left = c.ret.left.length, failing = c.pr?.state === "OPEN" && c.pr.checks === "fail"
    const prNote = c.pr?.state === "OPEN" ? ` · PR #${c.pr.number} ${failing ? "checks failing" : c.pr.checks === "pending" ? "checks running" : "green"}` : ""
    r.push(`${left ? "goal not met" : c.session?.status === "busy" ? "returned" : "goal done"} · ${n ? retCounts(c.ret) : "clean"}${prNote}`)
    // NEEDS YOU means the builder cannot go on without you: it waits on a prompt, its checks fail, or its return says
    // the goal was not met. A finished goal stays GOAL DONE even when the return asks the chief something: the
    // questions show as a count and in YOUR MOVE. Decisions and deviations are notes to read while reviewing.
    c.bucket = c.session?.status === "busy" ? "working" : c.session?.status === "waiting" || left || failing ? "needs" : "goaldone"
    return
  }
  // Returned and already handled (a chief read it): the goal is done even if the builder's session is still open.
  // Its work may sit in another repo (the return says where), so "no commits here" is not "not started".
  if (c.packet && c.ret && c.session?.status !== "waiting" && c.session?.status !== "busy" && !c.ahead && !c.dirty && c.pr?.state !== "OPEN") {
    c.bucket = "cleanup"
    r.push(c.session ? "returned · handled · exit its session, then the worktree can go" : "returned · handled · worktree can go")
    return
  }
  const returned = !!(c.packet && c.ret)
  if (c.session?.status === "waiting") r.push(`builder waiting for ${c.session.waitingFor ?? "you"}`)
  const live = c.ahead > 0 || c.dirty > 0 || c.pr?.state === "OPEN" || !!c.session
  if (c.ret && (!live || Date.now() - c.ret.at > RECENT_DAYS * 86400e3 || handled.has(c.ret.file))) c.ret = undefined
  if (c.ret?.open.length) r.push(`${c.ret.open.length} open question${c.ret.open.length > 1 ? "s" : ""}`)
  if (c.ret?.decisions.length) r.push(`${c.ret.decisions.length} unilateral decision${c.ret.decisions.length > 1 ? "s" : ""}`)
  if (c.ret?.deviations.length) r.push(`${c.ret.deviations.length} deviation${c.ret.deviations.length > 1 ? "s" : ""}`)
  const pr = c.pr
  let noVerdict = false
  if (pr?.state === "OPEN") {
    if (pr.checks === "fail") r.push("checks failing")
    const v = verdicts.find((f) => f.text.includes(`/pull/${pr.number}`) || f.text.includes(c.branch))
    // No review on record is a note, not a block: GitHub won't let the author review their own PR, and a chief's
    // in-session review leaves nothing GitHub can see. It reads on the READY card; a review file still clears it.
    if (!pr.reviewDecision && !v) noVerdict = true
    else if (v && Date.parse(pr.updatedAt) > v.at + 60e3) r.push("pushed after verdict — re-check")
    if (pr.baseRefName && !/^(main|master)$/.test(pr.baseRefName)) r.push(`stacked on ${pr.baseRefName}`)
  }
  const quietH = (Date.now() - c.lastCommit) / 3600e3
  if (c.session?.status === "waiting") c.bucket = "needs"
  else if (c.session?.status === "busy") c.bucket = "working"
  else if (r.length) c.bucket = "needs"
  else if (pr?.state === "OPEN" && pr.checks !== "fail" && !pr.isDraft) { c.bucket = "ready"; r.push((pr.checks === "pending" ? "checks running" : "green · your merge") + (noVerdict ? " · no review on record" : "")) }
  else if (pr && pr.state !== "OPEN") { c.bucket = "cleanup"; r.push(`PR ${pr.state.toLowerCase()} · remove worktree`) }
  else if (c.packet && !c.ahead && !c.dirty && !c.session && !c.ret) { c.bucket = "silent"; r.push("launched, but the builder isn't running") }
  else if (!c.ahead && !c.dirty && !c.session) { c.bucket = "cleanup"; r.push("nothing ahead · remove worktree") }
  else if (!c.session && !c.ret && quietH > SILENT_H) { c.bucket = "silent"; r.push(`no session, no return · ${ago(c.lastCommit)}`) }
  if (c.bucket === "working" && r.length === 0) r.push(c.session!.status)
  if (c.packet && c.bucket === "quiet") {
    if (c.session && returned) r.push(`returned · handled · session still ${c.session.status}`)
    else if (c.session) r.push(`started · ${c.session.status}${c.session.since ? " for " + ago(c.session.since).replace(" ago", "") : ""} · no return yet`)
    else { c.bucket = "silent"; r.push(`builder closed without a return · last commit ${ago(c.lastCommit)}`) }
  }
}

// Same folder, however the path is spelled (case on a case-insensitive disk, symlinks): compare the files themselves.
const samePath = (a: string, b: string) => {
  if (!a || !b) return false
  if (a === b) return true
  try { const x = statSync(a), y = statSync(b); return x.ino === y.ino && x.dev === y.dev } catch { return false }
}
const ORDER = ["needs", "working", "goaldone", "ready", "silent", "notlaunched", "quiet", "cleanup", "merged"] as const
const B: Record<string, { word: string; color: number; glyph: string }> = {
  needs: { word: "NEEDS YOU", color: 0xffb224, glyph: "◆" },
  working: { word: "WORKING", color: 0x52a8ff, glyph: "●" },
  goaldone: { word: "GOAL DONE", color: 0x62c073, glyph: "✓" },
  ready: { word: "READY", color: 0x62c073, glyph: "✓" },
  silent: { word: "SILENT", color: 0xff6166, glyph: "◌" },
  cleanup: { word: "CLEAN UP", color: 0x7a8490, glyph: "⌫" },
  quiet: { word: "IN FLIGHT", color: 0x9aa3ae, glyph: "○" },
  notlaunched: { word: "NOT LAUNCHED", color: 0x7cc4ff, glyph: "◌" },
  merged: { word: "MERGED", color: 0x62c073, glyph: "✓" },
}

const state = { all: false, cards: [] as Card[], orphans: [] as Ret[], cursor: 0, offset: 0, loading: true, scanned: 0, repos: [] as string[], flash: "", keys: false, hit: [] as { y: number; i: number }[] }

async function scan() {
  const repos = await discoverRepos()
  const sessions = liveSessions()
  const returns = loadReturns()
  loadHandled()
  loadVerdicts()
  const packets = await loadPackets()
  const pRepos = [...new Set(packets.map((p) => p.repo))]
  const cards = (await Promise.all([
    ...pRepos.map((r) => scanRepo(r, sessions, returns, packets.filter((p) => p.repo === r))),
    ...(CHIEF_OF ? [] : repos.filter((r) => !pRepos.includes(r)).map((r) => scanRepo(r, sessions, returns))),
  ])).flat()
  const used = new Set(cards.map((c) => c.ret?.file))
  // A return is superseded when a newer return exists for the same branch (the chief already answered it).
  const newest = new Map<string, string>()
  for (const r of returns) if (r.branch && !newest.has(r.branch)) newest.set(r.branch, r.file) // returns are newest-first
  // A return that names a loaded packet belongs to that packet's card; one whose packet isn't loaded (too old, not
  // a builder packet, another chief's) still surfaces here when it has open items.
  const claimed = (r: Ret) => !!r.packet && packets.some((p) => p.id === r.packet || stem(r.packet) === p.run)
  // On one chief's board, an unclaimed return shows only if that chief read or wrote it.
  const chiefSaw = CHIEF ? touchedFiles(CHIEF.transcript) : undefined
  state.orphans = returns.filter((r) => !claimed(r) && !(CHIEF_OF && (r.packet || !chiefSaw?.has(basename(r.file)))) && !used.has(r.file) && !handled.has(r.file) && (!r.branch || newest.get(r.branch) === r.file) && (r.open.length || r.decisions.length) && Date.now() - r.at < RECENT_DAYS * 86400e3).slice(0, 20)
  state.cards = cards.sort((a, b) => Number(!!b.packet) - Number(!!a.packet) || ORDER.indexOf(a.bucket) - ORDER.indexOf(b.bucket) || (a.packet?.id ?? "").localeCompare(b.packet?.id ?? "") || b.lastCommit - a.lastCommit)
  state.repos = [...new Set([...pRepos, ...repos])]
  state.loading = false
  state.scanned = Date.now()
  app.redraw()
}

// Items = cards then orphan returns, one list for the cursor.
type Item = { kind: "card"; card: Card } | { kind: "ret"; ret: Ret }
// With packets, show only the chief's packets; a toggles every other worktree and orphan return.
// A run is finished when every packet in it is merged and its worktrees are gone: it leaves the board.
const runDone = (run: string) => state.cards.filter((c) => c.packet?.run === run).every((c) => c.bucket === "merged" && !(c.path && existsSync(c.path)))
/** A card's name: the builder's Claude session name while one runs in the worktree, else the packet's title, else the branch. */
const cardName = (c: Card) => c.session?.name || c.packet?.title || c.branch
const liveCard = (c: Card) => !!c.packet && !runDone(c.packet.run)
// A worktree with no packet still shows in packet mode when it needs you, is ready to merge or has a builder
// working: packets must not hide those signals. One chief's board (--chief-of) shows only its packets.
const shown = (c: Card) => liveCard(c) || (!c.packet && !CHIEF_OF && (c.bucket === "needs" || c.bucket === "ready" || c.bucket === "working"))
const packetMode = () => PACKETS_CONFIGURED.length > 0 && !state.all
const items = (): Item[] => packetMode() ? [...state.cards.filter(shown).map((card) => ({ kind: "card" as const, card })), ...state.orphans.map((ret) => ({ kind: "ret" as const, ret }))]
  : [...state.cards.map((card) => ({ kind: "card" as const, card })), ...state.orphans.map((ret) => ({ kind: "ret" as const, ret }))]

function ago(ms: number) {
  if (!ms) return "never"
  const s = Math.max(0, (Date.now() - ms) / 1000)
  if (s < 60) return `${Math.floor(s)}s ago`
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86400)}d ago`
}

// ── drawing ──────────────────────────────────────────────────────────────────────────────
const C = { bg: 0x0b0d10, card: 0x14171c, sel: 0x1c2633, panel: 0x101318, text: 0xeceff4, sub: 0x9aa3ae, faint: 0x5b6470, rule: 0x232830, accent: 0x7cc4ff }

function view(frame: Frame) {
  const W = frame.rect.columns
  const s = (fg: number, bg: number = C.bg, extra: object = {}) => frame.styles.style({ fg: hex(fg), bg: hex(bg), ...extra })
  paint(frame, frame.rect, s(C.text))
  const chiefs = CHIEF ? [] : packetMode() ? [...new Map(state.cards.filter((c) => liveCard(c) && c.packet?.chief).map((c) => [c.packet!.chief, c])).values()] : []
  const one = CHIEF ? liveStatus(CHIEF) : undefined
  const [head, chiefR, rule, main, foot] = split(frame.rect, "rows", [1, chiefs.length || one || chiefNote ? 1 : 0, 1, -1, 1])
  if (one && CHIEF) {
    const col = one.status !== "not running" ? sessionColor(CHIEF.sessionId) ?? C.text : C.faint
    let cx = text(frame, 1, chiefR.y, " CHIEF ", s(C.bg, C.sub, { bold: true })) + 1
    cx = text(frame, cx, chiefR.y, "● " + (one.name || "this pane's session"), s(col, C.bg, { bold: true })) + 1
    const st = one.status === "busy" ? "working" : one.status
    const n = state.cards.filter(liveCard).length
    cx = text(frame, cx, chiefR.y, `· ${st}${one.since && one.status !== "not running" ? " " + ago(one.since).replace(" ago", "") : ""} · ${n} builder${n === 1 ? "" : "s"}${chiefNote ? " · " + chiefNote : ""}`, s(C.faint)) + 3
    if (one.status !== "not running") text(frame, Math.max(cx, W - 16), chiefR.y, "c jump to chief", s(C.faint))
  } else if (!chiefs.length && chiefNote) {
    text(frame, 1, chiefR.y, chiefNote, s(C.faint))
  }
  if (chiefs.length) {
    let cx = text(frame, 1, chiefR.y, " CHIEF ", s(C.bg, C.sub, { bold: true })) + 1
    for (const c of chiefs) {
      const col = c.chief ? sessionColor(c.chief.sessionId) ?? C.text : C.faint
      cx = text(frame, cx, chiefR.y, "● ", s(col, C.bg, { bold: true }))
      cx = text(frame, cx, chiefR.y, c.packet!.chief, s(col, C.bg, { bold: true })) + 1
      const st = c.chief ? `${c.chief.status === "busy" ? "working" : c.chief.status}${c.chief.since ? " " + ago(c.chief.since).replace(" ago", "") : ""}` : "not running"
      cx = text(frame, cx, chiefR.y, `· ${st} · ${c.repo}/${c.packet!.run}`, s(C.faint)) + 3
    }
    text(frame, Math.max(cx, W - 16), chiefR.y, "c jump to chief", s(C.faint))
  }
  const wide = W >= 110
  const [list, , detail] = wide ? split(main, "columns", [-3, 1, -2]) : split(main, "rows", [-3, 0, -2])

  // Header pills.
  let x = text(frame, 1, head.y, " BUILDERS ", s(C.bg, 0xffb224, { bold: true })) + 2
  for (const k of ORDER) {
    const n = state.cards.filter((c) => c.bucket === k && (!packetMode() || shown(c))).length
    if (n) x = text(frame, x, head.y, ` ${B[k]!.glyph} ${n} ${B[k]!.word.toLowerCase()} `, s(B[k]!.color, C.card, { bold: k === "needs" })) + 1
  }
  if (state.orphans.length) x = text(frame, x, head.y, ` ✉ ${state.orphans.length} returns w/ open items `, s(C.accent, C.card)) + 1
  const right = state.loading ? "scanning…" : `${state.repos.length} repos · ${ago(state.scanned)}`
  text(frame, Math.max(x + 1, W - right.length - 1), head.y, right, s(C.faint))
  text(frame, 0, rule.y, "─".repeat(W), s(C.rule))

  // The launch-command view lets go of the mouse, so a plain drag selects the command in the terminal.
  frame.mouse = !cmdView
  if (cmdView) {
    const v = cmdView
    paint(frame, main, s(C.text, C.panel))
    let y = main.y
    const bottom = main.y + main.rows
    text(frame, main.x + 2, y++, truncate(v.title, main.columns - 4), s(C.accent, C.panel, { bold: true }))
    for (const m of v.meta) if (y < bottom) text(frame, main.x + 2, y++, truncate(m, main.columns - 4), s(C.sub, C.panel))
    const w = Math.max(16, main.columns - 6)
    v.items.forEach((it, i) => {
      const sel = i === v.sel
      y++
      if (y >= bottom) return
      const badge = v.copied === i ? (v.copyOk ? " ✓ copied " : " no clipboard tool: drag to select ") : ""
      const head = `${sel ? "▶" : " "} ${v.items.length > 1 ? `${i + 1} · ` : ""}${it.head}`
      text(frame, main.x + 1, y, truncate(head, main.columns - badge.length - 3), s(sel ? C.accent : C.sub, C.panel, { bold: sel }))
      if (badge) text(frame, main.x + main.columns - badge.length - 1, y, badge, s(C.bg, v.copyOk ? 0x46a758 : 0xffb224, { bold: true }))
      y++
      // The command, wrapped so a drag-selected copy still pastes as one command; nothing else on its rows.
      for (const l of shellWrap(it.cmd, w)) if (y < bottom) text(frame, main.x + 3, y++, l, s(sel ? C.text : C.sub, C.panel))
    })
    if (y + 1 < bottom) text(frame, main.x + 2, y + 1, "Drag to select works here too: the lines paste back as one command.", s(C.faint, C.panel))
    text(frame, 1, foot.y, truncate(`⏎ copy${v.items.length > 1 ? " · ↑↓ pick" : ""} · drag selects · esc back`, W - 2), s(C.faint))
    return
  }
  if (reader) {
    paint(frame, main, s(C.text, C.panel))
    text(frame, main.x + 2, main.y, reader.title, s(C.accent, C.panel, { bold: true }))
    const w = main.columns - 4
    reader.lines = reader.mode === "overview" ? reader.overview!.map((l) => readerLine(frame, l, w)) : rawLines(frame, reader.meta, reader.body, w)
    // A wider pane lays the file out in fewer rows: keep the last ones in view.
    reader.offset = Math.min(reader.offset, Math.max(0, reader.lines.length - 5))
    drawLines(frame, { x: main.x + 2, y: main.y + 2, columns: w, rows: main.rows - 2 }, reader.lines, reader.offset)
    const toggle = reader.overview ? (reader.mode === "overview" ? "r = raw file  " : "r = overview  ") : ""
    text(frame, 1, foot.y, `↑↓ / space scroll  ${toggle}esc back   ${reader.offset + 1}/${reader.lines.length}`, s(C.faint))
    return
  }

  // List.
  const all = items()
  if (state.cursor >= all.length) state.cursor = Math.max(0, all.length - 1)
  const CARD = 3
  const fit = Math.max(1, Math.floor(list.rows / CARD))
  if (state.cursor < state.offset) state.offset = state.cursor
  if (state.cursor >= state.offset + fit) state.offset = state.cursor - fit + 1
  state.hit = []
  for (let i = state.offset; i < all.length && i < state.offset + fit; i++) {
    const it = all[i]!
    const y = list.y + (i - state.offset) * CARD
    const sel = i === state.cursor
    const bg = sel ? C.sel : C.card
    const lw = list.columns - 1
    paint(frame, { x: list.x + 1, y, columns: lw, rows: 2 }, s(C.text, bg))
    if (it.kind === "card") {
      const c = it.card, b = B[c.bucket]!
      text(frame, list.x + 1, y, "▌", s(b.color, bg)); text(frame, list.x + 1, y + 1, "▌", s(b.color, bg))
      let cx = text(frame, list.x + 3, y, ` ${b.glyph} ${b.word} `, s(c.bucket === "needs" ? C.bg : b.color, c.bucket === "needs" ? b.color : bg, { bold: true })) + 1
      const tag = `${c.ahead}↑${c.dirty ? ` ${c.dirty}✎` : ""}${c.pr ? ` #${c.pr.number}` : ""}`
      const col = c.session?.sessionId ? sessionColor(c.session.sessionId) : undefined
      if (col) cx = text(frame, cx, y, "● ", s(col, bg, { bold: true }))
      cx = text(frame, cx, y, truncate(cardName(c), Math.max(6, lw - cx - tag.length - 4)), s(col ?? C.text, bg, { bold: true })) + 2
      text(frame, list.x + lw - tag.length - 1, y, tag, s(C.sub, bg))
      const why = c.reasons.join(" · ")
      cx = text(frame, list.x + 5, y + 1, truncate(c.packet ? `${c.repo}/${c.packet.run}` : c.repo, 22), s(C.faint, bg)) + 2
      text(frame, cx, y + 1, truncate(why || ago(c.lastCommit), lw - cx - 1), s(c.bucket === "needs" ? 0xffcf70 : C.sub, bg, { italic: true }))
    } else {
      const r = it.ret
      text(frame, list.x + 1, y, "▌", s(C.accent, bg)); text(frame, list.x + 1, y + 1, "▌", s(C.accent, bg))
      const cx = text(frame, list.x + 3, y, " ✉ RETURN ", s(C.accent, bg, { bold: true })) + 1
      text(frame, cx, y, truncate(r.title, lw - cx - 10), s(C.text, bg, { bold: true }))
      text(frame, list.x + lw - 9, y, ago(r.at).padStart(8), s(C.faint, bg))
      const why = retCounts(r)
      text(frame, list.x + 5, y + 1, truncate(`${r.repo || "—"}  ${why}`, lw - 6), s(0xffcf70, bg, { italic: true }))
    }
    if (sel) text(frame, list.x + lw - 0, y, "◂", s(C.accent, bg, { bold: true }))
    state.hit.push({ y, i }, { y: y + 1, i })
  }
  if (!all.length) text(frame, list.x + 3, list.y + 1, state.loading ? "Scanning packets, worktrees and returns…" : packetMode() ? "No run in progress. Finished runs leave the board once their worktrees are removed. a = clean-up view." : "No builder worktrees or open returns found.", s(C.sub))
  if (all.length > fit) text(frame, list.x + list.columns - 16, list.y + list.rows - 1, ` ${state.offset + 1}–${Math.min(all.length, state.offset + fit)} of ${all.length} `, s(C.faint, C.card))

  // Detail panel: everything the chief would open files to find.
  if (detail.rows > 2 && detail.columns > 20) {
    paint(frame, detail, s(C.text, C.panel))
    const d = { x: detail.x + 2, y: detail.y + 1, w: detail.columns - 4 }
    let y = d.y
    const line = (label: string, value: string, col = C.text) => {
      if (y >= detail.y + detail.rows - 1) return
      text(frame, d.x, y, label.padEnd(9), s(C.faint, C.panel))
      text(frame, d.x + 9, y++, truncate(value, d.w - 9), s(col, C.panel))
    }
    const list2 = (title: string, rows: string[], col: number) => {
      if (!rows.length || y >= detail.y + detail.rows - 2) return
      y++
      text(frame, d.x, y++, title.toUpperCase(), s(col, C.panel, { bold: true }))
      for (const r of rows) {
        if (y >= detail.y + detail.rows - 1) break
        text(frame, d.x, y++, truncate(`• ${r}`, d.w), s(C.text, C.panel))
      }
    }
    const it = all[state.cursor]
    if (it?.kind === "card") {
      const c = it.card
      text(frame, d.x, y++, truncate(cardName(c), d.w), s(C.text, C.panel, { bold: true }))
      const mv = nextMove(c)
      const mx = text(frame, d.x, y, " YOUR MOVE ", s(C.bg, mv.color, { bold: true })) + 1
      text(frame, mx, y++, truncate(mv.say, d.w - (mx - d.x)), s(mv.color, C.panel, { bold: true }))
      y++
      if (c.packet?.about) line("About", c.packet.about)
      if (c.packet) line("Packet", c.session?.name ? `${c.packet.id} · ${c.packet.title}` : c.packet.id, C.sub)
      line("Branch", c.branch, C.sub)
      line("Repo", c.repo)
      const sess = c.session
      const builder = sess
        ? `${sess.name || `claude pid ${sess.pid}`} · ${sess.status === "busy" ? "working" : sess.status}${sess.since ? " " + ago(sess.since).replace(" ago", "") : ""}`
        : c.bucket === "notlaunched" ? "not started" : "closed"
      line("Builder", builder, sess ? 0x52a8ff : C.faint)
      const r = c.ret
      const n = (k: number, w: string) => `${k} ${w}${k === 1 ? "" : "s"}`
      line("Return", r ? `returned ${ago(r.at)} · ${retCounts(r)} · e to read` : "none yet", r ? C.text : C.faint)
      // Commits only when they need attention: uncommitted work, or commits with nobody reporting on them.
      if (c.dirty || (c.ahead && !c.ret && !c.session)) line("Commits", `${c.ahead} ahead of main · ${c.dirty} uncommitted · last ${ago(c.lastCommit)}`, 0xffcf70)
      if (c.pr) line("PR", `#${c.pr.number} ${c.pr.state.toLowerCase()}${c.pr.isDraft ? " draft" : ""} · checks ${c.pr.checks} · review ${c.pr.reviewDecision?.toLowerCase() || "none"} · base ${c.pr.baseRefName}`)
      list2("Left to do", c.ret?.left ?? [], 0xff6166)
      list2("Open questions", c.ret?.open ?? [], 0xffb224)
      list2("Open (known gaps)", c.ret?.gaps ?? [], 0xffcf70)
      list2("Unilateral decisions", c.ret?.decisions ?? [], 0xffcf70)
      list2("Deviations", c.ret?.deviations ?? [], C.sub)
    } else if (it?.kind === "ret") {
      const r = it.ret
      text(frame, d.x, y++, truncate(r.title, d.w), s(C.text, C.panel, { bold: true }))
      y++
      line("repo", r.repo || "—")
      line("branch", r.branch || "—")
      line("file", basename(r.file), C.sub)
      line("returned", ago(r.at))
      list2("Left to do", r.left, 0xff6166)
      list2("Open questions", r.open, 0xffb224)
      list2("Open (known gaps)", r.gaps, 0xffcf70)
      list2("Unilateral decisions", r.decisions, 0xffcf70)
      list2("Deviations", r.deviations, C.sub)
    }
  }

  if (state.keys) {
    // Key overlay: every key, then what each card state means; long lines wrap; any key closes it.
    const bw = Math.min(main.columns - 4, 76)
    const rows: { k: string; t: string; col: number; head?: boolean }[] = []
    const add = (title: string, list: [string, string][], col: (k: string) => number) => {
      rows.push({ k: title, t: "", col: C.accent, head: true })
      for (const [k, what] of list) wrapWords(what, Math.max(10, bw - 18)).forEach((l, i) => rows.push({ k: i ? "" : k, t: l, col: col(k) }))
      rows.push({ k: "", t: "", col: C.text })
    }
    add("KEYS", KEYS, () => C.accent)
    add("CARDS", CARD_HELP, (k) => Object.values(B).find((b) => k.endsWith(b.word))?.color ?? C.accent)
    const box = { x: main.x + 2, y: main.y + 1, columns: bw, rows: Math.min(main.rows - 2, rows.length + 2) }
    paint(frame, box, s(C.text, C.sel))
    const fit = box.rows - 2, more = rows.length > fit
    keysOff = Math.min(keysOff, Math.max(0, rows.length - fit))
    rows.slice(keysOff, keysOff + fit).forEach((r, i) => {
      const y = box.y + 1 + i
      text(frame, box.x + 2, y, r.k.padEnd(14), s(r.col, C.sel, { bold: true }))
      if (!r.head) text(frame, box.x + 16, y, truncate(r.t, box.columns - 18), s(C.text, C.sel))
    })
    text(frame, 1, foot.y, more ? `↑↓ scroll (${keysOff + 1}–${Math.min(rows.length, keysOff + fit)} of ${rows.length}) · any other key closes` : "any key closes", s(C.faint))
    return
  }
  const help = footerKeys(all[state.cursor])
  text(frame, 1, foot.y, help, s(C.faint))
  if (state.flash) text(frame, Math.max(help.length + 3, W - state.flash.length - 1), foot.y, truncate(state.flash, W - help.length - 4), s(C.accent, C.bg, { bold: true }))
}

let keysOff = 0

const CARD_HELP: [string, string][] = [
  ["◆ NEEDS YOU", "the builder asks you something: a question in its return, a prompt it is waiting on, or failing checks"],
  ["● WORKING", "the builder's session is running; nothing to do"],
  ["✓ GOAL DONE", "returned with no questions: skim its notes (e), review the diff and merge (o)"],
  ["✓ READY", "PR open and green, no return: your merge (\"no review on record\" is only a note)"],
  ["◌ SILENT", "work but no running builder and no return: restart it (l) or review the branch"],
  ["◌ NOT LAUNCHED", "packet written, no worktree yet: l launches it"],
  ["✓ MERGED", "done; close-run cleans up its worktree and branch"],
]

const KEYS: [string, string][] = [
  ["↑↓ / click", "select a card"],
  ["⏎", "jump to the builder's pane"],
  ["c", "jump to the chief's pane"],
  ["l", "launch the packet in a new tab (press twice)"],
  ["y", "show the command that starts the packet's builder (the line its chief printed) and copy it; in it ⏎ copies, and a drag selects"],
  ["p", "packet overview (r inside it shows the raw file)"],
  ["e", "read the return"],
  ["x", "mark the return handled (again to reopen)"],
  ["o", "open the PR"],
  ["a", "clean-up view: every worktree on the machine"],
  ["r", "refresh now (the board refreshes every 30 s anyway)"],
  ["v", "move this board: right → below → left → above → tab (remembered)"],
  ["q", "close this board"],
]

/** Only the keys that make sense for the selected card, always ending with "? keys". */
function footerKeys(it?: Item): string {
  const k: string[] = []
  if (it?.kind === "ret") k.push("e return", "x handled")
  else if (it?.kind === "card") {
    const c = it.card
    if (c.bucket === "notlaunched") { if (c.packet?.launch) k.push("l launch"); if (c.packet) k.push("y command", "p packet") }
    else if (c.bucket === "merged") { if (c.packet) k.push("p packet", "y command"); if (c.ret) k.push("e return") }
    else {
      if (c.ret) k.push("e return", "x handled")
      if (c.session) k.push("⏎ builder")
      if (c.pr) k.push("o PR")
      if (c.packet && !c.ret) k.push("p packet")
      if (c.packet) k.push("y command")
    }
  }
  if (state.all) k.push("a leave clean-up view")
  k.push("? keys")
  return k.join(" · ")
}

async function act(kind: "jump" | "pr" | "ret") {
  const it = items()[state.cursor]
  if (!it) return
  if (kind === "ret") {
    const f = it.kind === "ret" ? it.ret.file : it.card.ret?.file
    if (!f) return flash("no return yet — the builder writes one when it finishes")
    return openReader(f)
  }
  if (it.kind !== "card") return flash("returns have no session or PR here")
  const c = it.card
  if (kind === "pr") {
    if (!c.pr) return flash("no PR for this branch")
    await sh("rex", ["open", c.pr.url]); return flash(`opened PR #${c.pr.number}`)
  }
  // jump: find the pane whose program is this worktree's Claude process, then make every Rex app show it.
  if (!c.session) return flash("no live session in this worktree")
  const sessions = JSON.parse((await sh("rex", ["ls", "--json"])) || '{"sessions":[]}').sessions as { session_id: string }[]
  for (const s of sessions) {
    const blocks = JSON.parse((await sh("rex", ["block", "ls", "-s", s.session_id, "--json"])) || '{"blocks":[]}').blocks as { block_id: string; window_id: string }[]
    for (const b of blocks ?? []) {
      const st = await sh("rex", ["block", "call", "-s", s.session_id, "-b", b.block_id, "program_status"])
      if (!new RegExp(`"pid":${c.session.pid}[,}]`).test(st)) continue
      const { clients } = JSON.parse((await sh("rex", ["client", "ls", "--json"])) || '{"clients":[]}') as { clients: { client_id: string; info?: { kind?: string } }[] }
      await Promise.all(clients.filter((x) => x.info?.kind === "app").map((x) => sh("rex", ["-C", x.client_id, "do", "session.select", `session_id=${s.session_id}`, `window_id=${b.window_id}`])))
      await sh("rex", ["focus", "-s", s.session_id, b.block_id])
      return flash(`→ ${c.packet?.id ?? c.branch}`)
    }
  }
  flash("builder's pane not found in Rex")
}
function flash(m: string) { state.flash = m; app.redraw() }

// In-board reader for packet and return files (esc closes).
// `lines` is what the last draw laid out: the overview, or the file (its frontmatter line, then its markdown).
let reader: null | { title: string; meta?: string; body: string; overview?: RLine[]; mode: "overview" | "raw"; lines: Line[]; offset: number } = null
type RLine = { t: string; kind: "h" | "meta" | "bullet" | "text" | "blank" | "rule" }
function wrapWords(t: string, w: number, indent = ""): string[] {
  const out: string[] = []
  let line = ""
  for (const word of t.split(/\s+/)) {
    if (line && (line + " " + word).length > w) { out.push(line); line = indent + word } else line = line ? line + " " + word : word
  }
  if (line) out.push(line)
  return out.length ? out : [""]
}
const readerWidth = () => Math.max(40, Math.min(110, (process.stdout.columns ?? 100) - 6))

/** A style on the reader's panel: the board's own text and panel colors where `i` names none. */
const onPanel = (frame: Frame, i: StyleInput = {}) => frame.styles.style({ ...i, fg: i.fg ?? hex(C.text), bg: i.bg ?? hex(C.panel) })
const headColor = (t: string) => (/QUESTION/.test(t) ? 0xffb224 : /DECISION/.test(t) ? 0xffcf70 : C.accent)

/** One overview or frontmatter row, cut at `w` columns. */
function readerLine(frame: Frame, l: RLine, w: number): Line {
  if (l.kind === "rule") return [{ text: "─".repeat(Math.max(0, w)), style: onPanel(frame, { fg: hex(C.rule) }) }]
  const col = l.kind === "h" ? headColor(l.t) : l.kind === "meta" ? C.sub : C.text
  return [{ text: truncate(l.t, w), style: onPanel(frame, { fg: hex(col), bold: l.kind === "h" }) }]
}

let md: undefined | ReturnType<typeof createMarkdown>
/** A file as the raw reader shows it: the frontmatter line and a rule, then the body as rendered markdown. */
function rawLines(frame: Frame, meta: string | undefined, body: string, w: number): Line[] {
  const W = Math.min(readerWidth(), w)
  const head: RLine[] = meta === undefined ? [] : [...wrapWords(meta, W).map((t) => ({ t, kind: "meta" as const })), { t: "", kind: "rule" }, { t: "", kind: "blank" }]
  const heading = { fg: hex(C.accent), bold: true }
  // tui writes plain text as style 0, the terminal's own colors, which would punch holes in the panel: 0 stays 0
  // while it lays out (it tells quotes by it) and gets the panel's colors here.
  md ??= createMarkdown({ ...frame.styles, style: (i) => frame.styles.style(i) && onPanel(frame, i) },
    { ...frame.theme, heading, primary: heading, code: { fg: hex(0xffcf70) }, link: { fg: hex(C.accent), underline: true }, muted: { fg: hex(C.sub) } })
  const headId = onPanel(frame, heading)
  return [...head.map((l) => readerLine(frame, l, w)), ...md.lines(body, W).map((line) => {
    // Headings keep their colors by meaning: questions and decisions stand out.
    const h = line.length > 0 && line.every((x) => x.style === headId) ? headColor(line.map((x) => x.text).join("").toUpperCase()) : C.accent
    return line.map((x) => (x.style && h === C.accent ? x : { text: x.text, style: onPanel(frame, h === C.accent ? {} : { fg: hex(h), bold: true }) }))
  })]
}

/** p: a packet overview built from the packet's own sections (no AI). Falls back to the raw reader when the sections are missing. */
function openPacket(file: string) {
  const raw = readFileSync(file, "utf8")
  const W = readerWidth()
  const why = sectionText(raw, /^why\b/i)
  const build = sectionItems(raw, /^what to build/i, true)
  const files = sectionText(raw, /^files\b/i)
  const done = sectionItems(raw, /^done when/i, false)
  openReader(file)
  if (!why.length && !build.length && !done.length) return
  const lines: RLine[] = []
  const title = raw.match(/^# (.*)$/m)?.[1] ?? basename(file, ".md")
  for (const l of wrapWords(plain(title), W)) lines.push({ t: l, kind: "h" })
  const head = (t: string) => { lines.push({ t: "", kind: "blank" }); lines.push({ t, kind: "h" }) }
  const bullets = (rows: string[]) => { for (const r of rows) wrapWords(plain(r), W - 4, "    ").forEach((x, k) => lines.push({ t: (k ? "" : "  • ") + x, kind: "bullet" })) }
  if (why.length) {
    head("WHY")
    const para = why.join("\n").split(/\n\s*\n/)[0]!
    for (const l of wrapWords(plain(para), W)) lines.push({ t: l, kind: "text" })
  }
  if (build.length) { head("WHAT IT BUILDS"); bullets(build.map((b) => b.match(/^\*\*(.+?)\*\*/)?.[1]?.replace(/[:.]\s*$/, "") ?? firstSentence(b))) }
  if (files.length) { head("FILES IT MAY TOUCH"); for (const l of wrapWords(plain(files.join(" ")), W)) lines.push({ t: l, kind: "text" }) }
  if (done.length) { head("HOW IT'S CHECKED"); bullets(done) }
  lines.push({ t: "", kind: "blank" })
  lines.push({ t: "r = raw file", kind: "meta" })
  reader = { ...reader!, overview: lines, mode: "overview" }
  app.redraw()
}

function openReader(file: string) {
  const raw = readFileSync(file, "utf8")
  const fm = raw.match(/^---\n([\s\S]*?)\n---\n?/)
  let meta: string | undefined
  if (fm) {
    // Frontmatter: only the fields a chief needs, on two compact lines.
    const get = (k: string) => fm[1]!.match(new RegExp(`^${k}:\\s*(.*)$`, "m"))?.[1]?.trim() ?? ""
    meta = [["packet", get("packet")], ["branch", get("branch")], ["returned", get("returned_at")], ["commits", get("commits").replace(/[[\]]/g, "")], ["launch", get("launch") ? "yes" : ""]]
      .filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join("   ·   ")
  }
  reader = { title: basename(file), meta, body: raw.slice(fm?.[0].length ?? 0), mode: "raw", lines: [], offset: 0 }
  app.redraw()
}

async function jumpPid(pid: number, label: string) {
  const sessions = JSON.parse((await sh("rex", ["ls", "--json"])) || '{"sessions":[]}').sessions as { session_id: string }[]
  for (const s of sessions) {
    const blocks = JSON.parse((await sh("rex", ["block", "ls", "-s", s.session_id, "--json"])) || '{"blocks":[]}').blocks as { block_id: string; window_id: string }[]
    for (const b of blocks ?? []) {
      const st = await sh("rex", ["block", "call", "-s", s.session_id, "-b", b.block_id, "program_status"])
      if (!new RegExp(`"pid":${pid}[,}]`).test(st)) continue
      const { clients } = JSON.parse((await sh("rex", ["client", "ls", "--json"])) || '{"clients":[]}') as { clients: { client_id: string; info?: { kind?: string } }[] }
      await Promise.all(clients.filter((x) => x.info?.kind === "app").map((x) => sh("rex", ["-C", x.client_id, "do", "session.select", `session_id=${s.session_id}`, `window_id=${b.window_id}`])))
      await sh("rex", ["focus", "-s", s.session_id, b.block_id])
      return flash(`→ ${label}`)
    }
  }
  flash(`${label}: pane not found in Rex`)
}
async function jumpChief() {
  const it = items()[state.cursor]
  const c = it?.kind === "card" ? it.card : state.cards.find((x) => x.chief)
  if (!c?.chief) return flash(c?.packet?.chief ? `chief "${c.packet.chief}" is not running` : "no chief for this card")
  await jumpPid(c.chief.pid, `chief ${c.packet!.chief}`)
}

/** Put text on the clipboard (macOS, Wayland or X). */
function copyText(t: string): boolean {
  for (const [cmd, args] of [["pbcopy", []], ["/usr/bin/pbcopy", []], ["wl-copy", []], ["xclip", ["-selection", "clipboard"]]] as [string, string[]][]) {
    try { execFileSync(cmd, args, { input: t, stdio: ["pipe", "ignore", "ignore"], timeout: 5000 }); return true } catch {}
  }
  return false
}
const shq = (p: string) => (/^[\w@%+=:,./~-]+$/.test(p) ? p : `'${p.replace(/'/g, `'\\''`)}'`)

/** y: the command that starts the selected packet's builder, launched or not. The line its chief printed in
 *  chat (found in the chief's transcript), else the packet's own `launch:` line run from its repo. When the
 *  worktree already exists, also the part after it, run from inside the worktree. The one that works now is
 *  copied to the clipboard. */
function showLaunch() {
  const it = items()[state.cursor]
  const c = it?.kind === "card" ? it.card : undefined
  const p = c?.packet
  if (!c || !p) return flash("pick a packet card")
  const printed = printedLaunchLine(p.file)
  const full = printed?.line || (p.launch ? `cd ${shq(p.repo)} && ${p.launch}` : "")
  if (!full) return flash("no launch line: the packet has none and no session printed one for it")
  const wt = c.path && existsSync(c.path) ? c.path : ""
  const rest = full.replace(/^.*\bcd\s[^&]+&&\s*/, "")
  const copies = wt && rest !== full ? [`cd ${shq(wt)} && ${rest}`, full] : [full]
  const meta = [printed ? `printed by ${printed.name || "session " + printed.sessionId.slice(0, 8)} ${ago(printed.at)}` : "the packet's launch: line, run from its repo"]
  if (c.session) meta.push("a builder is running in its worktree now: ⏎ on the board jumps there")
  const entries = copies.length > 1
    ? [{ head: "the worktree exists: start the builder inside it", cmd: copies[0]! }, { head: "the full line as printed (makes the worktree; fails now that it exists)", cmd: copies[1]! }]
    : [{ head: "paste in a new tab", cmd: copies[0]! }]
  cmdView = { title: `launch · ${p.id}`, meta, items: entries, sel: 0, copied: 0, copyOk: copyText(copies[0]!) }
}

// y's view: the commands that start a packet's builder. ⏎ copies the selected one; the mouse is let go.
let cmdView: null | { title: string; meta: string[]; items: { head: string; cmd: string }[]; sel: number; copied: number; copyOk: boolean } = null

let armed = 0
async function launch() {
  const it = items()[state.cursor]
  const p = it?.kind === "card" ? it.card.packet : undefined
  if (!p || it?.kind !== "card") return flash("pick a packet")
  if (!p.launch) return flash("this packet has no launch: line")
  // Relaunch: the worktree exists but no builder runs in it. Start from the launch line's first step after
  // the worktree is made (npm install / claude …), inside the worktree, so nothing has to be fixed by hand.
  const relaunch = it.card.bucket !== "notlaunched"
  if (relaunch && (it.card.session || !it.card.path || !existsSync(it.card.path))) return flash("this builder is running or finished — nothing to launch")
  const rest = relaunch ? p.launch.replace(/^.*?cd [^&]+&&\s*/, "") : p.launch
  if (relaunch && rest === p.launch) return flash("couldn't find the step after the worktree in the launch line")
  if (Date.now() - armed > 4000) { armed = Date.now(); return flash(`press l again to ${relaunch ? "restart the builder in its worktree" : "launch " + p.id + " in a new tab"}`) }
  armed = 0
  const shell = process.env.SHELL || "/bin/zsh"
  // --keep-open: if any step of the launch line fails, the tab stays and shows the error.
  const args = ["window", "new", p.id, "--keep-open", "-c", relaunch ? it.card.path : p.repo]
  const here = process.env.REX_SESSION || process.env.REX_BLOCK // a block id also names its session
  if (here) args.push("-s", here)
  const err = await new Promise<string>((res) => execFile("rex", [...args, "--", shell, "-lc", rest], { timeout: 15000 }, (e, _o, se) => res(e ? (se || e.message).trim() : "")))
  flash(err ? `launch failed — ${err.split("\n")[0]}` : `launched ${p.id} in tab "${p.id}" — if it stops, the tab shows why`)
  setTimeout(() => void scan(), 4000)
}

const app = runApp({
  view,
  mouse: true,
  keys: (key) => {
    if (cmdView) {
      const v = cmdView
      const copy = (i: number) => { if (v.items[i]) { v.sel = i; v.copied = i; v.copyOk = copyText(v.items[i]!.cmd) } }
      if (matchesShortcut(key, "escape") || key.text === "q") cmdView = null
      else if (matchesShortcut(key, "up") || key.text === "k") v.sel = Math.max(0, v.sel - 1)
      else if (matchesShortcut(key, "down") || key.text === "j") v.sel = Math.min(v.items.length - 1, v.sel + 1)
      else if (matchesShortcut(key, "enter") || key.text === "y" || key.text === "c") copy(v.sel)
      else if (/^[1-9]$/.test(key.text ?? "")) copy(Number(key.text) - 1)
      else return false
      return true
    }
    if (reader) {
      const r = reader
      if (matchesShortcut(key, "escape") || key.text === "q" || key.text === "p" || key.text === "e") reader = null
      else if (key.text === "r" && r.overview) { r.mode = r.mode === "overview" ? "raw" : "overview"; r.offset = 0 }
      else if (matchesShortcut(key, "down") || key.text === "j" || (key.name === "mouse" && key.mouse?.action === "scroll-down")) r.offset = Math.min(Math.max(0, r.lines.length - 5), r.offset + (key.name === "mouse" ? 3 : 1))
      else if (matchesShortcut(key, "up") || key.text === "k" || (key.name === "mouse" && key.mouse?.action === "scroll-up")) r.offset = Math.max(0, r.offset - (key.name === "mouse" ? 3 : 1))
      else if (key.text === " ") r.offset = Math.min(Math.max(0, r.lines.length - 5), r.offset + 20)
      else return false
      return true
    }
    if (state.keys) {
      // ↑↓ (or the wheel) scroll a help list taller than the pane; any other key closes it.
      if (matchesShortcut(key, "down") || key.text === "j" || (key.name === "mouse" && key.mouse?.action === "scroll-down")) { keysOff++; return true }
      if (matchesShortcut(key, "up") || key.text === "k" || (key.name === "mouse" && key.mouse?.action === "scroll-up")) { keysOff = Math.max(0, keysOff - 1); return true }
      if (key.name === "mouse" && key.mouse?.action !== "press") return false
      state.keys = false; keysOff = 0
      return true
    }
    const n = items().length
    if (key.name === "mouse" && key.mouse) {
      const m = key.mouse
      if (m.action === "scroll-up") state.cursor = Math.max(0, state.cursor - 1)
      else if (m.action === "scroll-down") state.cursor = Math.min(n - 1, state.cursor + 1)
      else if (m.action === "press" && m.button === "left") {
        const h = state.hit.find((h) => h.y === m.y)
        if (!h) return false
        state.cursor = h.i
      } else return false
      return true
    }
    if (matchesShortcut(key, "up") || key.text === "k") state.cursor = Math.max(0, state.cursor - 1)
    else if (matchesShortcut(key, "down") || key.text === "j") state.cursor = Math.min(n - 1, state.cursor + 1)
    else if (matchesShortcut(key, "enter")) void act("jump")
    else if (key.text === "o") void act("pr")
    else if (key.text === "p") { const c = items()[state.cursor]; if (c?.kind === "card" && c.card.packet) openPacket(c.card.packet.file); else flash("not a packet") }
    else if (key.text === "?") state.keys = true
    else if (key.text === "l") void launch()
    else if (key.text === "y") showLaunch()
    else if (key.text === "c") void jumpChief()
    else if (key.text === "e") void act("ret")
    else if (key.text === "x") {
      const it = items()[state.cursor]
      const f = it?.kind === "ret" ? it.ret.file : it?.card.ret?.file
      if (f) { markHandled(f); flash(handled.has(f) ? `handled: ${basename(f)}` : `reopened: ${basename(f)}`); state.loading = true; void scan() }
      else flash("no return on this card")
    }
    else if (key.text === "r") { state.loading = true; void scan() }
    else if (key.text === "a") { state.all = !state.all; state.cursor = 0; flash(state.all ? "clean-up view: every worktree on the machine" : "packets only") }
    else if (key.text === "q") app.exit(0)
    else if (key.text === "v") flash(moveSelf("builders", process.argv.slice(2), () => app.exit(0)))
    else return false
    return true
  },
})

void scan()
setInterval(() => void scan(), Number(opt("--every")[0] ?? CFG.every) * 1000)
setInterval(() => app.redraw(), 1000)
