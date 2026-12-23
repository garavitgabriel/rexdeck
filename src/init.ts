// rexdeck init — a starter setup for someone who has none: a config, a returns folder and the templates.
//   rexdeck init                 write what is missing; never overwrite anything
//   rexdeck init --returns DIR   use DIR as the returns folder (default ~/.local/share/rexdeck/returns)
//   rexdeck init --dry-run       print what it would write, write nothing
// An existing config is left alone: init says where it is, copies only templates that are missing, and exits 0.
import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { CONFIG_PATH, HOME, SRC, argv, expand, opt } from "./config.ts"

const DRY = argv().includes("--dry-run")
// A relative --returns is resolved here, so the config names one folder wherever the board runs.
const RETURNS = expand(opt("--returns")[0] ?? "~/.local/share/rexdeck/returns")
const TEMPLATES_FROM = join(SRC, "../templates")
const TEMPLATES_TO = join(process.env.XDG_CONFIG_HOME ?? join(HOME, ".config"), "rexdeck/templates")
const tilde = (p: string) => (p.startsWith(HOME + "/") ? "~" + p.slice(HOME.length) : p)
const RETURNS_SHOWN = tilde(RETURNS)
/** One line per thing written: "wrote x", or with --dry-run "would write x". */
const say = (verb: [string, string], path: string) => console.log(`${DRY ? "would " + verb[0] : verb[1]} ${tilde(path)}`)

const config = {
  builders: {
    returns: [RETURNS_SHOWN],
    repos: [],
    packets: [],
    scanRoot: "~/Projects",
    days: 14,
    silentHours: 3,
    every: 30,
  },
  hubs: {},
}

const hadConfig = existsSync(CONFIG_PATH)
if (hadConfig) {
  console.log(`config already exists: ${tilde(CONFIG_PATH)} (left as it is)`)
} else {
  if (!DRY) {
    mkdirSync(dirname(CONFIG_PATH), { recursive: true })
    writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2) + "\n")
  }
  say(["write", "wrote"], CONFIG_PATH)
  if (DRY) console.log(JSON.stringify(config, null, 2).replace(/^/gm, "    "))
  if (!existsSync(RETURNS)) {
    if (!DRY) mkdirSync(RETURNS, { recursive: true })
    say(["make", "made"], RETURNS)
  }
}

for (const f of existsSync(TEMPLATES_FROM) ? readdirSync(TEMPLATES_FROM).filter((x) => x.endsWith(".md")).sort() : []) {
  const to = join(TEMPLATES_TO, f)
  if (existsSync(to)) continue
  if (!DRY) { mkdirSync(TEMPLATES_TO, { recursive: true }); copyFileSync(join(TEMPLATES_FROM, f), to) }
  say(["copy", "copied"], to)
}

if (hadConfig) process.exit(0)
const t = tilde(TEMPLATES_TO)
console.log(`
Next:
  1. rexdeck keys     adds ctrl+b a/b/c/f/m to Rex (a backup of its init.lua is written first)
  2. rexdeck doctor   checks node, rex, gh and the config above
  3. Packets: copy ${t}/packet.md into a repo as packets/r1/01-<task>.md, fill it in, and add that
     repo's packets folder to "builders.packets" in ${tilde(CONFIG_PATH)}. Paste ${t}/CLAUDE-snippet.md
     into the repo's CLAUDE.md so builders write returns like ${t}/return.md into ${tilde(RETURNS)}.`)
