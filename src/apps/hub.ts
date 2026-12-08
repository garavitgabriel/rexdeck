// rexdeck hub — cockpit for an all-day hub session (a chief that runs many threads at once).
//   rexdeck hub [name]     name = a key under "hubs" in config.json (default: defaultHub)
//
// Three columns: WAITING ON YOU (from the hub's task list / ledger), DELEGATED (every background
// agent the hub launched today, read from its transcript, with its result one keypress away and a
// warning when a finished result was never looked at), and ELSEWHERE (other live Claude sessions).
// A status strip shows the hub's context against its relay line, its tick, quiet mode and relays.
// Control keys come from the hub's config and are typed into the hub's pane only when it is idle.
// Read-only except its own "seen" list in the state folder and a snapshot file the hub can read.

import { execFile } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { matchesShortcut, paint, runApp, split, text, truncate, type Frame } from "tui"
import { expand, HOME, loadConfig, STATE_DIR, type HubConfig } from "../config.ts"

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
type Item = { text: string; meta?: string; source: string }
type Agent = { id: string; desc: string; type: string; launched: string; finished: boolean; notified: boolean; reported: boolean; seen: boolean; inLedger: boolean; result: string }
type Peer = { name: string; status: string; waitingFor?: string; ctx: number; pid: number; since: number }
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
function pipeTasks(text: string) {
  return text.split("\n").map((l) => l.match(/^- (\S+) \| (\w[\w-]*) \| (\w+) \| ([^|]*)\| ([^|]*)\| ([^|]*)\| (.*)$/)).filter(Boolean)
    .map((m) => ({ id: m![1]!, status: m![2]!, owner: m![3]!, area: m![4]!.trim(), due: m![5]!.replace("due", "").trim(), text: m![7]!.trim() }))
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
        agents.set(r.agentId, { id: r.agentId, desc: r.description ?? "", type: "", launched: o.timestamp ?? "", finished: r.status === "completed", notified: false, reported: false, seen: false, inLedger: false, result: "" })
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
    if (a.finished) a.result = lastAssistantText(join(subdir, `agent-${a.id}.jsonl`))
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

// ── state ────────────────────────────────────────────────────────────────────────────────
type Col = "waiting" | "delegated" | "elsewhere"
const state = {
  hub: undefined as Session | undefined, pane: "", paneSession: "", rexState: "", ctx: { pct: -1, stale: true },
  kv: {} as Record<string, string>, waiting: [] as Item[], waitingCount: 0, running: [] as Item[], agents: [] as Agent[], peers: [] as Peer[],
  relay: "", col: "delegated" as Col, cursor: { waiting: 0, delegated: 0, elsewhere: 0 } as Record<Col, number>,
  reader: null as null | { title: string; lines: string[]; offset: number }, flash: "", flashBad: false, armed: "", armedAt: 0, scanned: 0,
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
  const waiting: Item[] = [], running: Item[] = [], yours: Item[] = []
  let ledgerText = stateText
  if (HUB!.state?.kind === "kv") {
    state.kv = kv(stateText)
    for (const p of (state.kv.pending_for_rollup ?? "").split(";;").map((s) => s.trim()).filter(Boolean)) waiting.push({ text: p, source: "held for roll-up" })
  } else if (HUB!.state?.kind === "markdown-ledger") {
    state.kv = kv(stateText.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "")
    const secs = ledgerSections(stateText)
    for (const t of pick(secs, HUB!.sections?.waiting)) waiting.push({ text: t, source: "ledger" })
    for (const t of pick(secs, HUB!.sections?.running)) running.push({ text: t, source: "ledger" })
  }
  if (HUB!.tasks?.kind === "pipe") {
    const tasksText = read(HUB!.tasks.path)
    ledgerText += "\n" + tasksText
    for (const t of pipeTasks(tasksText)) {
      if ((HUB!.tasks.waitingStatuses ?? ["waiting"]).includes(t.status)) waiting.push({ text: t.text.split(" Done when:")[0]!, meta: `${t.id} · ${t.owner}${t.due && t.due !== "-" ? " · due " + t.due : ""}`, source: "tasks" })
      else if (HUB!.tasks.yourOwner && t.owner === HUB!.tasks.yourOwner && (HUB!.tasks.yourStatuses ?? ["open"]).includes(t.status)) yours.push({ text: t.text.split(" Done when:")[0]!, meta: `${t.id} · yours${t.due && t.due !== "-" ? " · due " + t.due : ""}`, source: "tasks" })
      else if ((HUB!.tasks.activeStatuses ?? ["doing"]).includes(t.status)) running.push({ text: t.text.split(" Done when:")[0]!, meta: `${t.id} · ${t.status} · ${t.owner}`, source: "tasks" })
    }
  }
  state.waiting = [...waiting, ...yours.sort((a, b) => (b.meta ?? "").localeCompare(a.meta ?? ""))]
  state.waitingCount = waiting.length
  state.running = running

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
  state.peers = sessions.filter((s) => s.pid !== hub?.pid).map((s) => ({ name: s.name || basename(s.cwd), status: s.status, waitingFor: s.waitingFor, ctx: ctxOf(s.sessionId).pct, pid: s.pid, since: s.since }))
    .sort((a, b) => Number(b.status === "waiting") - Number(a.status === "waiting") || Number(b.status === "busy") - Number(a.status === "busy") || (a.status === "waiting" ? a.since - b.since : b.since - a.since))
  state.scanned = Date.now()
  alertNew()

  // Snapshot for the hub itself to read on its tick.
  try {
    mkdirSync(STATE_DIR, { recursive: true })
    writeFileSync(SNAPSHOT_FILE, JSON.stringify({
      hub: HUB_KEY, at: new Date().toISOString(), context_pct: state.ctx.pct,
      unreported_results: state.agents.filter((a) => a.finished && !a.reported).map((a) => ({ id: a.id, description: a.desc })),
      running_agents: state.agents.filter((a) => !a.finished).map((a) => ({ id: a.id, description: a.desc })),
      peers_waiting: state.peers.filter((p) => p.status === "waiting").map((p) => ({ name: p.name, waiting_for: p.waitingFor })),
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
  for (const p of state.peers) if (p.status === "waiting") now.push([`peer:${p.pid}:${p.since}`, `${p.name} is waiting for ${p.waitingFor ?? "you"}`])
  if (state.rexState === "blocked") now.push([`hub:${state.hub?.pid}:blocked`, `${HUB!.label} is asking you something`])
  const fresh = now.filter(([k]) => !alerted.has(k))
  for (const [k] of now) alerted.add(k)
  if (firstScan) { firstScan = false; return }
  if (fresh.length) process.stdout.write(`\x07\x1b]9;rexdeck: ${fresh[0]![1].replace(/[\x00-\x1f]/g, " ").slice(0, 120)}\x07`)
}

// ── controls ─────────────────────────────────────────────────────────────────────────────
function say(m: string, bad = false) { state.flash = m; state.flashBad = bad; app.redraw() }

async function send(key: string) {
  const c = HUB!.commands?.[key]
  if (!c) return
  if (!state.pane) return say("hub's pane not found in Rex", true)
  if (state.rexState === "blocked") { await sh("rex", ["focus", "-s", state.paneSession, state.pane]); return say("hub is asking you something — jumped there", true) }
  if (state.armed !== key || Date.now() - state.armedAt > 4000) {
    state.armed = key; state.armedAt = Date.now()
    return say(`press ${key} again to send "${c.send}"${state.rexState === "working" ? " (hub is busy — it will queue)" : ""}`, true)
  }
  state.armed = ""
  await sh("rex", ["send", "-s", state.paneSession, "-b", state.pane, c.send])
  await new Promise((r) => setTimeout(r, 300))
  await sh("rex", ["send-key", "-s", state.paneSession, "-b", state.pane, "Enter"])
  say(`sent "${c.send}" to the hub`)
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
  const tickJob = state.kv.tick_job ?? state.kv.watch_job ?? ""
  const cron = tickJob.match(/\(([^)]+)\)/)?.[1] ?? (/^[\d,*/-]+\s/.test(tickJob) ? tickJob : "")
  const nt = cron ? nextTick(cron) : 0
  const bits = [
    tickJob && tickJob !== "none" ? (nt ? `next tick ${Math.max(0, Math.round((nt - Date.now()) / 60000))}m` : (HUB!.tickEvery ? `tick on · every ${HUB!.tickEvery}m` : "tick on")) : "no tick running",
    state.kv.last_rollup ? `roll-up ${clock(state.kv.last_rollup) || state.kv.last_rollup}` : "",
    state.kv.quiet && state.kv.quiet !== "off" ? `quiet ${state.kv.quiet}` : "",
    state.kv.day ? state.kv.day : "",
    state.relay ? `relay ${state.relay}` : "",
  ].filter(Boolean)
  text(frame, 1, strip2.y, truncate(bits.join("  ·  "), W - 2), s(C.sub))
  text(frame, 0, rule.y, "─".repeat(W), s(C.rule))

  if (state.reader) return drawReader(frame, main, foot, s)

  // Columns; in a narrow pane, one column at a time with a tab bar (tab / ←→ to switch).
  const narrow = W < 110
  let cw: any, cd: any, ce: any
  if (narrow) {
    const [bar, body] = split(main, "rows", [1, -1])
    const off = { x: -999, y: 0, columns: 0, rows: 0 }
    cw = cd = ce = off
    if (state.col === "waiting") cw = body; else if (state.col === "delegated") cd = body; else ce = body
    let bx = 1
    for (const c of COLS) {
      const n = c === "waiting" ? state.waiting.length : c === "delegated" ? state.agents.length : state.running.length + state.peers.length
      const lab = ` ${c === "waiting" ? "WAITING" : c === "delegated" ? "DELEGATED" : "ELSEWHERE"} ${n} `
      bx = text(frame, bx, bar!.y, lab, s(c === state.col ? C.bg : C.sub, c === state.col ? C.accent : C.bg, { bold: c === state.col })) + 1
    }
  } else [cw, , cd, , ce] = split(main, "columns", [-3, 1, -4, 1, -3])
  const hubBusy = state.rexState === "working" || state.hub?.status === "busy"
  const lost = (a: Agent) => a.finished && !a.reported && !hubBusy
  const unseen = state.agents.filter(lost).length
  column(frame, cw!, "waiting", `WAITING ON YOU · ${state.waitingCount}${state.waiting.length > state.waitingCount ? ` + ${state.waiting.length - state.waitingCount} yours` : ""}`, state.waiting.map((w, i) => ({ glyph: i < state.waitingCount ? "◆" : "◇", color: i < state.waitingCount ? C.amber : C.sub, title: w.text, sub: w.meta ?? w.source })), s)
  column(frame, cd!, "delegated", `DELEGATED · ${state.agents.length}${unseen ? ` · ⚠ ${unseen} not reported` : ""}`, state.agents.map((a) => {
    const bad = lost(a), who = HUB!.label
    return {
      glyph: !a.finished ? "●" : bad ? "⚠" : a.reported ? "✓" : "◐",
      color: !a.finished ? C.blue : bad ? C.amber : a.seen ? C.faint : C.green,
      title: a.desc || a.id,
      sub: `${a.type || "agent"} · ${a.launched ? ago(Date.parse(a.launched)) + " ago" : ""} · ${!a.finished ? "running" : bad ? `done — ${who} never reported it` : !a.reported ? `done — ${who} is on it` : a.inLedger ? "in ledger" : `${who} reported it${a.seen ? " · you read it" : ""}`}`,
    }
  }), s)
  column(frame, ce!, "elsewhere", `ELSEWHERE · ${state.peers.length}`, [
    ...state.running.map((r) => ({ glyph: "→", color: C.sub, title: r.text, sub: r.meta ?? "" })),
    ...state.peers.map((p) => ({
      glyph: p.status === "waiting" ? "◆" : p.status === "busy" ? "●" : "○",
      color: p.status === "waiting" ? C.amber : p.status === "busy" ? C.blue : C.faint,
      title: p.name, sub: `${p.status === "waiting" ? "waiting for " + (p.waitingFor ?? "you") : p.status}${p.since ? " " + ago(p.since) : ""}${p.ctx >= 0 ? ` · ctx ${Math.round(p.ctx)}%` : ""}`,
    })),
  ], s)

  if (detailRow) {
    const dx = text(frame, 1, detail.y, detailRow.glyph + " ", s(detailRow.color, C.bg, { bold: true }))
    text(frame, dx, detail.y, truncate(`${detailRow.title}  —  ${detailRow.sub}`, W - dx - 1), s(C.sub))
  }
  detailRow = undefined
  const keys = Object.entries(HUB!.commands ?? {}).map(([k, c]) => `${k} ${c.label}`).join("  ")
  const help = `tab column  ↑↓ move  ⏎ open  x read/unread  h jump to hub  ${keys}  Q quit`
  text(frame, 1, foot.y, truncate(help, W - 2), s(C.faint))
  if (state.flash) text(frame, Math.max(help.length + 3, W - state.flash.length - 1), foot.y, truncate(state.flash, Math.max(0, W - help.length - 4)), s(state.flashBad ? C.amber : C.accent, C.bg, { bold: true }))
}

type Row = { glyph: string; color: number; title: string; sub: string }
let detailRow: Row | undefined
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
  if (!rows.length) text(frame, r.x + 2, r.y + 2, col === "delegated" ? (state.hub ? "nothing delegated yet" : "hub not running") : "nothing here", s(C.faint, C.panel))
  if (rows.length > fit) text(frame, r.x + r.columns - 10, r.y + r.rows - 1, `${off + 1}-${Math.min(rows.length, off + fit)}/${rows.length}`, s(C.faint, C.panel))
}

function drawReader(frame: Frame, main: any, foot: any, s: (fg: number, bg?: number, e?: object) => number) {
  const rd = state.reader!
  paint(frame, main, s(C.text, C.panel))
  text(frame, main.x + 2, main.y, truncate(rd.title, main.columns - 4), s(C.accent, C.panel, { bold: true }))
  rd.lines.slice(rd.offset, rd.offset + main.rows - 2).forEach((l, i) => text(frame, main.x + 2, main.y + 2 + i, truncate(l, main.columns - 4), s(C.text, C.panel)))
  text(frame, 1, foot.y, `↑↓ scroll  x mark read  esc back   ${rd.offset + 1}/${rd.lines.length}`, s(C.faint))
}

function openSelected() {
  const i = state.cursor[state.col]
  if (state.col === "delegated") {
    const a = state.agents[i]
    if (!a) return
    const body = a.finished ? (a.result || "(finished, no text result found)") : "Still running."
    state.reader = { title: `${a.desc} · ${a.type} · ${a.id}`, lines: wrap(body, 100), offset: 0 }
    if (a.finished && !a.seen) { toggleSeen(a.id); a.seen = true }
  } else if (state.col === "waiting") {
    const w = state.waiting[i]
    if (w) state.reader = { title: w.meta ?? w.source, lines: wrap(w.text, 100), offset: 0 }
  } else {
    const peers = state.peers, run = state.running
    if (i < run.length) state.reader = { title: run[i]!.meta ?? "", lines: wrap(run[i]!.text, 100), offset: 0 }
    else { const p = peers[i - run.length]; if (p) void jumpPid(p.pid) }
  }
  app.redraw()
}

async function jumpPid(pid: number) {
  const p = await findPane(pid)
  if (!p) return say("pane not found", true)
  await sh("rex", ["focus", "-s", p.session, p.block]); say("→ jumped")
}

const COLS: Col[] = ["waiting", "delegated", "elsewhere"]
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
      else if (key.text === "x") { const a = state.agents[state.cursor.delegated]; if (a) { toggleSeen(a.id); a.seen = seen.has(a.id) } }
      else return false
      return true
    }
    const n = state.col === "waiting" ? state.waiting.length : state.col === "delegated" ? state.agents.length : state.running.length + state.peers.length
    if (matchesShortcut(key, "tab")) state.col = COLS[(COLS.indexOf(state.col) + 1) % 3]!
    else if (matchesShortcut(key, "shift+tab")) state.col = COLS[(COLS.indexOf(state.col) + 2) % 3]!
    else if (matchesShortcut(key, "right")) state.col = COLS[Math.min(2, COLS.indexOf(state.col) + 1)]!
    else if (matchesShortcut(key, "left")) state.col = COLS[Math.max(0, COLS.indexOf(state.col) - 1)]!
    else if (matchesShortcut(key, "down") || key.text === "j") state.cursor[state.col] = Math.min(Math.max(0, n - 1), state.cursor[state.col] + 1)
    else if (matchesShortcut(key, "up") || key.text === "k") state.cursor[state.col] = Math.max(0, state.cursor[state.col] - 1)
    else if (matchesShortcut(key, "enter")) openSelected()
    else if (key.text === "x" && state.col === "delegated") { const a = state.agents[state.cursor.delegated]; if (a) { toggleSeen(a.id); a.seen = seen.has(a.id) } }
    else if (key.text === "h") void jumpHub()
    else if (key.text === "Q") app.exit(0)
    else if (HUB!.commands?.[key.text]) void send(key.text)
    else return false
    return true
  },
})

void scan()
setInterval(() => void scan(), 3000)
setInterval(() => app.redraw(), 1000)
