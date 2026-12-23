// rexdeck keys — installs ctrl+b key bindings into Rex's init.lua, between marker lines so a
// re-run replaces them and `rexdeck keys --remove` takes them out. A backup is written first.
//   ctrl+b a  agents board (split right)     ctrl+b c  context of the pane you're in
//   ctrl+b b  builders board (new tab)        ctrl+b m  cockpit for your default hub
//   ctrl+b f  files of the pane's folder
// Where each view opens comes from config.json → "keys" (see DEFAULT_KEYS): open = right | left | below |
// above | tab, size = % of the pane it splits. Add entries to bind more keys, e.g. the builders board below.
// "args" are passed to the view; "{block}" in them is the pane the key was pressed in. A chief's own board:
//   "keys": { "shift+c": { "view": "builders", "open": "right", "size": 50, "args": ["--chief-of", "{block}"] } }
// A view opens where you last left it: press v inside any view to move it (right → below → left → above → tab).
import { execFileSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { CLI, CONFIG_PATH, HOME } from "./config.ts"

type KeySpec = { view: "agents" | "builders" | "context" | "hub" | "files"; open: "right" | "left" | "below" | "above" | "tab"; size?: number; args?: string[] }
const DEFAULT_KEYS: Record<string, KeySpec> = {
  a: { view: "agents", open: "right", size: 35 },
  b: { view: "builders", open: "right", size: 50 },
  c: { view: "context", open: "right", size: 55 },
  m: { view: "hub", open: "right", size: 45 },
  f: { view: "files", open: "right", size: 55 },
}
function keySpecs(): Record<string, KeySpec> {
  try { return { ...DEFAULT_KEYS, ...(JSON.parse(readFileSync(CONFIG_PATH, "utf8")).keys ?? {}) } } catch { return DEFAULT_KEYS }
}
const TITLES = { agents: "agents board", builders: "builders board", context: "context of this pane", hub: "hub cockpit", files: "files" }

const INIT = process.env.REX_CONFIG ?? join(process.env.XDG_CONFIG_HOME ?? join(HOME, ".config"), "rex/init.lua")
const START = "-- >>> rexdeck (managed by `rexdeck keys`; edit there, not here)"
const END = "-- <<< rexdeck"

const which = (bin: string) => execFileSync("/bin/sh", ["-lc", `command -v ${bin}`], { encoding: "utf8" }).trim()
const lua = (s: string) => JSON.stringify(s) // a JSON string is a valid Lua string for these paths

function block(): string {
  const node = process.execPath // which() is still used below for rex
  const prefix = process.argv.includes("--prefix") ? process.argv[process.argv.indexOf("--prefix") + 1]! : "ctrl+b"
  return `${START}
local NODE, CLI, REXBIN = ${lua(node)}, ${lua(CLI)}, ${lua("REX_BIN=" + which("rex"))}
${Object.entries(keySpecs()).map(([k, v]) => {
    const name = `rexdeck_${k.replace(/\W/g, "_")}`
    // "{block}" in args is the pane the key was pressed in (e.g. builders --chief-of {block}).
    const extra = [...(v.args ?? []).map((a) => (a === "{block}" ? "ctx.block_id" : lua(a))), ...(v.view === "context" ? ["ctx.block_id"] : [])].join(", ")
    return `rex.action{ name = ${lua(name)}, title = ${lua(`rexdeck: ${TITLES[v.view]}`)}, run = function(ctx) rex.exec{ "/usr/bin/env", REXBIN, NODE, CLI, "open", ${lua(v.view)}, ctx.block_id${extra ? ", " + extra : ""} } end }\nrex.bind(${lua(`${prefix}>${k}`)}, ${lua(name)})`
  }).join("\n")}
${END}`
}

const remove = process.argv.includes("--remove")
const current = existsSync(INIT) ? readFileSync(INIT, "utf8") : ""
const stripped = current.replace(new RegExp(`\\n?${START.replace(/[.*+?^${}()|[\]\\`]/g, "\\$&")}[\\s\\S]*?${END}\\n?`), "\n").replace(/\n+$/, "\n")
const next = remove ? stripped : `${stripped.replace(/\n*$/, "\n\n")}${block()}\n`
if (process.argv.includes("--print")) { console.log(block()); process.exit(0) }
mkdirSync(dirname(INIT), { recursive: true })
if (current) copyFileSync(INIT, `${INIT}.rexdeck-backup`)
writeFileSync(INIT, next)
try { execFileSync("rex", ["config", "reload"], { stdio: "ignore" }) } catch {}
console.log(remove ? `rexdeck keys removed from ${INIT}` : `rexdeck keys installed in ${INIT} (backup: init.lua.rexdeck-backup)\n  ` + Object.entries(keySpecs()).map(([k, v]) => `ctrl+b ${k} ${v.view}`).join(" · ") + `\n  inside any view, v moves it (right → below → left → above → tab) and it opens there next time`)
