// rexdeck hub — cockpit for an all-day hub session (a chief that runs many threads at once).
//   rexdeck hub [name]     name = a key under "hubs" in config.json (default: defaultHub)
//
// Three columns, all about what the hub owns (other Claude sessions live in `rexdeck agents`):
// NEEDS YOU (the hub asking you something, finished delegated work the hub never reported, waiting
// task lines, items held for roll-up, then your own open tasks that are overdue, due within 2 days or
// open 7+ days; the rest fold into "+N more of yours"), IN PROGRESS (running delegated agents and active
// task lines) and DONE TODAY (agents finished today with the first line of what they found, plus task
// lines marked done today). Enter opens an overview (tasks) or the full result (agents).
// A status strip shows the hub's context against its relay line, its tick, quiet mode and relays.
// Item actions (g hand it to the hub, d done, w status, k snooze, t report) and the hub menu (m) type a message into the
// hub's pane, pressed twice; the hub does the work. The footer shows the selected item's keys, ? all.
// Read-only except its own "seen" list in the state folder and a snapshot file the hub can read.

import { execFile } from "node:child_process"
import { moveSelf } from "../place.ts"
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createMarkdown, drawLines, matchesShortcut, paint, runApp, split, text, truncate, type Frame, type Line, type StyleInput } from "tui"
import { expand, HOME, loadConfig, STATE_DIR, type HubConfig } from "../config.ts"
import { sessionColor } from "../session-color.ts"

const hex = (n?: number) => (n === undefined ? undefined : (`#${n.toString(16).padStart(6, "0")}` as `#${string}`))
const CFG = loadConfig()
const HUB_KEY = process.argv[2] && !process.argv[2].startsWith("-") ? process.argv[2] : CFG.defaultHub ?? Object.keys(CFG.hubs)[0]
const HUB: HubConfig | undefined = HUB_KEY ? CFG.hubs[HUB_KEY] : undefined
if (!HUB) {
  console.error(`rexdeck hub: no hub "${HUB_KEY ?? ""}" in config. Add one under "hubs" (see examples/config.json).`)
  process.exit(2)
}
const [WARN, URGENT] = HUB.relayAt ?? [75, 90]
const SEEN_FILE = join(STATE_DIR, `hub-${HUB_KEY}-seen.txt`)
const SNAPSHOT_FILE = join(STATE_DIR, `hub-${HUB_KEY}.json`)

// ── readers ──────────────────────────────────────────────────────────────────────────────
type Task = { id: string; status: string; owner: string; area: string; due: string; added: string; text: string }
type Item = { text: string; meta?: string; source: string; added?: string; tag?: string; task?: Task }
type Agent = { id: string; desc: string; type: string; launched: string; finished: boolean; finishedAt: number; notified: boolean; reported: boolean; seen: boolean; inLedger: boolean; result: string }
type Session = { pid: number; sessionId: string; name: string; cwd: string; status: string; waitingFor?: string; since: number }

const sh = (cmd: string, args: string[]) => new Promise<string>((res) => execFile(cmd, args, { timeout: 8000, maxBuffer: 8 << 20 }, (e, out) => res(e ? "" : out)))
const read = (p?: string) => { try { return p ? readFileSync(expand(p), "utf8") : "" } catch { return "" } }

function liveSessions(): Session[] {
  const dir = join(HOME, ".claude/sessions")
  if (!existsSync(dir)) return []
  const out: Session[] = []
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".json")) continue
    try {
      const d = JSON.parse(readFileSync(join(dir, f), "utf8"))
      try { process.kill(d.pid, 0) } catch { continue }
      out.push({ pid: d.pid, sessionId: d.sessionId, name: d.name ?? "", cwd: d.cwd ?? "", status: d.status ?? "idle", waitingFor: d.waitingFor, since: d.statusUpdatedAt ?? d.updatedAt ?? 0 })
    } catch {}
  }
  return out
}

/** Task ids the ledger says were closed: "closed f82c07ce + 130eabda", "Closed 599a33e9, 2a38240f and 1a2b3c4d".
 *  Not when the words just before deny it or put it later: "never closed", "not completed", "can't be closed",
 *  "to be closed", "once closed", "if completed". */
const NOT_CLOSED_YET = /\b(?:not|never|no|nor|\w+n't|cannot|to|will|would|should|could|must|once|if|until|when|unless|before)\s+(?:\w+\s+){0,2}$/i
function ledgerClosedIds(text: string): Set<string> {
  const ids = new Set<string>()
  for (const m of text.matchAll(/\b(?:closed|completed)\s+((?:[0-9a-f]{8}\b(?:\s*(?:\+|,|&|and)\s*)?)+)/gi)) {
    if (NOT_CLOSED_YET.test(text.slice(Math.max(0, m.index! - 40), m.index!))) continue
    for (const id of m[1]!.match(/[0-9a-f]{8}/gi) ?? []) ids.add(id.toLowerCase())
  }
  return ids
}

function ctxOf(sessionId: string): { pct: number; stale: boolean } {
  const v = read(join(HOME, ".claude/.ctx", sessionId)).trim().split(/\s+/)
  if (v.length < 3) return { pct: -1, stale: true }
  return { pct: Number(v[1]), stale: Date.now() / 1000 - Number(v[2]) > 1800 }
}

function kv(text: string): Record<string, string> {
  const o: Record<string, string> = {}
  for (const l of text.split("\n")) { const m = l.match(/^([\w-]+):\s*(.*)$/); if (m) o[m[1]!] = m[2]!.trim() }
  return o
}

/** Markdown ledger: "## Heading" sections with "- " bullets, matched loosely against config names. */
function ledgerSections(text: string): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  let cur = ""
  for (const l of text.replace(/^---[\s\S]*?---\n/, "").split("\n")) {
    const h = l.match(/^#{2,3}\s+(.*)$/)
    if (h) { cur = h[1]!.toLowerCase(); out[cur] = []; continue }
    const b = l.match(/^\s*[-*]\s+(.*)$/)
    if (b && cur && !/^(none|—|-)\.?$/i.test(b[1]!.trim())) out[cur]!.push(b[1]!.replace(/\*\*/g, ""))
  }
  return out
}
const pick = (secs: Record<string, string[]>, names: string[] = []) =>
  Object.entries(secs).filter(([h]) => names.some((n) => h.includes(n.toLowerCase()))).flatMap(([, v]) => v)

/** Pipe task list: "- id | status | owner | area | due … | added … | text". */
function pipeTasks(text: string): Task[] {
  return text.split("\n").map((l) => l.match(/^- (\S+) \| (\w[\w-]*) \| (\w+) \| ([^|]*)\| ([^|]*)\| ([^|]*)\| (.*)$/)).filter(Boolean)
    .map((m) => ({ id: m![1]!, status: m![2]!, owner: m![3]!, area: m![4]!.trim(), due: m![5]!.replace("due", "").trim(), added: m![6]!.replace("added", "").trim(), text: m![7]!.trim() }))
}

function findTranscript(sessionId: string): string {
  const root = join(HOME, ".claude/projects")
  for (const d of readdirSync(root)) { const p = join(root, d, `${sessionId}.jsonl`); if (existsSync(p)) return p }
  return ""
}

function lastAssistantText(path: string): string {
  if (!existsSync(path)) return ""
  const lines = readFileSync(path, "utf8").trimEnd().split("\n")
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const o = JSON.parse(lines[i]!)
      if (o.type !== "assistant") continue
      // A final text reply, or a result the agent sent with a message tool (SendMessage etc.).
      const t = (o.message?.content ?? []).map((c: any) => c.type === "text" ? c.text : c.type === "tool_use" && typeof c.input?.message === "string" ? c.input.message : "").filter(Boolean).join("\n").trim()
      if (t) return t
    } catch {}
  }
  return ""
}

