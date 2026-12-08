// rexdeck doctor — checks what the apps need and shows where settings come from.
import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { CONFIG_PATH, STATE_DIR, loadConfig } from "./config.ts"
const ok = (b: boolean) => (b ? "✓" : "✗")
const has = (bin: string, args: string[]) => { try { return execFileSync(bin, args, { encoding: "utf8" }).trim().split("\n")[0] } catch { return "" } }
const major = Number(process.versions.node.split(".")[0])
console.log(`${ok(major >= 24)} node ${process.versions.node} (needs 24+)`)
const rex = has("rex", ["version"]); console.log(`${ok(!!rex)} rex ${rex || "not found — agents board and keys need it"}`)
const gh = has("gh", ["--version"]); console.log(`${ok(!!gh)} gh ${gh || "not found — builders board shows no PRs"}`)
console.log(`${ok(existsSync(CONFIG_PATH))} config ${CONFIG_PATH}${existsSync(CONFIG_PATH) ? "" : " (none: defaults; copy examples/config.json)"}`)
const c = loadConfig()
console.log(`  builders: ${c.builders.repos.length ? c.builders.repos.length + " repos" : "scan " + c.builders.scanRoot} · ${c.builders.returns.length} returns folders`)
for (const [k, h] of Object.entries(c.hubs)) console.log(`  hub ${k}${k === c.defaultHub ? " (default)" : ""}: ${h.label} · state ${h.state?.path && existsSync(h.state.path.replace(/^~/, process.env.HOME!)) ? "✓" : "✗"}`)
console.log(`  state: ${STATE_DIR}`)
