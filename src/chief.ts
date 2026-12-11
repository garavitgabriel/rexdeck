// Which packets belong to a chief session, without relying on the session keeping one name.
//
//   --chief-of TARGET   TARGET is a Rex block (block:…), a pid, a Claude session id, or "self" (the Claude
//                       session this process runs under, found by walking up the parent processes).
//
// A packet is the chief's when
//   1. the session's own tool calls name the packet or one of its returns (the transcript in
//      ~/.claude/projects/*/<sessionId>.jsonl; only the assistant's tool inputs count, never tool output,
//      so a listing that merely shows a file name does not), or
//   2. the packet's chief/from line contains the session's name without its relay number
//      ("Shop Chief 2" → "shop chief").
// 1 survives a rename; 2 covers a fresh session that has not touched anything yet.
import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { basename, join } from "node:path"
import { HOME } from "./config.ts"
import { stem, type Packet } from "./packets.ts"

export type ChiefSession = { pid: number; sessionId: string; name: string; cwd: string; status: string; since?: number; transcript: string }

const SESSIONS = join(HOME, ".claude/sessions")
const REX = process.env.REX_BIN ?? "rex"

function sessionFile(pid: number) {
  try { return JSON.parse(readFileSync(join(SESSIONS, `${pid}.json`), "utf8")) } catch { return undefined }
}
function parentOf(pid: number): number {
  try { return Number(execFileSync("ps", ["-o", "ppid=", "-p", String(pid)], { encoding: "utf8" }).trim()) || 0 } catch { return 0 }
}
function transcriptOf(sessionId: string): string {
  const root = join(HOME, ".claude/projects")
  for (const d of existsSync(root) ? readdirSync(root) : []) {
    const f = join(root, d, `${sessionId}.jsonl`)
    if (existsSync(f)) return f
  }
  return ""
}

export function resolveSession(target: string): ChiefSession | undefined {
  let d: any
  if (target === "self") {
    for (let pid = process.pid; pid > 1 && !d; pid = parentOf(pid)) d = sessionFile(pid)
  } else if (target.startsWith("block:")) {
    try {
      const st = JSON.parse(execFileSync(REX, ["block", "call", "-b", target, "program_status"], { encoding: "utf8", timeout: 10000 }))
      d = sessionFile(st.records?.[0]?.owner?.pid)
    } catch {}
  } else if (/^\d+$/.test(target)) {
    d = sessionFile(Number(target))
  } else {
    for (const f of existsSync(SESSIONS) ? readdirSync(SESSIONS) : []) {
      try { const x = JSON.parse(readFileSync(join(SESSIONS, f), "utf8")); if (x.sessionId === target) { d = x; break } } catch {}
    }
    if (!d) return { pid: 0, sessionId: target, name: "", cwd: "", status: "not running", transcript: transcriptOf(target) }
  }
  if (!d) return undefined
  return { pid: d.pid, sessionId: d.sessionId, name: d.name ?? "", cwd: d.cwd ?? "", status: d.status ?? "idle", since: d.statusUpdatedAt ?? d.updatedAt, transcript: transcriptOf(d.sessionId) }
}

/** Is the session still running, and what is it doing (re-read each scan). */
export function liveStatus(s: ChiefSession) {
  const d = s.pid ? sessionFile(s.pid) : undefined
  if (!d) return { status: "not running", name: s.name }
  try { process.kill(d.pid, 0) } catch { return { status: "not running", name: d.name ?? s.name } }
  return { status: d.status ?? "idle", since: d.statusUpdatedAt ?? d.updatedAt, name: d.name ?? s.name }
}

export const chiefKey = (name: string) => name.toLowerCase().replace(/\(.*?\)|\[.*?\]/g, "").replace(/[\s_-]*\d+\s*$/, "").trim()

// File names the session's tool calls mentioned, cached by transcript size (transcripts only grow).
const touchedCache = new Map<string, { size: number; names: Set<string> }>()
export function touchedFiles(transcript: string): Set<string> {
  if (!transcript || !existsSync(transcript)) return new Set()
  const size = statSync(transcript).size
  const hit = touchedCache.get(transcript)
  if (hit && hit.size === size) return hit.names
  const names = new Set<string>()
  for (const line of readFileSync(transcript, "utf8").split("\n")) {
    if (!line.includes('"tool_use"')) continue
    let rec: any
    try { rec = JSON.parse(line) } catch { continue }
    if (rec.type !== "assistant") continue
    for (const b of rec.message?.content ?? []) {
      if (b?.type !== "tool_use") continue
      for (const m of JSON.stringify(b.input ?? {}).matchAll(/[\w.-]+\.md/gi)) names.add(m[0])
    }
  }
  touchedCache.set(transcript, { size, names })
  return names
}

/** The packets that belong to the chief session, and why (for the log line). */
export function chiefPackets<P extends Packet>(s: ChiefSession, packets: P[]): { packets: P[]; byTouch: number; byName: number } {
  const touched = [...touchedFiles(s.transcript)].map(stem)
  const key = chiefKey(liveStatus(s).name || s.name)
  let byTouch = 0, byName = 0
  const mine = packets.filter((p) => {
    const st = stem(p.file)
    if (touched.some((t) => t === st || t.startsWith(st))) { byTouch++; return true }
    if (key && (p.chiefText || p.chief).toLowerCase().includes(key)) { byName++; return true }
    return false
  })
  return { packets: mine, byTouch, byName }
}

export { basename }
