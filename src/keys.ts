// rexdeck keys — installs ctrl+b key bindings into Rex's init.lua, between marker lines so a
// re-run replaces them and `rexdeck keys --remove` takes them out. A backup is written first.
//   ctrl+b a  agents board (split right)     ctrl+b c  context of the pane you're in
//   ctrl+b b  builders board (new tab)        ctrl+b m  cockpit for your default hub
import { execFileSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { CLI, HOME } from "./config.ts"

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
local function open(ctx, how, ratio, ...)
  local argv
  if how == "tab" then
    argv = { REX, "window", "new", "rexdeck", "-s", ctx.session_id, "--", NODE, CLI, ... }
  else
    argv = { REX, "split", "-b", ctx.block_id, "--split=right", "--ratio", tostring(ratio), "--", NODE, CLI, ... }
  end
  rex.exec(argv)
end
rex.action{ name = "rexdeck_agents", title = "rexdeck: agents board", run = function(ctx) open(ctx, "split", 35, "agents") end }
rex.action{ name = "rexdeck_builders", title = "rexdeck: builders board", run = function(ctx) open(ctx, "tab", 0, "builders") end }
rex.action{ name = "rexdeck_context", title = "rexdeck: context of this pane", run = function(ctx) open(ctx, "split", 55, "context", ctx.block_id) end }
rex.action{ name = "rexdeck_cockpit", title = "rexdeck: hub cockpit", run = function(ctx) open(ctx, "split", 40, "cockpit") end }
rex.bind("${prefix}>a", "rexdeck_agents")
rex.bind("${prefix}>b", "rexdeck_builders")
rex.bind("${prefix}>c", "rexdeck_context")
rex.bind("${prefix}>m", "rexdeck_cockpit")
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
console.log(remove ? `rexdeck keys removed from ${INIT}` : `rexdeck keys installed in ${INIT} (backup: init.lua.rexdeck-backup)\n  ctrl+b a agents · ctrl+b b builders · ctrl+b c context · ctrl+b m cockpit`)
