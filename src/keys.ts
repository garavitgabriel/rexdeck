// rexdeck keys — installs ctrl+b key bindings into Rex's init.lua, between marker lines so a
// re-run replaces them and `rexdeck keys --remove` takes them out. A backup is written first.
//   ctrl+b a  agents board (split right)     ctrl+b c  context of the pane you're in
//   ctrl+b b  builders board (new tab)        ctrl+b m  cockpit for your default hub
// Where each view opens comes from config.json → "keys" (see DEFAULT_KEYS): open = right | left | below |
// above | tab, size = % of the pane it splits. Add entries to bind more keys, e.g. the builders board below.
// "keysMode": "choose" (default) makes each view a three-key shortcut so you pick the place every time:
//   ctrl+b <view> l right · h left · j below · k above · t new tab · <view> again = its configured place.
// "keysMode": "fixed" binds ctrl+b <view> straight to the configured place.
import { execFileSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { CLI, CONFIG_PATH, HOME } from "./config.ts"

type KeySpec = { view: "agents" | "builders" | "context" | "hub"; open: "right" | "left" | "below" | "above" | "tab"; size?: number; args?: string[] }
const DEFAULT_KEYS: Record<string, KeySpec> = {
  a: { view: "agents", open: "right", size: 35 },
  b: { view: "builders", open: "tab" },
  c: { view: "context", open: "right", size: 55 },
  m: { view: "hub", open: "right", size: 45 },
}
function keySpecs(): Record<string, KeySpec> {
  try { return { ...DEFAULT_KEYS, ...(JSON.parse(readFileSync(CONFIG_PATH, "utf8")).keys ?? {}) } } catch { return DEFAULT_KEYS }
}
function choose(): boolean {
  try { return (JSON.parse(readFileSync(CONFIG_PATH, "utf8")).keysMode ?? "choose") !== "fixed" } catch { return true }
}
const TITLES = { agents: "agents board", builders: "builders board", context: "context of this pane", hub: "hub cockpit" }

const INIT = process.env.REX_CONFIG ?? join(process.env.XDG_CONFIG_HOME ?? join(HOME, ".config"), "rex/init.lua")
const START = "-- >>> rexdeck (managed by `rexdeck keys`; edit there, not here)"
const END = "-- <<< rexdeck"

const which = (bin: string) => execFileSync("/bin/sh", ["-lc", `command -v ${bin}`], { encoding: "utf8" }).trim()
const lua = (s: string) => JSON.stringify(s) // a JSON string is a valid Lua string for these paths

function block(): string {
  const rex = which("rex"), node = process.execPath
  const prefix = process.argv.includes("--prefix") ? process.argv[process.argv.indexOf("--prefix") + 1]! : "ctrl+b"
  return `${START}
local REX, NODE, CLI = ${lua(rex)}, ${lua(node)}, ${lua(CLI)}
local function open(ctx, where, ratio, ...)
  local argv
  if where == "tab" then
    argv = { REX, "window", "new", "rexdeck", "-s", ctx.session_id, "--", NODE, CLI, ... }
  else
    argv = { REX, "split", "-b", ctx.block_id, "--split=" .. where, "--ratio", tostring(ratio), "--", NODE, CLI, ... }
  end
  rex.exec(argv)
end
${Object.entries(keySpecs()).flatMap(([k, v]) => {
    const args = [v.view, ...(v.args ?? [])].map(lua).join(", ") + (v.view === "context" ? ", ctx.block_id" : "")
    const places: [string, string][] = choose() ? [[k, v.open], ["l", "right"], ["h", "left"], ["j", "below"], ["k", "above"], ["t", "tab"]] : [["", v.open]]
    return places.map(([d, where]) => {
      const name = `rexdeck_${k.replace(/\W/g, "_")}${d ? "_" + d : ""}`
      return `rex.action{ name = ${lua(name)}, title = ${lua(`rexdeck: ${TITLES[v.view]} (${where})`)}, run = function(ctx) open(ctx, ${lua(where)}, ${v.size ?? 40}, ${args}) end }\nrex.bind(${lua(`${prefix}>${k}${d ? ">" + d : ""}`)}, ${lua(name)})`
    })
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
console.log(remove ? `rexdeck keys removed from ${INIT}` : `rexdeck keys installed in ${INIT} (backup: init.lua.rexdeck-backup)\n  ` + Object.entries(keySpecs()).map(([k, v]) => `ctrl+b ${k} ${v.view}`).join(" · ") + (choose()
  ? `\n  then: l right · h left · j below · k above · t new tab · same letter again = usual place`
  : `\n  (fixed places from config.json "keys")`))