const seen = new Set(read(SEEN_FILE).split("\n").filter(Boolean))
function toggleSeen(id: string) {
  seen.has(id) ? seen.delete(id) : seen.add(id)
  mkdirSync(STATE_DIR, { recursive: true }); writeFileSync(SEEN_FILE, [...seen].join("\n") + "\n")
}

/** Every Agent the hub launched, from its transcript; completion from notifications + subagent meta. */
function delegated(transcript: string, ledgerText: string): Agent[] {
  if (!transcript) return []
  const subdir = join(transcript.replace(/\.jsonl$/, ""), "subagents")
  const agents = new Map<string, Agent>()
  const notified = new Set<string>()
  // An agent's result is "reported" once the hub has written a reply after the result reached it.
  const pending = new Set<string>(), reported = new Set<string>()
  for (const l of readFileSync(transcript, "utf8").split("\n")) {
    if (!l) continue
    if (l.includes("<task-id>") && !l.includes('"queue-operation"') && !l.includes('"enqueue"')) for (const m of l.matchAll(/<task-id>([^<]+)<\/task-id>/g)) { notified.add(m[1]!); if (!reported.has(m[1]!)) pending.add(m[1]!) }
    if (pending.size && l.includes('"type":"assistant"') && l.includes('"type":"text"')) {
      try { const o = JSON.parse(l); if ((o.message?.content ?? []).some((c: any) => c.type === "text" && c.text?.trim())) { for (const id of pending) reported.add(id); pending.clear() } } catch {}
    }
    if (!l.includes("agentId")) continue
    try {
      const o = JSON.parse(l)
      const r = o.toolUseResult
      if (r && typeof r === "object" && r.agentId && !agents.has(r.agentId)) {
        agents.set(r.agentId, { id: r.agentId, desc: r.description ?? "", type: "", launched: o.timestamp ?? "", finished: r.status === "completed", finishedAt: 0, notified: false, reported: false, seen: false, inLedger: false, result: "" })
      }
    } catch {}
  }
  for (const a of agents.values()) {
    const meta = read(join(subdir, `agent-${a.id}.meta.json`))
    if (meta) try { const m = JSON.parse(meta); a.finished ||= !!m.finished; a.type = m.agentType ?? ""; a.desc ||= m.description ?? "" } catch {}
    a.notified = notified.has(a.id)
    a.seen = seen.has(a.id)
    a.inLedger = !!ledgerText && (ledgerText.includes(a.id.slice(0, 8)) || (a.desc.length > 12 && ledgerText.includes(a.desc)))
    a.reported = reported.has(a.id) || a.inLedger
    if (a.finished) {
      const log = join(subdir, `agent-${a.id}.jsonl`)
      a.result = lastAssistantText(log)
      try { a.finishedAt = statSync(log).mtimeMs } catch { a.finishedAt = Date.parse(a.launched) || 0 }
    }
  }
  return [...agents.values()].sort((a, b) => b.launched.localeCompare(a.launched))
}

/** Next fire of a simple cron "M,M H-H * * D-D" (minutes list + optional hour range). */
function nextTick(cron: string): number {
  const f = cron.trim().split(/\s+/)
  if (f.length < 5) return 0
  const mins = f[0]!.split(",").map(Number).filter((n) => !Number.isNaN(n))
  const [h0, h1] = f[1] === "*" ? [0, 23] : f[1]!.split("-").map(Number)
  const now = new Date()
  for (let add = 0; add < 48 * 60; add++) {
    const t = new Date(now.getTime() + add * 60e3)
    if (mins.includes(t.getMinutes()) && t.getHours() >= h0! && t.getHours() <= (h1 ?? h0!) && (add > 0 || t.getSeconds() === 0)) return t.setSeconds(0, 0)
  }
  return 0
}

