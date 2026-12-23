#!/usr/bin/env node
// rexdeck — terminal cockpits for Claude Code agents running in Rex.
//   rexdeck [agents]        one card per agent pane, with status and context gauge
//   rexdeck builders        chief's triage board for parallel builder worktrees
//   rexdeck context [pid]   live context/token view of one Claude session
//   rexdeck hub [name]      cockpit for your all-day hub session: needs you, in progress, done today
//   rexdeck files [PATH]    a project's files: read, copy, edit, and preview in the browser (--recent: the newest files first)
//   rexdeck keys            install ctrl+b key bindings into Rex
//   rexdeck doctor          check node, rex, gh, config
//   rexdeck init            starter config, returns folder and templates (--returns DIR, --dry-run)
//   rexdeck close-run RUN   chief's clean-up (or --chief-of self): remove merged, clean, unused builder worktrees + branches
//   rexdeck open VIEW BLOCK open a view next to BLOCK at its remembered place (used by the keys)
const [cmd = "agents", ...rest] = process.argv.slice(2)
const apps: Record<string, string> = {
  agents: "./apps/agents.ts", builders: "./apps/builders.ts", context: "./apps/context.ts",
  hub: "./apps/hub.ts", files: "./apps/files.ts", cockpit: "./apps/hub.ts", "close-run": "./close-run.ts", keys: "./keys.ts", doctor: "./doctor.ts", init: "./init.ts",
}
if (cmd === "-h" || cmd === "--help" || cmd === "help") {
  console.log("rexdeck [agents|builders|context|hub|files|keys|doctor|init] [options]")
  console.log("  files [--recent] [PATH]   a project's files: read, copy, edit, and preview in the browser")
  process.exit(0)
}
if (cmd === "open") { process.argv = [process.argv[0]!, process.argv[1]!, "__open", ...rest]; await import("./place.ts"); process.exit(0) }
const target = apps[cmd]
if (!target) { console.error(`rexdeck: unknown command "${cmd}" (try rexdeck help)`); process.exit(2) }
process.argv = [process.argv[0]!, process.argv[1]!, ...rest]
await import(target)
