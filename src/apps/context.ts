// rexdeck context — live context/token viewer for one Claude Code session. Built on vercel-labs/tui.
// Usage: rexdeck context [pid | session-id]   (default: newest transcript)
// Reads ~/.claude/sessions/<pid>.json → sessionId → ~/.claude/projects/*/<sessionId>.jsonl.
// Real numbers: per-call token usage (input + cache read + cache write = what the model saw).
// Estimates: tool-result sizes (chars/4) and the "baseline" (first call = system prompt + tools + memory).

import { readFileSync, readdirSync, statSync, existsSync } from "node:fs"
import { homedir } from "node:os"
import { join, basename } from "node:path"
import { runApp, split, text, paint, truncate, type Frame } from "tui"

// tui reads a plain number as a 256-palette index; truecolor must be "#rrggbb".
const hex = (n?: number) => (n === undefined ? undefined : (`#${n.toString(16).padStart(6, "0")}` as `#${string}`))
const HOME = homedir()
let arg = process.argv[2]
// A Rex block id (from the ctrl+b c binding): resolve the Claude process running in that pane.
if (arg?.startsWith("block:")) {
  try {
    const { execFileSync } = await import("node:child_process")
    const st = JSON.parse(execFileSync("rex", ["block", "call", "-b", arg, "program_status"], { encoding: "utf8" }))
    const rec = (st.records ?? []).find((r: any) => r.app === "claude-code") ?? st.records?.[0]
    arg = rec?.owner?.pid ? String(rec.owner.pid) : undefined
  } catch { arg = undefined }
}

function findTranscript(): { path: string; name: string } {
  let sid = arg
  let name = ""
  if (arg && /^\d+$/.test(arg)) {
    const reg = JSON.parse(readFileSync(join(HOME, ".claude/sessions", `${arg}.json`), "utf8"))
    sid = reg.sessionId
    name = reg.name ?? ""
  }
  const projects = join(HOME, ".claude/projects")
  let best = { path: "", mtime: 0 }
  for (const dir of readdirSync(projects)) {
    const d = join(projects, dir)
    if (sid) {
      const p = join(d, `${sid}.jsonl`)
      if (existsSync(p)) return { path: p, name }
      continue
    }
    for (const f of readdirSync(d)) {
      if (!f.endsWith(".jsonl")) continue
      const m = statSync(join(d, f)).mtimeMs
      if (m > best.mtime) best = { path: join(d, f), mtime: m }
    }
  }
  if (!best.path) throw new Error(`no transcript found for ${arg}`)
  return { path: best.path, name }
}

type Turn = { n: number; ctx: number; out: number; at: string; tools: string[]; side?: boolean }
type Event = { turn: number; text: string; delta: number; kind: "big" | "compact" | "user" }
const model = { sid: "", realPct: -1, name: "", title: "", window: 200_000, turns: [] as Turn[], byTool: new Map<string, { tokens: number; calls: number }>(),
  biggest: [] as { turn: number; label: string; tokens: number }[], events: [] as Event[], userTok: 0, outTok: 0, baseline: 0, size: 0, err: "" }

const est = (s: string) => Math.round(s.length / 4)
const short = (h: string) => (h.startsWith("~") || h.startsWith("/") ? basename(h) : h).replace(/\s+/g, " ")
const fmt = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : `${n}`)