/** Local calendar date YYYY-MM-DD (not UTC). */
const today = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
const dayStart = (ymd: string) => { const [y, m, d] = ymd.split("-").map(Number); return new Date(y!, m! - 1, d!).getTime() }
const doneToday = (a: Agent) => a.finished && !!a.finishedAt && today(new Date(a.finishedAt)) === today()
/** First non-empty line of a result, markdown markers stripped. */
const firstLine = (t: string) => (t.split("\n").map((l) => l.replace(/^\s*(#+|[-*>]|\d+\.)\s+/, "").replace(/\*\*|__|`/g, "").trim()).find(Boolean) ?? "")
const isDate = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s)
/** Whole days from today to a YYYY-MM-DD date (negative = in the past). */
const daysFrom = (ymd: string) => Math.round((dayStart(ymd) - dayStart(today())) / 86400e3)

/** A task line's text: "What … Done when: … — 12-01 note — 12-03 note". */
function taskParts(text: string) {
  const at = text.indexOf(" Done when:")
  const clean = (n: string[]) => n.map((x) => x.trim()).filter(Boolean)
  if (at >= 0) {
    // "What" may contain dashes; notes start after the first " — " that follows "Done when:".
    const [doneWhen = "", ...notes] = text.slice(at + " Done when:".length).split(" — ")
    return { what: text.slice(0, at).trim(), doneWhen: doneWhen.trim(), notes: clean(notes) }
  }
  const [what = "", ...notes] = text.split(" — ")
  return { what: what.trim(), doneWhen: "", notes: clean(notes) }
}

/** An own task stays in NEEDS YOU when it is overdue, due within 2 days, or open 7+ days; the rest fold. */
function yoursUrgent(y: Item) {
  const t = y.task
  if (!t) return true
  if (isDate(t.due) && daysFrom(t.due) <= 2) return true
  return isDate(y.added) && daysFrom(y.added!) <= -7
}

// ── state ────────────────────────────────────────────────────────────────────────────────
type Col = "needs" | "progress" | "done"
const state = {
  hub: undefined as Session | undefined, pane: "", paneSession: "", rexState: "", ctx: { pct: -1, stale: true },
  kv: {} as Record<string, string>, waiting: [] as Item[], rollup: [] as Item[], yours: [] as Item[], running: [] as Item[], doneTasks: [] as Item[], agents: [] as Agent[],
  relay: "", col: "needs" as Col, cursor: { needs: 0, progress: 0, done: 0 } as Record<Col, number>,
  /** `md` is an agent's result: `lines` is then what the last draw laid out of it. */
  reader: null as null | { title: string; lines: string[] | Line[]; offset: number; agent?: string; md?: string }, flash: "", flashBad: false, flashAt: 0, armed: "", armedAt: 0, scanned: 0,
  /** "+N more of yours" expanded; hub menu (m) open; key overlay (?) open. */
  foldOpen: false, menu: false, help: false,
  /** s: pick another live session to hand the selected item to. */
  picker: null as null | { rows: Session[]; cursor: number; msg: string },
}

async function findPane(pid: number) {
  const { sessions } = JSON.parse((await sh("rex", ["ls", "--json"])) || '{"sessions":[]}')
  for (const s of sessions) {
    const { blocks } = JSON.parse((await sh("rex", ["block", "ls", "-s", s.session_id, "--json"])) || '{"blocks":[]}')
    for (const b of blocks ?? []) {
      const st = await sh("rex", ["block", "call", "-s", s.session_id, "-b", b.block_id, "program_status"])
      if (new RegExp(`"pid":${pid}[,}]`).test(st)) return { block: b.block_id as string, session: s.session_id as string }
    }
  }
  return undefined
}

async function scan() {
  const sessions = liveSessions()
  const re = new RegExp(HUB!.sessionMatch ?? HUB_KEY!, "i")
  const hub = sessions.filter((s) => re.test(s.name)).sort((a, b) => b.pid - a.pid)[0]
  if (hub && hub.pid !== state.hub?.pid) {
    const p = await findPane(hub.pid)
    state.pane = p?.block ?? ""; state.paneSession = p?.session ?? ""
  }
  state.hub = hub
  state.ctx = hub ? ctxOf(hub.sessionId) : { pct: -1, stale: true }
  if (state.pane) {
    try { state.rexState = JSON.parse(await sh("rex", ["block", "call", "-s", state.paneSession, "-b", state.pane, "program_status"])).records?.[0]?.state ?? "" } catch { state.rexState = "" }
  }

  // Hub state + waiting items.
  const stateText = read(HUB!.state?.path)
  const waiting: Item[] = [], rollup: Item[] = [], running: Item[] = [], yours: Item[] = [], doneTasks: Item[] = []
  let ledgerText = stateText
  if (HUB!.state?.kind === "kv") {
    state.kv = kv(stateText)
    for (const p of (state.kv.pending_for_rollup ?? "").split(";;").map((s) => s.trim()).filter(Boolean)) rollup.push({ text: p, source: "held for roll-up" })
  } else if (HUB!.state?.kind === "markdown-ledger") {
    state.kv = kv(stateText.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "")
    const secs = ledgerSections(stateText)
    for (const t of pick(secs, HUB!.sections?.waiting)) waiting.push({ text: t, source: "ledger" })
    for (const t of pick(secs, HUB!.sections?.running)) running.push({ text: t, source: "ledger", tag: "ledger" })
  }
  if (HUB!.tasks?.kind === "pipe") {
    const tasksText = read(HUB!.tasks.path)
    ledgerText += "\n" + tasksText
    const [ymd, md] = [today(), today().slice(5)]
    const mentionsToday = (s: string) => s.includes(ymd) || new RegExp(`(^|[^\\d-])${md}(?![\\d])`).test(s)
    // The snapshot is rewritten only when the hub grooms; a session that closes a task in between writes
    // "closed <id> + <id>" in the ledger. Trust that line, so the card leaves NEEDS YOU without waiting for the groom.
    const closedInLedger = HUB!.state?.kind === "markdown-ledger" ? ledgerClosedIds(stateText) : new Set<string>()
    for (const t of pipeTasks(tasksText)) {
      const head = taskParts(t.text).what, due = t.due && t.due !== "-" ? " · due " + t.due : ""
      if (!(HUB!.tasks.doneStatuses ?? ["done"]).includes(t.status) && closedInLedger.has(t.id.toLowerCase())) {
        doneTasks.push({ text: head, meta: `${t.id} · ${t.owner} · closed (ledger; task list not regroomed yet)`, source: "tasks", tag: t.owner, task: t })
        continue
      }
      const added = /^\d{4}-\d{2}-\d{2}$/.test(t.added) ? t.added : undefined
      if ((HUB!.tasks.waitingStatuses ?? ["waiting"]).includes(t.status)) waiting.push({ text: head, meta: `${t.id} · ${t.owner}${due}`, source: "tasks", added, task: t })
      else if (HUB!.tasks.yourOwner && t.owner === HUB!.tasks.yourOwner && (HUB!.tasks.yourStatuses ?? ["open"]).includes(t.status)) yours.push({ text: head, meta: `${t.id} · yours${added ? " · open " + ago(dayStart(added)) : ""}${due}`, source: "tasks", added, task: t })
      else if ((HUB!.tasks.activeStatuses ?? ["doing"]).includes(t.status)) running.push({ text: head, meta: `${t.id} · ${t.status}${added ? " · added " + ago(dayStart(added)) + " ago" : ""}${due}`, source: "tasks", added, tag: t.status === "handed-off" ? "handed-off" : t.owner, task: t })
      else if ((HUB!.tasks.doneStatuses ?? ["done"]).includes(t.status) && mentionsToday(t.text)) doneTasks.push({ text: head, meta: `${t.id} · ${t.owner} · done today`, source: "tasks", added, tag: t.owner, task: t })
    }
  }
  state.waiting = waiting
  state.rollup = rollup
  // Your own tasks, oldest first; undated ones last.
  state.yours = yours.sort((a, b) => (a.added ?? "9999").localeCompare(b.added ?? "9999"))
  state.running = running
  state.doneTasks = doneTasks

  // Newest relay file's first line.
  if (HUB!.relays?.dir) {
    const dir = expand(HUB!.relays.dir)
    const pat = new RegExp("^" + (HUB!.relays.glob ?? "relay-*.md").replace(/\./g, "\\.").replace(/\*/g, ".*") + "$")
    const files = existsSync(dir) ? readdirSync(dir).filter((f) => pat.test(f)).sort() : []
    const last = files.at(-1)
    const live = state.kv.relay_file && state.kv.relay_file !== "none"
    const today = last?.includes(new Date().toISOString().slice(0, 10))
    state.relay = last && (live || today) ? `${last} · ${(read(join(dir, last)).match(/^status:\s*(.*)$/m)?.[1] ?? "").slice(0, 40)}` : ""
  }

  state.agents = hub ? delegated(findTranscript(hub.sessionId), ledgerText) : []
  state.scanned = Date.now()
  alertNew()

  // Snapshot for the hub itself to read on its tick.
  try {
    mkdirSync(STATE_DIR, { recursive: true })
    writeFileSync(SNAPSHOT_FILE, JSON.stringify({
      hub: HUB_KEY, at: new Date().toISOString(), context_pct: state.ctx.pct,
      unreported_results: state.agents.filter((a) => a.finished && !a.reported).map((a) => ({ id: a.id, description: a.desc })),
      running_agents: state.agents.filter((a) => !a.finished).map((a) => ({ id: a.id, description: a.desc })),
      hub_asking: state.rexState === "blocked",
      waiting_tasks: state.waiting.map((w) => ({ text: w.text, meta: w.meta })),
      your_open_tasks: state.yours.map((y) => ({ text: y.text, meta: y.meta })),
      done_today: state.agents.filter(doneToday).map((a) => ({ id: a.id, description: a.desc, first_line: firstLine(a.result) })),
    }, null, 2))
  } catch {}
  app.redraw()
}

// ── alerts: a bell + desktop notification (OSC 9) the first time something needs you ─────
const alerted = new Set<string>()
let firstScan = true
function alertNew() {
  const now: [string, string][] = []
  const busy = state.rexState === "working" || state.hub?.status === "busy"
  for (const a of state.agents) if (a.finished && !a.reported && !busy) now.push([`agent:${a.id}`, `${HUB!.label} never reported: ${a.desc}`])
  if (state.rexState === "blocked") now.push([`hub:${state.hub?.pid}:blocked`, `${HUB!.label} is asking you something`])
  const fresh = now.filter(([k]) => !alerted.has(k))
  for (const [k] of now) alerted.add(k)
  if (firstScan) { firstScan = false; return }
  if (fresh.length) process.stdout.write(`\x07\x1b]9;rexdeck: ${fresh[0]![1].replace(/[\x00-\x1f]/g, " ").slice(0, 120)}\x07`)
}

// ── controls ─────────────────────────────────────────────────────────────────────────────
function say(m: string, bad = false) { state.flash = m; state.flashBad = bad; state.flashAt = Date.now(); app.redraw() }

/** Type `msg` into the hub's pane. The first press of `key` arms (armId says for what); the second sends. */
async function send(key: string, msg: string, armId = key) {
  if (state.pane && state.rexState === "blocked") { await sh("rex", ["focus", "-s", state.paneSession, state.pane]); return say("hub is asking you something — jumped there", true) }
  if (state.armed !== armId || Date.now() - state.armedAt > 4000) {
    state.armed = armId; state.armedAt = Date.now()
    return say(`press ${key} again to send "${msg}"${state.rexState === "working" ? " (hub is busy — it will queue)" : ""}`, true)
  }
  state.armed = ""
  if (!state.pane) return say("hub's pane not found in Rex — nothing sent", true)
  await sh("rex", ["send", "-s", state.paneSession, "-b", state.pane, msg])
  if ((HUB!.draftKeys ?? ["g"]).includes(key)) {
    await sh("rex", ["focus", "-s", state.paneSession, state.pane])
    return say("typed into the hub's prompt, not sent: add to it there and press Enter")
  }
  await new Promise((r) => setTimeout(r, 300))
  await sh("rex", ["send-key", "-s", state.paneSession, "-b", state.pane, "Enter"])
  say(`sent "${msg}" to the hub`)
}

const RELAY_DEFAULT = "From {hub}'s list{idpart}: {text}. Take it from here and tell me only what you need from me."

/** s: open a list of the other live Claude sessions to hand the selected task or ledger line to. */
function openPicker(row?: Row) {
  const it = row?.item
  if (!it?.text) return say("s works on a task or a ledger line", true)
  const id = it.task?.id ?? ""
  const txt = it.task ? taskParts(it.task.text).what : it.text
  const msg = (HUB!.itemCommands?.s ?? RELAY_DEFAULT).replaceAll("{hub}", HUB!.label).replaceAll("{idpart}", id ? ` (${id})` : "").replaceAll("{id}", id).replaceAll("{text}", txt)
  const rows = liveSessions().filter((s) => s.pid !== state.hub?.pid).sort((a, b) => (a.name || "~").localeCompare(b.name || "~"))
  if (!rows.length) return say("no other Claude session is running", true)
  state.picker = { rows, cursor: 0, msg }
}

/** Type the picked item into the chosen session's pane (no Enter) and jump there to finish it. */
async function relayTo(s: Session, msg: string) {
  state.picker = null
  say(`finding ${s.name || "pid " + s.pid} in Rex…`)
  const p = await findPane(s.pid)
  if (!p) return say(`${s.name || "that session"}'s pane not found in Rex — nothing typed`, true)
  await sh("rex", ["send", "-s", p.session, "-b", p.block, msg])
  await sh("rex", ["focus", "-s", p.session, p.block])
  say(`typed into ${s.name || "pid " + s.pid}, not sent: add to it there and press Enter`)
}

const ITEM_DEFAULTS = { g: "take {id} from here: work on it now ({text}), and tell me only what you need from me", d: "I think {id} is done ({text}). Check for evidence first: if nothing says it is unfinished, close it. If something does, do not close it and tell me what is missing", w: "what's the status of {id}?", k: "snooze {id} until tomorrow", t: "report the result of agent {text} ({id})", o: "give me an overview of {id} ({text}): what was done, any decision you need from me, and the next steps" }
// g and w on a ledger line (an item with no task id): the line's own text is the subject.
const LEDGER_DEFAULTS = { lg: "take this ledger item from here and work on it now: {text}. Tell me only what you need from me", lw: "what's the status of this ledger item: {text}?", ld: "I think this ledger item is done: {text}. Check for evidence first: if nothing says it is unfinished, take it off the list. If something does, leave it and tell me what is missing", lk: "snooze this ledger item until tomorrow: {text}", lo: "give me an overview of this ledger item: {text}. What was done, any decision you need from me, and the next steps" }
const ITEM_KEYS = Object.keys(ITEM_DEFAULTS) as (keyof typeof ITEM_DEFAULTS)[]
const fill = (tpl: string, id: string, txt: string) => tpl.replaceAll("{id}", id).replaceAll("{text}", txt)

/** d / w / k on a task card, t on a finished agent card, y on "hub asking". */
function itemAction(k: string, row?: Row) {
  if (k === "y") return row?.jump || state.rexState === "blocked" ? void jumpHub() : say("the hub isn't asking you anything", true)
  const key = k as keyof typeof ITEM_DEFAULTS
  const tpl = HUB!.itemCommands?.[key] ?? ITEM_DEFAULTS[key]
  if (key === "t") {
    const a = row?.agent
    if (!a?.finished) return say("t works on a finished agent", true)
    return void send(key, fill(tpl, a.id, a.desc || a.id), `t:${a.id}`)
  }
  const t = row?.item?.task
  if (!t && row?.item?.text && (key === "g" || key === "w" || key === "d" || key === "k" || key === "o")) {
    const lk = `l${key}` as keyof typeof LEDGER_DEFAULTS
    const short = row.item.text.length > 60 ? row.item.text.slice(0, 57) + "…" : row.item.text
    return void send(key, fill(HUB!.itemCommands?.[lk] ?? LEDGER_DEFAULTS[lk], short, row.item.text), `${key}:ledger:${row.item.text.slice(0, 40)}`)
  }
  if (!t) return say(`${key} works on a task or a ledger line`, true)
  void send(key, fill(tpl, t.id, taskParts(t.text).what), `${key}:${t.id}`)
}

async function jumpHub() {
  if (!state.pane) return say("hub's pane not found in Rex", true)
  await sh("rex", ["focus", "-s", state.paneSession, state.pane]); say("→ hub")
}

function wrap(t: string, w: number): string[] {
  const out: string[] = []
  for (const para of t.split("\n")) {
    let line = ""
    for (const word of para.split(" ")) {
      if ((line + " " + word).trim().length > w) { out.push(line); line = word } else line = (line ? line + " " : "") + word
    }
    out.push(line)
  }
  return out
}

// ── drawing ──────────────────────────────────────────────────────────────────────────────
const C = { bg: 0x0b0d10, panel: 0x12151a, sel: 0x1c2633, text: 0xeceff4, sub: 0x9aa3ae, faint: 0x5b6470, rule: 0x232830,
  accent: 0x7cc4ff, amber: 0xffb224, red: 0xff6166, green: 0x62c073, blue: 0x52a8ff, teal: 0x0ac7b4 }

const ago = (ms: number) => { const s = Math.max(0, (Date.now() - ms) / 1000); return s < 60 ? `${Math.floor(s)}s` : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d` }
const clock = (hhmm?: string) => { if (!hhmm || !/^\d{1,2}:\d{2}$/.test(hhmm)) return ""; const [h, m] = hhmm.split(":").map(Number); const d = new Date(); d.setHours(h!, m!, 0, 0); if (d.getTime() > Date.now()) d.setDate(d.getDate() - 1); return ago(d.getTime()) + " ago" }

function view(frame: Frame) {
  const W = frame.rect.columns
  const s = (fg: number, bg: number = C.bg, extra: object = {}) => frame.styles.style({ fg: hex(fg), bg: hex(bg), ...extra })
  paint(frame, frame.rect, s(C.text))
  const [strip1, strip2, rule, main, detail, foot] = split(frame.rect, "rows", [1, 1, 1, -1, 1, 1])

  // Strip 1: hub name, state, context vs relay line.
  let x = text(frame, 1, strip1.y, ` ${HUB!.label.toUpperCase()} `, s(C.bg, C.teal, { bold: true })) + 1
  const hs = state.hub ? (state.rexState || state.hub.status) : "not running"
  const hsCol = hs === "blocked" || state.hub?.status === "waiting" ? C.amber : hs === "working" || hs === "busy" ? C.blue : state.hub ? C.green : C.red
  x = text(frame, x, strip1.y, hs === "blocked" ? `◆ needs you (${state.hub?.waitingFor ?? "prompt"})` : `● ${hs}`, s(hsCol, C.bg, { bold: true })) + 3
  if (state.ctx.pct >= 0) {
    const p = state.ctx.pct, col = state.ctx.stale ? C.faint : p >= URGENT ? C.red : p >= WARN ? C.amber : C.teal
    x = text(frame, x, strip1.y, "ctx ", s(C.faint))
    const cells = 20, fill = Math.max(1, Math.round((p / 100) * cells)), mark = Math.round((WARN / 100) * cells)
    for (let i = 0; i < cells; i++) text(frame, x + i, strip1.y, i < fill ? "█" : i === mark ? "│" : "░", s(i < fill ? col : i === mark ? C.amber : C.rule))
    x += cells + 1
    x = text(frame, x, strip1.y, `${Math.round(p)}%`, s(col, C.bg, { bold: true })) + 1
    x = text(frame, x, strip1.y, `relay at ${WARN}`, s(C.faint)) + 3
  }
  text(frame, Math.max(x, W - 14), strip1.y, `updated ${ago(state.scanned)}`, s(C.faint))

  // Strip 2: tick, roll-up, quiet, relay file.
  // The ledger says "none (closed 17:02)" or "paused 12:10 (lunch)" when no tick is armed: only a job counts as on.
  const tickJob = (state.kv.tick_job ?? state.kv.watch_job ?? "").trim()
  const cron = tickJob.match(/\(([^)]+)\)/)?.[1] ?? (/^[\d,*/-]+\s/.test(tickJob) ? tickJob : "")
  const nt = cron ? nextTick(cron) : 0
  const bits = [
    /^paused\b/i.test(tickJob) ? `tick ${tickJob}` : tickJob && !/^(none|off)\b/i.test(tickJob) ? (nt ? `next tick ${Math.max(0, Math.round((nt - Date.now()) / 60000))}m` : (HUB!.tickEvery ? `tick on · every ${HUB!.tickEvery}m` : "tick on")) : "no tick running",
    state.kv.last_rollup ? `roll-up ${clock(state.kv.last_rollup) || state.kv.last_rollup}` : "",
    state.kv.quiet && state.kv.quiet !== "off" ? `quiet ${state.kv.quiet}` : "",
    state.kv.day ? state.kv.day : "",
    state.relay ? `relay ${state.relay}` : "",
  ].filter(Boolean)
  text(frame, 1, strip2.y, truncate(bits.join("  ·  "), W - 2), s(C.sub))
  text(frame, 0, rule.y, "─".repeat(W), s(C.rule))

  if (state.reader) return drawReader(frame, main, foot, s)
  if (state.help) return drawHelp(frame, main, foot, s)
  if (state.picker) return drawPicker(frame, main, foot, s)

  // Columns; in a narrow pane, one column at a time with a tab bar (tab / ←→ to switch).
  const cols = cards()
  const narrow = W < 110
  const off = { x: -999, y: 0, columns: 0, rows: 0 }
  let rects: Record<Col, any> = { needs: off, progress: off, done: off }
  if (narrow) {
    // Tab bar wraps onto more rows when the pane is too narrow for all three names on one line.
    const tabs = COLS.map((c) => ({ c, lab: ` ${LABEL[c]} ${cols[c].length} ` }))
    const place: { c: Col; lab: string; x: number; row: number }[] = []
    let bx = 1, row = 0
    for (const t of tabs) { if (bx > 1 && bx + t.lab.length > W) { bx = 1; row++ } place.push({ ...t, x: bx, row }); bx += t.lab.length + 1 }
    const [bar, body] = split(main, "rows", [row + 1, -1])
    rects[state.col] = body
    for (const t of place) text(frame, t.x, bar!.y + t.row, t.lab, s(t.c === state.col ? C.bg : C.sub, t.c === state.col ? C.accent : C.bg, { bold: t.c === state.col }))
  } else { const [a, , b, , c] = split(main, "columns", [-4, 1, -3, 1, -3]); rects = { needs: a, progress: b, done: c } }
  const lost = cols.needs.filter((c) => c.agent).length
  column(frame, rects.needs, "needs", `${LABEL.needs} · ${cols.needs.length}${lost ? ` · ⚠ ${lost} not reported` : ""}`, cols.needs, s)
  column(frame, rects.progress, "progress", `${LABEL.progress} · ${cols.progress.length}`, cols.progress, s)
  column(frame, rects.done, "done", `${LABEL.done} · ${cols.done.length}`, cols.done, s)

  if (detailRow) {
    const dx = text(frame, 1, detail.y, detailRow.glyph + " ", s(detailRow.color, C.bg, { bold: true }))
    text(frame, dx, detail.y, truncate(`${detailRow.title}  —  ${detailRow.sub}`, W - dx - 1), s(C.sub))
  }
  const help = state.menu
    ? `HUB MENU  ${Object.entries(HUB!.commands ?? {}).map(([k, c]) => `${k} ${c.label}`).join(" · ") || "(no commands in config)"}  ·  press a key twice to send · esc close`
    : `${rowKeys(detailRow)}  ·  m hub menu · ? keys`
  detailRow = undefined
  // A fresh message (e.g. "press d again …") leads the footer for a few seconds; the keys follow it.
  const flash = state.flash && Date.now() - state.flashAt < 6000 ? state.flash : ""
  const fx = flash ? text(frame, 1, foot.y, truncate(flash, W - 2), s(state.flashBad ? C.amber : C.accent, C.bg, { bold: true })) + 3 : 1
  if (fx < W - 4) text(frame, fx, foot.y, truncate(help, W - fx - 1), s(state.menu ? C.accent : C.faint, C.bg, { bold: state.menu }))
}

type Row = { glyph: string; color: number; title: string; sub: string; agent?: Agent; item?: Item; jump?: boolean; fold?: boolean }

/** The footer's keys for the selected card. */
function rowKeys(r?: Row): string {
  if (!r) return "tab column · ↑↓ move"
  if (r.jump) return "⏎/y jump to hub"
  if (r.fold) return state.foldOpen ? "⏎ fold them" : "⏎ show them"
  if (r.item?.task) return "⏎ overview · g hand to hub · s to another session · d done · w status · k snooze · o recap"
  if (r.item) return "⏎ open · g hand to hub · s to another session · d done · w status · k snooze · o recap"
  if (r.agent && !r.agent.finished) return "⏎ details"
  if (r.agent && !r.agent.reported) return "⏎ read · t ask to report · x read"
  if (r.agent) return "⏎ read · x read/unread"
  return "⏎ open"
}
let detailRow: Row | undefined
const LABEL: Record<Col, string> = { needs: "NEEDS YOU", progress: "IN PROGRESS", done: "DONE TODAY" }

/** One card list per column, built from state; drawing, counts, Enter and x all use it. */
function cards(): Record<Col, Row[]> {
  const who = HUB!.label
  const hubBusy = state.rexState === "working" || state.hub?.status === "busy"
  const lost = (a: Agent) => a.finished && !a.reported && !hubBusy
  const agentAge = (a: Agent) => (a.launched ? ago(Date.parse(a.launched)) : "")
  const needs: Row[] = []
  if (state.rexState === "blocked") needs.push({ glyph: "◆", color: C.amber, title: `${who} is asking you something`, sub: `${state.hub?.waitingFor ?? "prompt"}${state.hub?.since ? " · " + ago(state.hub.since) : ""} · ⏎ jumps there`, jump: true })
  for (const a of state.agents.filter(lost)) needs.push({ glyph: "⚠", color: C.amber, title: a.desc || a.id, sub: `${who} never reported it · done ${a.finishedAt ? ago(a.finishedAt) + " ago" : ""} · ${firstLine(a.result) || "no text result"}`, agent: a })
  for (const w of state.waiting) needs.push({ glyph: "◆", color: C.amber, title: w.text, sub: w.meta ?? w.source, item: w })
  for (const r of state.rollup) needs.push({ glyph: "◇", color: C.amber, title: r.text, sub: r.source, item: r })
  const own = (y: Item): Row => ({ glyph: "◇", color: C.sub, title: y.text, sub: y.meta ?? y.source, item: y })
  const later = state.yours.filter((y) => !yoursUrgent(y))
  for (const y of state.yours.filter(yoursUrgent)) needs.push(own(y))
  if (later.length) {
    needs.push({ glyph: state.foldOpen ? "▾" : "▸", color: C.faint, title: `+${later.length} more of yours`, sub: `not due within 2 days, open under 7 days · ⏎ ${state.foldOpen ? "fold" : "show"}`, fold: true })
    if (state.foldOpen) needs.push(...later.map(own))
  }
  const progress: Row[] = [
    ...state.agents.filter((a) => !a.finished).map((a) => ({ glyph: "●", color: C.blue, title: a.desc || a.id, sub: `agent · ${a.type || "agent"} · running ${agentAge(a)}`, agent: a })),
    ...state.running.map((r) => ({ glyph: "→", color: C.sub, title: r.text, sub: `${r.tag ?? r.source} · ${r.meta ?? ""}`, item: r })),
  ]
  const done: Row[] = [
    ...state.agents.filter((a) => (doneToday(a) || (a.finished && !a.reported)) && !lost(a)).map((a) => ({
      glyph: a.reported ? "✓" : "◐", color: a.seen ? C.faint : C.green, title: a.desc || a.id,
      sub: `${firstLine(a.result) || "(no text result)"}  ·  ${ago(a.finishedAt)} ago · ${!a.reported ? `${who} is on it` : a.inLedger ? "in ledger" : `${who} reported it`}${a.seen ? " · read" : ""}`, agent: a,
    })),
    ...state.doneTasks.map((t) => ({ glyph: "✓", color: C.faint, title: t.text, sub: t.meta ?? "", item: t })),
  ]
  return { needs, progress, done }
}
function column(frame: Frame, r: { x: number; y: number; columns: number; rows: number }, col: Col, title: string, rows: Row[], s: (fg: number, bg?: number, e?: object) => number) {
  const active = state.col === col
  if (active) detailRow = rows[state.cursor[col]]
  if (r.x < 0) return
  paint(frame, r, s(C.text, C.panel))
  text(frame, r.x + 1, r.y, truncate(title, r.columns - 2), s(active ? C.accent : C.faint, C.panel, { bold: true }))
  const per = 3, fit = Math.max(1, Math.floor((r.rows - 1) / per))
  if (state.cursor[col] >= rows.length) state.cursor[col] = Math.max(0, rows.length - 1)
  const off = Math.max(0, state.cursor[col] - fit + 1)
  rows.slice(off, off + fit).forEach((row, i) => {
    const y = r.y + 1 + i * per
    const sel = active && off + i === state.cursor[col]
    const bg = sel ? C.sel : C.panel
    paint(frame, { x: r.x, y, columns: r.columns, rows: 2 }, s(C.text, bg))
    text(frame, r.x + 1, y, row.glyph, s(row.color, bg, { bold: true }))
    text(frame, r.x + 3, y, truncate(row.title, r.columns - 4), s(C.text, bg, { bold: sel }))
    text(frame, r.x + 3, y + 1, truncate(row.sub, r.columns - 4), s(row.color === C.amber ? 0xffcf70 : C.faint, bg, { italic: true }))
  })
  if (!rows.length) text(frame, r.x + 2, r.y + 2, !state.hub && col !== "needs" ? "hub not running" : col === "needs" ? "nothing needs you" : "nothing here", s(C.faint, C.panel))
  if (rows.length > fit) text(frame, r.x + r.columns - 10, r.y + r.rows - 1, `${off + 1}-${Math.min(rows.length, off + fit)}/${rows.length}`, s(C.faint, C.panel))
}

let md: undefined | ReturnType<typeof createMarkdown>
/** An agent's result as rendered markdown, in the cockpit's colors on the reader's panel. */
function resultLines(frame: Frame, source: string, w: number): Line[] {
  const onPanel = (i: StyleInput = {}) => frame.styles.style({ ...i, fg: i.fg ?? hex(C.text), bg: i.bg ?? hex(C.panel) })
  const heading = { fg: hex(C.accent), bold: true }
  // tui writes plain text as style 0, the terminal's own colors, which would punch holes in the panel: 0 stays 0
  // while it lays out (it tells quotes by it) and gets the panel's colors here.
  md ??= createMarkdown({ ...frame.styles, style: (i) => frame.styles.style(i) && onPanel(i) },
    { ...frame.theme, heading, primary: heading, code: { fg: hex(0xffcf70) }, link: { fg: hex(C.accent), underline: true }, muted: { fg: hex(C.sub) } })
  return md.lines(source, w).map((line) => line.map((x) => (x.style ? x : { text: x.text, style: onPanel() })))
}

function drawReader(frame: Frame, main: any, foot: any, s: (fg: number, bg?: number, e?: object) => number) {
  const rd = state.reader!
  paint(frame, main, s(C.text, C.panel))
  text(frame, main.x + 2, main.y, truncate(rd.title, main.columns - 4), s(C.accent, C.panel, { bold: true }))
  const w = main.columns - 4
  if (rd.md !== undefined) {
    rd.lines = resultLines(frame, rd.md, Math.min(100, w))
    // A wider pane lays the result out in fewer rows: keep the last ones in view.
    rd.offset = Math.min(rd.offset, Math.max(0, rd.lines.length - 3))
  }
  const lines = rd.lines.map((l): Line => (typeof l === "string" ? [{ text: truncate(l, w), style: s(C.text, C.panel) }] : l))
  drawLines(frame, { x: main.x + 2, y: main.y + 2, columns: w, rows: main.rows - 2 }, lines, rd.offset)
  text(frame, 1, foot.y, `↑↓ scroll  x mark read  esc back   ${rd.offset + 1}/${rd.lines.length}`, s(C.faint))
}

function drawPicker(frame: Frame, main: any, foot: any, s: (fg: number, bg?: number, e?: object) => number) {
  const pk = state.picker!
  paint(frame, main, s(C.text, C.panel))
  text(frame, main.x + 2, main.y, "HAND IT TO ANOTHER SESSION", s(C.accent, C.panel, { bold: true }))
  text(frame, main.x + 2, main.y + 1, truncate(pk.msg, main.columns - 4), s(C.sub, C.panel, { italic: true }))
  const top = main.y + 3, n = Math.max(1, main.rows - 4)
  const first = Math.max(0, Math.min(pk.cursor - n + 1, pk.rows.length - n))
  pk.rows.slice(first, first + n).forEach((r, i) => {
    const y = top + i, sel = first + i === pk.cursor, bg = sel ? C.sel : C.panel
    paint(frame, { x: main.x + 1, y, columns: main.columns - 2, rows: 1 }, s(C.text, bg))
    const col = sessionColor(r.sessionId)
    let x = text(frame, main.x + 2, y, sel ? "▸ " : "  ", s(C.accent, bg))
    x = text(frame, x, y, "● ", s(col ?? (r.status === "busy" ? C.blue : r.status === "waiting" ? C.amber : C.faint), bg))
    x = text(frame, x, y, truncate(r.name || `claude pid ${r.pid}`, 44), s(col ?? C.text, bg, { bold: true })) + 2
    text(frame, x, y, truncate(`${r.status} · ${r.cwd.replace(HOME, "~")}`, main.columns - x - 2), s(C.faint, bg))
  })
  text(frame, 1, foot.y, "↑↓ choose · ⏎ type it there (not sent) · esc cancel", s(C.faint))
}

function drawHelp(frame: Frame, main: any, foot: any, s: (fg: number, bg?: number, e?: object) => number) {
  paint(frame, main, s(C.text, C.panel))
  text(frame, main.x + 2, main.y, "KEYS", s(C.accent, C.panel, { bold: true }))
  const menu = Object.entries(HUB!.commands ?? {}).map(([k, c]) => `${k} ${c.label}`).join(", ") || "none configured"
  const lines: [string, string][] = [
    ["", "g s d w k o work on a task or a ledger line. Keys that message the hub are pressed twice: the first press shows the message."],
    ["", ""],
    ["tab ←→", "switch column"], ["↑↓ j", "move"],
    ["⏎", "a task's overview, an agent's result; on \"hub asking\", jump there; on +N more, show or fold them"],
    ["g", "hand it to the hub: typed into its prompt, not sent; you land there to add to it and press Enter"],
    ["s", "hand it to another session: pick one from the list; typed there, not sent"],
    ["d", "done: the hub checks for evidence it is unfinished, then closes it or tells you what is missing"],
    ["w", "ask the hub for its status"],
    ["k", "snooze it until tomorrow"],
    ["o", "recap: what was done, decisions the hub needs from you, next steps"],
    ["t", "ask the hub to report a finished agent's result"],
    ["y", "jump to the hub when it is asking you something"],
    ["x", "mark an agent's result read / unread"],
    ["h", "jump to the hub"],
    ["m", `hub menu (${menu}): then the command's key twice; esc closes`],
    ["v", "move this cockpit: right → below → left → above → tab (remembered)"], ["?", "this list"], ["Q", "quit"],
  ]
  const tw = Math.max(10, main.columns - 14)
  // An entry with no key is a note across the full width; a key's description wraps under its own column.
  const out = lines.flatMap(([k, d]) => (k ? wrap(d, tw) : wrap(d, main.columns - 4)).map((l, i) => ({ k: i ? "" : k, d: l, note: !k })))
  out.slice(0, Math.max(0, main.rows - 2)).forEach(({ k, d, note }, i) => {
    text(frame, main.x + 2, main.y + 2 + i, k, s(C.amber, C.panel, { bold: true }))
    text(frame, note ? main.x + 2 : main.x + 12, main.y + 2 + i, d, s(note ? C.sub : C.text, C.panel))
  })
  text(frame, 1, foot.y, "any key closes", s(C.faint))
}

/** Overview of a task line: fields, What, Done when, dated history, and what is still waiting. */
function taskOverview(t: Task): string[] {
  const { what, doneWhen, notes } = taskParts(t.text)
  const age = isDate(t.added) ? ` (${-daysFrom(t.added)}d ago)` : ""
  const due = isDate(t.due) ? `${t.due} (${daysFrom(t.due) < 0 ? `${-daysFrom(t.due)}d overdue` : daysFrom(t.due) === 0 ? "today" : `in ${daysFrom(t.due)}d`})` : t.due || "-"
  const ind = (l: string) => "  " + l
  const w = Math.max(30, Math.min(100, (process.stdout.columns || 100) - 6))
  return [
    `id ${t.id}  ·  owner ${t.owner}  ·  status ${t.status}${t.area ? `  ·  area ${t.area}` : ""}`,
    `due ${due}  ·  added ${t.added || "-"}${age}`,
    "",
    "What", ...wrap(what, w - 2).map(ind),
    "",
    "Done when", ...(doneWhen ? wrap(doneWhen, w - 2) : ["(not written)"]).map(ind),
    "",
    "History", ...(notes.length ? notes.flatMap((n) => wrap(n, w - 4).map((l, i) => (i ? "    " : "  • ") + l)) : [ind("(no notes)")]),
    "",
    ...wrap(`Still waiting on you: ${notes.at(-1) ?? "nothing recorded yet"}`, w),
  ]
}

function openSelected() {
  const c = cards()[state.col][state.cursor[state.col]]
  if (!c) return
  if (c.jump) return void jumpHub()
  if (c.fold) { state.foldOpen = !state.foldOpen; return app.redraw() }
  if (c.item?.task) { state.reader = { title: `${c.item.task.id} · ${c.item.text}`, lines: taskOverview(c.item.task), offset: 0 }; return app.redraw() }
  if (c.agent) {
    const a = c.agent
    const body = a.finished ? (a.result || "(finished, no text result found)") : "Still running."
    state.reader = { title: `${a.desc} · ${a.type} · ${a.id}`, lines: [], md: body, offset: 0, agent: a.id }
    if (a.finished && !a.seen) { toggleSeen(a.id); a.seen = true }
  } else if (c.item) state.reader = { title: c.item.meta ?? c.item.source, lines: wrap(c.item.text, 100), offset: 0 }
  app.redraw()
}

function toggleAgent(id?: string) {
  const a = state.agents.find((x) => x.id === id)
  if (a) { toggleSeen(a.id); a.seen = seen.has(a.id) }
}

const COLS: Col[] = ["needs", "progress", "done"]
const app = runApp({
  view,
  mouse: true,
  keys: (key) => {
    if (state.reader) {
      const rd = state.reader
      if (matchesShortcut(key, "escape") || key.text === "q") state.reader = null
      else if (matchesShortcut(key, "down") || key.text === "j") rd.offset = Math.min(Math.max(0, rd.lines.length - 3), rd.offset + 1)
      else if (matchesShortcut(key, "up") || key.text === "k") rd.offset = Math.max(0, rd.offset - 1)
      else if (key.name === "mouse" && key.mouse?.action === "scroll-down") rd.offset = Math.min(Math.max(0, rd.lines.length - 3), rd.offset + 3)
      else if (key.name === "mouse" && key.mouse?.action === "scroll-up") rd.offset = Math.max(0, rd.offset - 3)
      else if (key.text === "x") toggleAgent(rd.agent)
      else return false
      return true
    }
    if (state.help) { state.help = false; return true }
    if (state.picker) {
      const pk = state.picker
      if (matchesShortcut(key, "escape") || key.text === "q") state.picker = null
      else if (matchesShortcut(key, "down") || key.text === "j") pk.cursor = Math.min(pk.rows.length - 1, pk.cursor + 1)
      else if (matchesShortcut(key, "up") || key.text === "k") pk.cursor = Math.max(0, pk.cursor - 1)
      else if (matchesShortcut(key, "enter")) void relayTo(pk.rows[pk.cursor]!, pk.msg)
      return true
    }
    if (state.menu) {
      const c = HUB!.commands?.[key.text]
      if (c) { void send(key.text, c.send, `m:${key.text}`); return true }
      state.menu = false
      if (matchesShortcut(key, "escape") || key.text === "m") return true
    }
    const col = cards()[state.col], n = col.length, row = col[state.cursor[state.col]]
    if (matchesShortcut(key, "tab")) state.col = COLS[(COLS.indexOf(state.col) + 1) % 3]!
    else if (matchesShortcut(key, "shift+tab")) state.col = COLS[(COLS.indexOf(state.col) + 2) % 3]!
    else if (matchesShortcut(key, "right")) state.col = COLS[Math.min(2, COLS.indexOf(state.col) + 1)]!
    else if (matchesShortcut(key, "left")) state.col = COLS[Math.max(0, COLS.indexOf(state.col) - 1)]!
    else if (matchesShortcut(key, "down") || key.text === "j") state.cursor[state.col] = Math.min(Math.max(0, n - 1), state.cursor[state.col] + 1)
    else if (matchesShortcut(key, "up")) state.cursor[state.col] = Math.max(0, state.cursor[state.col] - 1)
    else if (matchesShortcut(key, "enter")) openSelected()
    else if (key.text === "x") toggleAgent(row?.agent?.id)
    else if (key.text === "h") void jumpHub()
    else if (key.text === "Q") app.exit(0)
    else if (key.text === "v") say(moveSelf("hub", process.argv.slice(2), () => app.exit(0)))
    else if (key.text === "?") state.help = true
    else if (key.text === "m") { state.menu = true; state.armed = "" }
    else if (key.text === "s") openPicker(row)
    else if (key.text && (ITEM_KEYS as string[]).includes(key.text) || key.text === "y") itemAction(key.text!, row)
    else return false
    return true
  },
})

void scan()
setInterval(() => void scan(), 3000)
setInterval(() => app.redraw(), 1000)
