// rexdeck agents — one card per agent pane across every Rex session. Built on vercel-labs/tui.
//
// Data: `rex ls`, then `rex do -s S snapshot.lua` per session (one Lua call returns every
// terminal pane with its program_status, title and tab). Polled every 2 s.
// Keys: ↑↓/jk move · enter or click jump · z jump+zoom · a all panes · r refresh · q quit
// Jump errors are shown in the footer and appended to board.log beside this file.

import { execFile } from "node:child_process"
import { moveSelf } from "../place.ts"
import { appendFileSync, mkdirSync, readdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join } from "node:path"
import { matchesShortcut, runApp, split, text, paint, truncate, type Frame } from "tui"

// tui reads a plain number as a 256-palette index; truecolor must be "#rrggbb".
const hex = (n?: number) => (n === undefined ? undefined : (`#${n.toString(16).padStart(6, "0")}` as `#${string}`))
import { CLI, opt, SRC, STATE_DIR } from "../config.ts"
// --session NAME|ID: show only one Rex session (for demos and screenshots).
const ONLY = opt("--session")[0]
const SNAPSHOT = join(SRC, "lua/snapshot.lua")
const LOG = join(STATE_DIR, "agents.log")
const POLL_MS = 2000
const SELF = process.env.REX_BLOCK ?? ""

type StatusRecord = { state?: string; kind?: string; msg?: string; app?: string; updated_at?: string; progress?: number | null }
type Pane = {
  session_id: string; session: string; window_id: string; window: string
  block_id: string; active_window: boolean; focused: boolean
  title?: { title?: string }; status?: { records?: StatusRecord[] | Record<string, never> }
}
type Row = { pane: Pane; rec?: StatusRecord; state: string; title: string; app: string; project: string; ctx: number; stale: boolean; color?: number }

// Claude Code's /color choice is saved in the transcript as "agentColor". Cached; re-read every 30 s.
const SESSION_COLORS: Record<string, number> = { red: 0xff6b6b, blue: 0x5fa8ff, green: 0x5fd38d, yellow: 0xf5d061, purple: 0xb48cff, orange: 0xff9f43, pink: 0xff7eb6, cyan: 0x4dd8e6 }
const colorCache = new Map<string, { at: number; color?: number }>()
function sessionColor(sessionId: string): number | undefined {
  const hit = colorCache.get(sessionId)
  if (hit && Date.now() - hit.at < 30_000) return hit.color
  let color: number | undefined
  try {
    const root = join(homedir(), ".claude/projects")
    for (const d of readdirSync(root)) {
      let t = ""
      try { t = readFileSync(join(root, d, `${sessionId}.jsonl`), "utf8") } catch { continue }
      const all = [...t.matchAll(/"agentColor":"(\w+)"/g)]
      color = SESSION_COLORS[all.at(-1)?.[1] ?? ""]
      break
    }
  } catch {}
  colorCache.set(sessionId, { at: Date.now(), color })
  return color
}

// Palette: dark surfaces, one accent per meaning.
const C = {
  bg: 0x0b0d10, card: 0x14171c, cardSel: 0x1c2633, text: 0xeceff4, sub: 0x9aa3ae,
  faint: 0x5b6470, rule: 0x232830, accent: 0x7cc4ff,
}
const STATE: Record<string, { color: number; glyph: string; rank: number; word: string }> = {
  blocked: { color: 0xffb224, glyph: "◆", rank: 0, word: "NEEDS YOU" },
  error: { color: 0xff6166, glyph: "✖", rank: 1, word: "ERROR" },
  working: { color: 0x52a8ff, glyph: "●", rank: 2, word: "WORKING" },
  done: { color: 0x62c073, glyph: "✓", rank: 3, word: "DONE" },
  idle: { color: 0x7a8490, glyph: "○", rank: 4, word: "IDLE" },
  shell: { color: 0x4a515b, glyph: "·", rank: 5, word: "SHELL" },
}
const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]

const state = {
  rows: [] as Row[],
  cursor: 0,
  offset: 0,
  showAll: false,
  lastPoll: 0,
  error: "",
  flash: "",
  flashBad: false,
  tick: 0,
  hit: [] as { y0: number; y1: number; index: number }[],
}

function log(line: string) {
  try { mkdirSync(STATE_DIR, { recursive: true }); appendFileSync(LOG, `${new Date().toISOString()} ${line}\n`) } catch {}
}

function rex(args: string[]): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile("rex", args, { timeout: 8000, maxBuffer: 8 << 20 }, (err, out, errOut) =>
      err ? reject(new Error(`rex ${args[0]}${args[1] ? " " + args[1] : ""}: ${(errOut || err.message).trim().split("\n")[0]}`)) : resolve(out),
    ),
  )
}