function load(path: string) {
  const size = statSync(path).size
  if (size === model.size) return false
  model.size = size
  const seen = new Set<string>()
  const toolName = new Map<string, { name: string; hint: string }>()
  const turns: Turn[] = []
  const byTool = new Map<string, { tokens: number; calls: number }>()
  const biggest: typeof model.biggest = []
  const events: Event[] = []
  let userTok = 0, outTok = 0, pendingTools: string[] = []
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line) continue
    let o: any
    try { o = JSON.parse(line) } catch { continue }
    if (o.type === "custom-title" || o.type === "ai-title") model.title = o.customTitle ?? o.aiTitle ?? o.title ?? model.title
    if (o.type === "system" && /compact/.test(o.subtype ?? "")) events.push({ turn: turns.length, text: "compacted", delta: 0, kind: "compact" })
    const msg = o.message
    if (!msg) continue
    if (o.type === "assistant") {
      for (const c of msg.content ?? []) if (c.type === "tool_use") {
        const inp = c.input ?? {}
        const hint = inp.file_path ?? inp.command ?? inp.pattern ?? inp.url ?? inp.description ?? inp.query ?? ""
        toolName.set(c.id, { name: c.name, hint: String(hint).replace(HOME, "~") })
        pendingTools.push(c.name)
      }
      if (msg.usage && msg.id && !seen.has(msg.id)) {
        seen.add(msg.id)
        const u = msg.usage
        const ctx = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
        if (msg.model && !msg.model.startsWith("<")) model.name = msg.model
        const prev = turns.at(-1), prev2 = turns.at(-2)
        if (prev && prev2 && prev.ctx > prev2.ctx * 1.6 && ctx < prev.ctx * 0.6 && Math.abs(ctx - prev2.ctx) < prev2.ctx * 0.25) {
          // one call far above both neighbours: a side call (advisor/review) that carried extra context — not a compaction
          events.push({ turn: turns.length, text: `side call carried ${fmt(prev.ctx)} (advisor/review?)`, delta: prev.ctx - prev2.ctx, kind: "user" })
          prev.side = true
        } else if (prev && ctx < prev.ctx * 0.6 && prev.ctx > 30_000) events.push({ turn: turns.length + 1, text: `context dropped ${fmt(prev.ctx)} → ${fmt(ctx)} (compact)`, delta: ctx - prev.ctx, kind: "compact" })
        turns.push({ n: turns.length + 1, ctx, out: u.output_tokens ?? 0, at: o.timestamp ?? "", tools: [] })
        outTok += u.output_tokens ?? 0
      }
    }
    if (o.type === "user") {
      const content = typeof msg.content === "string" ? [{ type: "text", text: msg.content }] : msg.content ?? []
      for (const c of content) {
        if (c.type === "tool_result") {
          const body = typeof c.content === "string" ? c.content : (c.content ?? []).map((x: any) => x.text ?? (x.type === "image" ? "x".repeat(6000) : "")).join("")
          const t = est(body)
          const tool = toolName.get(c.tool_use_id) ?? { name: "tool", hint: "" }
          const key = tool.name.replace(/^mcp__([^_]+(?:_[^_]+)*)__/, "mcp:$1 ").slice(0, 40)
          const agg = byTool.get(key) ?? { tokens: 0, calls: 0 }
          agg.tokens += t; agg.calls++
          byTool.set(key, agg)
          biggest.push({ turn: turns.length, label: `${tool.name.replace(/^mcp__/, "")}${tool.hint ? " " + short(tool.hint).slice(0, 60) : ""}`, tokens: t })
          if (t > 4000) events.push({ turn: turns.length, text: `${tool.name.replace(/^mcp__/, "")} ${tool.hint ? short(tool.hint).slice(0, 40) : ""}`, delta: t, kind: "big" })
        } else if (c.type === "text" && !o.isMeta && typeof c.text === "string" && !c.text.startsWith("<")) {
          userTok += est(c.text)
          if (est(c.text) > 1500) events.push({ turn: turns.length, text: "long user message / paste", delta: est(c.text), kind: "user" })
        }
      }
    }
  }
  const peak = Math.max(0, ...turns.filter((t) => !t.side).map((t) => t.ctx))
  model.window = /\[1m\]|1m/i.test(model.name) || peak > 200_000 ? 1_000_000 : 200_000
  Object.assign(model, { turns, byTool, events, userTok, outTok, baseline: turns[0]?.ctx ?? 0, biggest: biggest.sort((a, b) => b.tokens - a.tokens).slice(0, 12) })
  return true
}

// ── drawing ──────────────────────────────────────────────────────────────────────────────
const C = { bg: 0x0b0d10, panel: 0x12151a, rule: 0x232830, text: 0xeceff4, sub: 0x9aa3ae, faint: 0x5b6470,
  teal: 0x0ac7b4, blue: 0x52a8ff, amber: 0xffb224, red: 0xff6166, green: 0x62c073, violet: 0xb18cff }
const BARS = " ▁▂▃▄▅▆▇█"

