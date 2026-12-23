// Where a rexdeck view opens, and the `v` key that moves it.
// The place is remembered per view in the state folder, so a view opens where you last left it.
// First run: config.json "keys" entry for the view, else the built-in default.
//   rexdeck open <view> <fromBlock> [args…]   (what the ctrl+b bindings call)
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { CLI, CONFIG_PATH, STATE_DIR } from "./config.ts"

export type Where = "right" | "below" | "left" | "above" | "tab"
export type Place = { open: Where; size: number }
export const CYCLE: Where[] = ["right", "below", "left", "above", "tab"]
const DEFAULTS: Record<string, Place> = {
  agents: { open: "right", size: 35 }, builders: { open: "right", size: 50 }, context: { open: "right", size: 55 }, hub: { open: "right", size: 45 },
  files: { open: "right", size: 55 },
}
const FILE = join(STATE_DIR, "places.json")
// The ctrl+b keys run us from the Rex server, whose PATH may not include rex: find it once.
const REX = process.env.REX_BIN ?? (() => { try { return execFileSync("/bin/sh", ["-lc", "command -v rex"], { encoding: "utf8" }).trim() || "rex" } catch { return "rex" } })()
const read = (): Record<string, Place> => { try { return JSON.parse(readFileSync(FILE, "utf8")) } catch { return {} } }

export function placeOf(view: string): Place {
  const saved = read()[view]
  if (saved) return saved
  try {
    const k = Object.values(JSON.parse(readFileSync(CONFIG_PATH, "utf8")).keys ?? {}).find((x: any) => x.view === view) as any
    if (k?.open) return { open: k.open, size: k.size ?? DEFAULTS[view]?.size ?? 45 }
  } catch {}
  return DEFAULTS[view] ?? { open: "right", size: 45 }
}

export function savePlace(view: string, p: Place) {
  mkdirSync(STATE_DIR, { recursive: true })
  writeFileSync(FILE, JSON.stringify({ ...read(), [view]: p }, null, 2))
}

/** Open `view` next to block `from` (or in a new tab of its session) at its remembered place. */
export function openView(view: string, from: string, args: string[] = [], place = placeOf(view)): string {
  const env = ["env", `REXDECK_FROM=${from}`, process.execPath, CLI, view, ...args]
  const argv = place.open === "tab"
    ? ["window", "new", "rexdeck", "-s", from, "--", ...env]
    : ["split", "-b", from, `--split=${place.open}`, "--ratio", String(place.size), "--", ...env]
  const out = execFileSync(REX, argv, { encoding: "utf8" })
  return out.match(/(block|window):[0-9a-f-]+/)?.[0] ?? ""
}

/** Bring a new pane (or tab) into view in every Rex app, even when it landed in another tab. */
function show(target: string, from: string) {
  try {
    const block = target.startsWith("window:")
      ? JSON.parse(execFileSync(REX, ["block", "ls", "-s", from, "--json"], { encoding: "utf8" })).blocks.find((b: any) => b.window_id === target)?.block_id
      : target
    if (!block) return
    const me = JSON.parse(execFileSync(REX, ["block", "ls", "-s", from, "--json"], { encoding: "utf8" })).blocks.find((b: any) => b.block_id === block)
    const session = JSON.parse(execFileSync(REX, ["ls", "--json"], { encoding: "utf8" })).sessions.find((s: any) =>
      JSON.parse(execFileSync(REX, ["block", "ls", "-s", s.session_id, "--json"], { encoding: "utf8" })).blocks.some((b: any) => b.block_id === block))?.session_id
    if (!session || !me) return
    for (const c of JSON.parse(execFileSync(REX, ["client", "ls", "--json"], { encoding: "utf8" })).clients ?? [])
      if (c.info?.kind === "app") try { execFileSync(REX, ["-C", c.client_id, "do", "session.select", `session_id=${session}`, `window_id=${me.window_id}`], { stdio: "ignore" }) } catch {}
    execFileSync(REX, ["focus", "-s", session, block], { stdio: "ignore" })
  } catch {}
}

/** The `v` key: reopen this view at the next place, remember it, and close this copy. */
export function moveSelf(view: string, args: string[], exit: () => void): string {
  const cur = placeOf(view)
  const next: Place = { open: CYCLE[(CYCLE.indexOf(cur.open) + 1) % CYCLE.length]!, size: cur.size }
  // The pane it goes round: the one it was opened from; when that is gone or was never said, another pane of its own tab.
  // Round itself it would only ever land beside the copy that is closing, and a step into a tab would have no way back.
  const me = process.env.REX_BLOCK
  const from = process.env.REXDECK_FROM && blockExists(process.env.REXDECK_FROM) ? process.env.REXDECK_FROM : (me && neighbour(me)) || me
  if (!from) return "not running inside Rex"
  let landed = ""
  try { landed = openView(view, from, args, next) } catch (e) { return `couldn't move: ${(e as Error).message.split("\n")[0]}` }
  if (landed) show(landed, from)
  savePlace(view, next)
  setTimeout(exit, 150)
  return `moved ${next.open}`
}

/** The working directory of the program running in a pane, as Rex reports it; "" when it can't say. */
export function paneCwd(block: string): string {
  try {
    const p = JSON.parse(execFileSync(REX, ["block", "call", "-b", block, "process"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }))
    return p.foreground?.cwd ?? p.child?.cwd ?? ""
  } catch { return "" }
}

/** The pane on the other side of `block`'s own split (the first pane there, when that side is split again); "" when it is alone. */
function neighbour(block: string): string {
  try {
    const view = JSON.parse(execFileSync(REX, ["window", "ls", "-s", block, "--json"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }))
    const first = (n: any): string => n?.block_id ?? (n?.split ? first(n.split.before) || first(n.split.after) : "")
    const find = (n: any): string | undefined => {
      const sp = n?.split
      if (!sp) return undefined
      if (sp.before?.block_id === block) return first(sp.after)
      if (sp.after?.block_id === block) return first(sp.before)
      return find(sp.before) ?? find(sp.after)
    }
    for (const w of view.windows ?? []) for (const l of w.layers ?? []) { const got = find(l.layout); if (got !== undefined) return got }
  } catch {}
  return ""
}

function blockExists(id: string) {
  try { execFileSync(REX, ["block", "call", "-s", id, "-b", id, "title"], { stdio: "ignore" }); return true } catch { return false }
}

// CLI: rexdeck open <view> <fromBlock> [args…]
if (process.argv[1]?.endsWith("place.ts") || process.argv[2] === "__open") {
  const [view, from, ...rest] = process.argv.slice(process.argv[2] === "__open" ? 3 : 2)
  if (view && from) openView(view, from, rest)
}
export const placeFileExists = () => existsSync(FILE)