const alerted = new Set<string>()
async function poll() {
  try {
    const all = (JSON.parse(await rex(["ls", "--json"])) as { sessions: { session_id: string; label?: string; name?: string }[] }).sessions
    const sessions = ONLY ? all.filter((s) => s.session_id === ONLY || s.session_id.endsWith(ONLY) || s.label === ONLY || s.name === ONLY) : all
    const perSession = await Promise.all(
      sessions.map((s) =>
        rex(["do", "-s", s.session_id, SNAPSHOT, `sid=${s.session_id}`, "--json"])
          .then((o) => JSON.parse(o) as Pane[] | Record<string, never>)
          .then((p) => (Array.isArray(p) ? p : []))
          .catch((e) => { log(`snapshot ${s.session_id}: ${e.message}`); return [] as Pane[] }),
      ),
    )
    const keep = visible()[state.cursor]?.pane.block_id
    state.rows = perSession.flat().filter((p) => p.block_id !== SELF).map(toRow).sort(byUrgency)
    if (keep) {
      const i = visible().findIndex((r) => r.pane.block_id === keep)
      if (i >= 0) state.cursor = i
    }
    state.error = ""
    // Alert (bell + desktop notification) the first time a pane starts waiting on you.
    const blocked = state.rows.filter((r) => r.state === "blocked")
    const fresh = blocked.filter((r) => !alerted.has(r.pane.block_id + (r.rec?.updated_at ?? "")))
    for (const r of blocked) alerted.add(r.pane.block_id + (r.rec?.updated_at ?? ""))
    if (fresh.length && state.lastPoll) process.stdout.write(`\x07\x1b]9;rexdeck: ${fresh[0]!.title.replace(/[\x00-\x1f]/g, " ").slice(0, 80)} needs you\x07`)
  } catch (e) {
    state.error = (e as Error).message
  }
  state.lastPoll = Date.now()
  app.redraw()
}

// Claude Code's own registry: ~/.claude/sessions/<pid>.json has the session name and cwd.
function claudeSession(pid?: number): { name?: string; cwd?: string; sessionId?: string } {
  if (!pid) return {}
  try { return JSON.parse(readFileSync(join(homedir(), ".claude/sessions", `${pid}.json`), "utf8")) } catch { return {} }
}

function toRow(pane: Pane): Row {
  const recs = Array.isArray(pane.status?.records) ? pane.status.records : []
  const rec = recs.find((r) => r.app === "claude-code") ?? recs[0]
  const pid = (rec as any)?.owner?.pid ?? (pane.title as any)?.owner?.pid
  const cs = claudeSession(pid)
  const app = rec?.app === "claude-code" || cs.name ? "claude" : (rec as any)?.effective_app || (rec as any)?.owner?.name || "shell"
  const title = cs.name || pane.title?.title || (app !== "shell" ? `${app} (untitled)` : pane.window || "shell")
  const project = cs.cwd ? basename(cs.cwd) : ""
  // Real context % from the status line's file: ~/.claude/.ctx/<sessionId> = "<shown%> <real%> <epoch>".
  let ctx = -1
  let stale = false
  if (cs.sessionId) try {
    const v = readFileSync(join(homedir(), ".claude/.ctx", cs.sessionId), "utf8").trim().split(/\s+/)
    ctx = Number(v[1]) // v[0] = room left before auto-compact, v[1] = % of the window used, v[2] = epoch
    stale = Date.now() / 1000 - Number(v[2]) > 1800 // the status line hasn't redrawn in 30 min
  } catch {}
  const color = cs.sessionId ? sessionColor(cs.sessionId) : undefined
  return { pane, rec, state: rec ? (STATE[rec.state ?? ""] ? rec.state! : "idle") : "shell", title, app, project, ctx, stale, color }
}

function byUrgency(a: Row, b: Row) {
  return STATE[a.state]!.rank - STATE[b.state]!.rank || (b.rec?.updated_at ?? "").localeCompare(a.rec?.updated_at ?? "")
}

const visible = () => (state.showAll ? state.rows : state.rows.filter((r) => r.state !== "shell"))