function box(frame: Frame, r: { x: number; y: number; columns: number; rows: number }, title: string) {
  const s = (fg: number, bg = C.panel, extra = {}) => frame.styles.style({ fg: hex(fg), bg: hex(bg), ...extra })
  paint(frame, r, s(C.text))
  text(frame, r.x + 1, r.y, title.toUpperCase(), s(C.faint, C.panel, { bold: true }))
  return { x: r.x + 1, y: r.y + 1, columns: r.columns - 2, rows: r.rows - 1 }
}

function view(frame: Frame) {
  const W = frame.rect.columns
  const s = (fg: number, bg = C.bg, extra = {}) => frame.styles.style({ fg: hex(fg), bg: hex(bg), ...extra })
  paint(frame, frame.rect, s(C.text))
  const turns = model.turns
  const last = turns.at(-1)
  const ctx = last?.ctx ?? 0
  if (model.realPct > 0 && ctx) model.window = [200_000, 1_000_000].sort((a, b) => Math.abs((ctx / a) * 100 - model.realPct) - Math.abs((ctx / b) * 100 - model.realPct))[0]!
  const pct = model.realPct >= 0 ? model.realPct / 100 : ctx / model.window
  const [head, stats, gauge, , main, foot] = split(frame.rect, "rows", [1, 2, 2, 1, -1, 1])

  let x = text(frame, 1, head.y, " CONTEXT ", s(C.bg, C.teal, { bold: true })) + 1
  x = text(frame, x, head.y, truncate(model.title || "claude code session", Math.max(10, W - x - 30)), s(C.text, C.bg, { bold: true })) + 2
  text(frame, Math.max(x, W - model.name.length - 2), head.y, model.name, s(C.faint))

  // Stats row.
  const cells: [string, string, number][] = [
    ["IN CONTEXT", `${fmt(ctx)} / ${fmt(model.window)}`, C.text],
    [model.realPct >= 0 ? "USED (status line)" : "USED (est.)", `${(pct * 100).toFixed(1)}%`, pct > 0.8 ? C.red : pct > 0.6 ? C.amber : C.green],
    ["API CALLS", `${turns.length}`, C.text],
    ["OUTPUT", fmt(model.outTok), C.text],
    ["BASELINE", fmt(model.baseline), C.sub],
  ]
  const cw = Math.floor((W - 2) / cells.length)
  cells.forEach(([k, v, col], i) => {
    text(frame, 1 + i * cw, stats.y, k, s(C.faint))
    text(frame, 1 + i * cw, stats.y + 1, v, s(col, C.bg, { bold: true }))
  })

  // Gauge: baseline | tool results | conversation, scaled to the window.
  const gw = W - 2
  const toolTok = [...model.byTool.values()].reduce((a, b) => a + b.tokens, 0)
  const segs: [number, number][] = [
    [Math.min(model.baseline, ctx), C.violet],
    [Math.min(toolTok, Math.max(0, ctx - model.baseline)), C.teal],
    [Math.max(0, ctx - model.baseline - toolTok), C.blue],
  ]
  let gx = 1
  for (const [tok, col] of segs) {
    const w = Math.round((tok / model.window) * gw)
    if (w > 0) text(frame, gx, gauge.y, "█".repeat(Math.min(w, gw - gx + 1)), s(col))
    gx += w
  }
  if (gx <= gw) text(frame, gx, gauge.y, "░".repeat(gw - gx + 1), s(C.rule))
  let lx = text(frame, 1, gauge.y + 1, "■ ", s(C.violet)); lx = text(frame, lx, gauge.y + 1, "baseline (system, tools, memory)  ", s(C.sub))
  lx = text(frame, lx, gauge.y + 1, "■ ", s(C.teal)); lx = text(frame, lx, gauge.y + 1, "tool results (est.)  ", s(C.sub))
  lx = text(frame, lx, gauge.y + 1, "■ ", s(C.blue)); text(frame, lx, gauge.y + 1, "conversation + other", s(C.sub))

  // Main: left = by tool + biggest items, right = context over turns + events.
  const [left, , right] = split(main, "columns", [-1, 1, -1])
  const [byToolR, , bigR] = split(left, "rows", [-1, 1, -1])
  const [chartR, , evR] = split(right, "rows", [-1, 1, -1])

  // By tool.
  let r = box(frame, byToolR, "where tokens go — tool results by tool (est.)")
  const tools = [...model.byTool.entries()].sort((a, b) => b[1].tokens - a[1].tokens)
  const maxT = tools[0]?.[1].tokens ?? 1
  const nameW = Math.min(26, Math.floor(r.columns * 0.4))
  tools.slice(0, r.rows).forEach(([k, v], i) => {
    const y = r.y + i
    text(frame, r.x, y, truncate(k, nameW - 1), s(C.text, C.panel))
    const bw = Math.max(1, Math.round((v.tokens / maxT) * (r.columns - nameW - 16)))
    text(frame, r.x + nameW, y, "━".repeat(bw), s(C.teal, C.panel))
    text(frame, r.x + r.columns - 14, y, `${fmt(v.tokens).padStart(6)} ×${v.calls}`, s(C.sub, C.panel))
  })

  // Biggest single items.
  r = box(frame, bigR, "biggest single results")
  model.biggest.slice(0, r.rows).forEach((b, i) => {
    const y = r.y + i
    text(frame, r.x, y, `t${String(b.turn).padStart(3)}`, s(C.faint, C.panel))
    text(frame, r.x + 6, y, truncate(b.label, r.columns - 16), s(C.text, C.panel))
    text(frame, r.x + r.columns - 8, y, fmt(b.tokens).padStart(7), s(b.tokens > 8000 ? C.amber : C.sub, C.panel))
  })

  // Context over turns: one column per call (resampled), eighth-block bars.
  r = box(frame, chartR, `context over api calls — ${turns.length} calls`)
  const cols = Math.max(1, r.columns - 7)
  const h = Math.max(1, r.rows - 1)
  const top = Math.max(model.window * 0.25, ...turns.map((t) => t.ctx))
  for (let i = 0; i < cols && turns.length; i++) {
    const t = turns[Math.min(turns.length - 1, Math.floor((i * turns.length) / cols))]!
    const v = (t.ctx / top) * h * 8
    const col = t.ctx / model.window > 0.8 ? C.red : t.ctx / model.window > 0.6 ? C.amber : C.teal
    for (let row = 0; row < h; row++) {
      const fill = Math.max(0, Math.min(8, Math.round(v - row * 8)))
      if (fill) text(frame, r.x + 6 + i, r.y + h - 1 - row, BARS[fill]!, s(col, C.panel))
    }
  }
  text(frame, r.x, r.y, fmt(top).padStart(5), s(C.faint, C.panel))
  text(frame, r.x, r.y + h - 1, "0".padStart(5), s(C.faint, C.panel))
  text(frame, r.x + 6, r.y + h, `call 1`, s(C.faint, C.panel))
  text(frame, r.x + r.columns - 10, r.y + h, `call ${turns.length}`.padStart(9), s(C.faint, C.panel))

  // Events.
  r = box(frame, evR, "events")
  model.events.slice(-r.rows).forEach((e, i) => {
    const y = r.y + i
    const col = e.kind === "compact" ? C.amber : e.kind === "user" ? C.blue : C.teal
    text(frame, r.x, y, `t${String(e.turn).padStart(3)}`, s(C.faint, C.panel))
    text(frame, r.x + 6, y, e.kind === "compact" ? "◆" : "▲", s(col, C.panel))
    text(frame, r.x + 8, y, truncate(e.text, r.columns - 18), s(C.text, C.panel))
    if (e.delta) text(frame, r.x + r.columns - 8, y, `${e.delta > 0 ? "+" : "−"}${fmt(Math.abs(e.delta))}`.padStart(7), s(col, C.panel))
  })

  text(frame, 1, foot.y, model.err ? `⚠ ${model.err}` : "live — rereads the transcript every 2s · numbers marked est. are chars÷4 · q quits", s(model.err ? C.red : C.faint))
}

const src = findTranscript()
model.sid = basename(src.path, ".jsonl")
function readRealPct() {
  try { const v = readFileSync(join(HOME, ".claude/.ctx", model.sid), "utf8").trim().split(/\s+/); model.realPct = Number(v[1]) } catch { model.realPct = -1 }
}
readRealPct()
if (src.name) model.title = src.name
load(src.path)
const app = runApp({
  view,
  keys: (key) => {
    if (key.text === "q") { app.exit(0); return true }
    return false
  },
})
setInterval(() => {
  try { readRealPct(); load(src.path); app.redraw() } catch (e) { model.err = (e as Error).message; app.redraw() }
}, 2000)
