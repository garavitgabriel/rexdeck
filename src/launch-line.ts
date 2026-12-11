// The launch line a chief printed for a packet, recovered from the chief's own transcript.
//
// Many chiefs print the paste-ready line beside the packet in chat ("cd <repo> && git worktree add … &&
// claude '/goal <packet>'") instead of writing it into the packet's `launch:` frontmatter. Once the chief
// session moves on, that line scrolls away. This finds it again: the newest line of assistant text, in any
// Claude transcript written since the packet was, that names the packet file and runs `claude`.
import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { basename, join } from "node:path"
import { HOME } from "./config.ts"

export type PrintedLine = { line: string; sessionId: string; name: string; at: number }

const PROJECTS = join(HOME, ".claude/projects")
const SESSIONS = join(HOME, ".claude/sessions")

/** The session's name, when it is (or was recently) running. */
function sessionName(sessionId: string): string {
  for (const f of existsSync(SESSIONS) ? readdirSync(SESSIONS) : []) {
    try { const x = JSON.parse(readFileSync(join(SESSIONS, f), "utf8")); if (x.sessionId === sessionId) return x.name ?? "" } catch {}
  }
  return ""
}

/** The command on one line of chat text: the backtick span that names the packet, else the whole line,
 *  without a shell prompt or list marker in front. */
function commandOn(line: string, file: string): string {
  const span = [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]!).find((s) => s.includes(file) && RUNS_CLAUDE.test(s))
  return (span ?? line).trim().replace(/^(?:[-*]|\d+\.)\s+/, "").replace(/^\$\s+/, "").trim()
}

/** A line that starts Claude with arguments (`claude "/goal …"`, `claude -n x -- '…'`), not prose about it. */
const RUNS_CLAUDE = /\bclaude\s+["'-]/

const cache = new Map<string, { key: string; hit?: PrintedLine }>()

/** The newest launch line printed for `packetFile` in any Claude session, or undefined. */
export function printedLaunchLine(packetFile: string): PrintedLine | undefined {
  if (!existsSync(packetFile) || !existsSync(PROJECTS)) return undefined
  const file = basename(packetFile)
  const st = statSync(packetFile)
  // A transcript that printed the line was written to after the packet was created.
  const since = (st.birthtimeMs || st.mtimeMs) - 3600e3
  const transcripts: string[] = []
  for (const d of readdirSync(PROJECTS)) {
    const dir = join(PROJECTS, d)
    let names: string[] = []
    try { names = readdirSync(dir) } catch { continue }
    for (const n of names) {
      if (!n.endsWith(".jsonl")) continue
      const t = join(dir, n)
      try { const s = statSync(t); if (s.mtimeMs >= since) transcripts.push(`${t}\t${s.size}`) } catch {}
    }
  }
  const key = transcripts.sort().join("\n")
  const c = cache.get(packetFile)
  if (c && c.key === key) return c.hit
  // Only transcripts that mention the file at all are parsed.
  const paths = transcripts.map((t) => t.split("\t")[0]!)
  let named: string[] = []
  if (paths.length) {
    try { named = execFileSync("grep", ["-l", "-F", "--", file, ...paths], { encoding: "utf8", maxBuffer: 16 << 20, stdio: ["ignore", "pipe", "ignore"] }).split("\n").filter(Boolean) } catch { named = [] }
  }
  let hit: PrintedLine | undefined
  for (const t of named) {
    for (const row of readFileSync(t, "utf8").split("\n")) {
      if (!row.includes(file) || !row.includes('"text"')) continue
      let rec: any
      try { rec = JSON.parse(row) } catch { continue }
      if (rec.type !== "assistant") continue
      const at = Date.parse(rec.timestamp ?? "") || 0
      if (hit && at < hit.at) continue
      for (const b of rec.message?.content ?? []) {
        if (b?.type !== "text" || typeof b.text !== "string") continue
        for (const l of b.text.split("\n")) {
          if (!l.includes(file) || !RUNS_CLAUDE.test(l)) continue
          const line = commandOn(l, file)
          if (line) hit = { line, sessionId: rec.sessionId ?? basename(t, ".jsonl"), name: "", at }
        }
      }
    }
  }
  if (hit) hit.name = sessionName(hit.sessionId)
  cache.set(packetFile, { key, hit })
  return hit
}

/** A shell command as lines no wider than `w` that paste back as the same command, so selecting the drawn
 *  lines with the mouse is safe. A break between words ends the line with " \" (the next line is indented);
 *  inside double quotes, or inside one long word, with "\" (the shell drops a backslash-newline there); inside
 *  single quotes with "'\", and the next line reopens the quote. */
export function shellWrap(cmd: string, w: number): string[] {
  const W = Math.max(16, w) - 3
  const out: string[] = []
  let chars: string[] = [], before: string[] = [] // each piece of the line and the quote it starts in
  let q = ""
  for (let i = 0; i < cmd.length; i++) {
    let ch = cmd[i]!
    const st = q
    if (ch === "\\" && q !== "'" && i + 1 < cmd.length) ch += cmd[++i]! // an escape pair never splits
    else if (!q && (ch === '"' || ch === "'")) q = ch
    else if (q && ch === q) q = ""
    chars.push(ch); before.push(st)
    if (chars.join("").length <= W) continue
    let cut = -1
    for (let k = chars.length - 1; k > 0; k--) if (chars[k] === " " && before[k] === "") { cut = k; break }
    if (cut > 0) {
      out.push(chars.slice(0, cut).join("") + " \\")
      chars = ["  ", ...chars.slice(cut + 1)]; before = ["", ...before.slice(cut + 1)]
    } else if (q === "'") {
      out.push(chars.join("") + "'\\"); chars = ["'"]; before = [""]
    } else {
      out.push(chars.join("") + "\\"); chars = []; before = []
    }
  }
  if (chars.length) out.push(chars.join(""))
  return out
}