function ago(iso?: string) {
  if (!iso) return ""
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000)
  if (s < 60) return `${Math.floor(s)}s ago`
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86400)}d ago`
}

function say(msg: string, bad = false) {
  state.flash = msg
  state.flashBad = bad
  if (bad) log(msg)
  app.redraw()
}

async function jump(zoom: boolean) {
  const row = visible()[state.cursor]
  if (!row) return
  const { session_id, window_id, block_id } = row.pane
  try {
    // 1. Make each Rex app show that session and tab. 2. Focus the pane inside it.
    const { clients } = JSON.parse(await rex(["client", "ls", "--json"])) as { clients: { client_id: string; info?: { kind?: string; label?: string } }[] }
    const apps = clients.filter((c) => c.info?.kind === "app")
    const results = await Promise.allSettled(
      apps.map((c) => rex(["-C", c.client_id, "do", "session.select", `session_id=${session_id}`, `window_id=${window_id}`])),
    )
    const failed = results.flatMap((r, i) => (r.status === "rejected" ? [`${apps[i]!.info?.label ?? "app"}: ${(r.reason as Error).message}`] : []))
    await rex(["focus", "-s", session_id, block_id])
    if (zoom) await rex(["zoom", "-s", session_id, block_id, "--on"])
    if (!apps.length) say("focused, but no Rex app is connected to show it", true)
    else if (failed.length === apps.length) say(`app didn't switch — ${failed[0]}`, true)
    else say(`→ ${row.title}`)
  } catch (e) {
    say(`jump failed — ${(e as Error).message}`, true)
  }
}

// Opens context.ts for the selected agent in a split beside the board.
async function openContext() {
  const row = visible()[state.cursor]
  const pid = (row?.rec as any)?.owner?.pid ?? (row?.pane.title as any)?.owner?.pid
  if (!pid) return say("no Claude process on this card", true)
  try {
    await rex(["split", "-b", SELF, "--split=right", "--ratio", "60", "--", process.execPath, CLI, "context", String(pid)])
    say(`context → ${row!.title}`)
  } catch (e) {
    say(`context failed — ${(e as Error).message}`, true)
  }
}

function view(frame: Frame) {
  state.tick++
  const W = frame.rect.columns
  const s = (fg: number, bg?: number, extra: object = {}) => frame.styles.style({ fg: hex(fg), bg: hex(bg), ...extra })
  paint(frame, frame.rect, s(C.text, C.bg))
  const [header, gap, body, detail, footer] = split(frame.rect, "rows", [1, 1, -1, 2, 1])
  const rows = visible()
  if (state.cursor >= rows.length) state.cursor = Math.max(0, rows.length - 1)

  // Header: name + one pill per state with a count.
  let x = text(frame, 1, header.y, " REX ", s(C.bg, C.accent, { bold: true })) + 1
  x = text(frame, x, header.y, "agents", s(C.sub, C.bg)) + 3
  for (const k of ["blocked", "error", "working", "done", "idle"]) {
    const n = state.rows.filter((r) => r.state === k).length
    if (!n) continue
    x = text(frame, x, header.y, ` ${STATE[k]!.glyph} ${n} ${STATE[k]!.word.toLowerCase()} `, s(STATE[k]!.color, C.card, { bold: k === "blocked" })) + 1
  }
  const live = state.error ? `⚠ ${state.error}` : `${SPIN[Math.floor(Date.now() / 120) % SPIN.length]} live`
  text(frame, Math.max(x + 1, W - live.length - 1), header.y, live, s(state.error ? 0xff6166 : C.faint, C.bg))
  text(frame, 0, gap.y, "─".repeat(W), s(C.rule, C.bg))

  // Body: two-line cards. Line 1: status chip · title · age. Line 2: session › tab · activity.
  const CARD = 3 // two lines + spacer
  const fit = Math.max(1, Math.floor(body.rows / CARD))
  if (state.cursor < state.offset) state.offset = state.cursor
  if (state.cursor >= state.offset + fit) state.offset = state.cursor - fit + 1
  state.hit = []
  for (let i = state.offset; i < rows.length && i < state.offset + fit; i++) {
    const r = rows[i]!
    const st = STATE[r.state]!
    const sel = i === state.cursor
    const y = body.y + (i - state.offset) * CARD
    const bg = sel ? C.cardSel : C.card
    paint(frame, { x: 1, y, columns: W - 2, rows: 2 }, s(C.text, bg))
    text(frame, 1, y, "▌", s(st.color, bg))
    text(frame, 1, y + 1, "▌", s(st.color, bg))
    const pulse = r.state === "working" ? SPIN[Math.floor(Date.now() / 120) % SPIN.length]! : st.glyph
    const chip = ` ${pulse} ${st.word} `
    let cx = text(frame, 3, y, chip, s(r.state === "blocked" ? C.bg : st.color, r.state === "blocked" ? st.color : bg, { bold: true })) + 1
    const age = ago(r.rec?.updated_at)
    if (r.color) cx = text(frame, cx, y, "● ", s(r.color, bg, { bold: true }))
    text(frame, cx, y, truncate(r.title, Math.max(4, W - cx - age.length - 27)), s(r.color ?? C.text, bg, { bold: true }))
    text(frame, W - age.length - 3, y, age, s(C.faint, bg))
    if (r.ctx >= 0) {
      // ctx gauge: 10 cells, amber from 60%, red from 75% (common relay lines)
      const col = r.stale ? 0x4a515b : r.ctx >= 75 ? 0xff6166 : r.ctx >= 60 ? 0xffb224 : 0x0ac7b4
      const filled = Math.max(1, Math.round(r.ctx / 10))
      const gx = W - age.length - 3 - 20
      text(frame, gx, y, "ctx ", s(C.faint, bg))
      text(frame, gx + 4, y, "▮".repeat(filled), s(col, bg))
      text(frame, gx + 4 + filled, y, "▯".repeat(10 - filled), s(C.rule, bg))
      text(frame, gx + 15, y, `${String(Math.round(r.ctx)).padStart(2)}%`, s(col, bg, { bold: r.ctx >= 60 }))
    }
    const where = `${r.app !== "claude" ? r.app + " · " : ""}${r.project ? r.project + " · " : ""}tab ${r.pane.window}`
    cx = text(frame, 5, y + 1, truncate(where, 34), s(C.faint, bg)) + 2
    const kind = r.state === "blocked" && r.rec?.kind ? `waiting for ${r.rec.kind} · ` : ""
    const msg = kind + (r.rec?.msg ?? (r.state === "shell" ? "" : "—"))
    if (msg && cx < W - 4) text(frame, cx, y + 1, truncate(msg, W - cx - 3), s(r.state === "working" ? C.sub : C.faint, bg, { italic: true }))
    if (sel) text(frame, W - 2, y, "◂", s(C.accent, bg, { bold: true }))
    state.hit.push({ y0: y, y1: y + 1, index: i })
  }
  if (!rows.length) text(frame, 3, body.y + 1, state.lastPoll ? "No agent panes right now. Press a to list every pane." : "Reading Rex…", s(C.sub, C.bg))
  if (rows.length > fit) text(frame, W - 18, body.y + body.rows - 1, ` ${state.offset + 1}–${Math.min(rows.length, state.offset + fit)} of ${rows.length} `, s(C.faint, C.card))

  // Detail strip for the selected card: full activity text.
  const cur = rows[state.cursor]
  text(frame, 0, detail.y, "─".repeat(W), s(C.rule, C.bg))
  if (cur) {
    const full = cur.rec?.msg ? cur.rec.msg : cur.state === "shell" ? "plain shell" : "no activity reported"
    text(frame, 1, detail.y + 1, truncate(`${cur.app}${cur.project ? " in " + cur.project : ""} · Rex: ${cur.pane.session} › ${cur.pane.window} — ${full}`, W - 2), s(C.sub, C.bg))
  }

  const help = "↑↓ move  ⏎/click jump  z zoom  c context  b builders  a " + (state.showAll ? "agents" : "all") + "  r refresh  v move  q quit"
  text(frame, 1, footer.y, help, s(C.faint, C.bg))
  if (state.flash) {
    const room = W - help.length - 4
    if (room > 8) text(frame, W - Math.min(room, state.flash.length) - 1, footer.y, truncate(state.flash, room), s(state.flashBad ? 0xff6166 : C.accent, C.bg, { bold: true }))
  }
}

const app = runApp({
  view,
  mouse: true,
  keys: (key) => {
    const n = visible().length
    if (key.name === "mouse" && key.mouse) {
      const m = key.mouse
      if (m.action === "scroll-up") state.cursor = Math.max(0, state.cursor - 1)
      else if (m.action === "scroll-down") state.cursor = Math.min(n - 1, state.cursor + 1)
      else if (m.action === "press" && m.button === "left") {
        const h = state.hit.find((h) => m.y >= h.y0 && m.y <= h.y1)
        if (!h) return false
        state.cursor = h.index
        void jump(false) // one click on a card jumps to it
      } else return false
      return true
    }
    if (matchesShortcut(key, "up") || key.text === "k") state.cursor = Math.max(0, state.cursor - 1)
    else if (matchesShortcut(key, "down") || key.text === "j") state.cursor = Math.min(n - 1, state.cursor + 1)
    else if (matchesShortcut(key, "enter") || matchesShortcut(key, "return")) void jump(false)
    else if (key.text === "z") void jump(true)
    else if (key.text === "c") void openContext()
    else if (key.text === "b") void rex(["split", "-b", SELF, "--split=below", "--ratio", "60", "--", process.execPath, CLI, "builders"]).then(() => say("builders board opened"), (e) => say(`builders failed — ${e.message}`, true))
    else if (key.text === "a") { state.showAll = !state.showAll; state.cursor = 0; state.offset = 0 }
    else if (key.text === "r") void poll()
    else if (key.text === "q") app.exit(0)
    else if (key.text === "v") say(moveSelf("agents", process.argv.slice(2), () => app.exit(0)))
    else return false
    return true
  },
})

void poll()
setInterval(poll, POLL_MS)
setInterval(() => app.redraw(), 120) // spinner + "ago" stay live
