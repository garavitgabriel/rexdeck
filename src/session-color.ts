// A Claude session's /color choice, as the agents and builders boards show it.
// Claude Code saves the choice in the session's transcript as "agentColor". Cached; re-read every 30 s.
import { readdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

const SESSION_COLORS: Record<string, number> = { red: 0xff6b6b, blue: 0x5fa8ff, green: 0x5fd38d, yellow: 0xf5d061, purple: 0xb48cff, orange: 0xff9f43, pink: 0xff7eb6, cyan: 0x4dd8e6 }
const colorCache = new Map<string, { at: number; color?: number }>()

export function sessionColor(sessionId: string): number | undefined {
  const hit = colorCache.get(sessionId)
  if (hit && Date.now() - hit.at < 30_000) return hit.color
  let color: number | undefined
  try {
    const root = join(homedir(), ".claude/projects")
    for (const d of readdirSync(root)) {
      let t = ""
      try { t = readFileSync(join(root, d, `${sessionId}.jsonl`), "utf8") } catch { continue }
      const all = [...t.matchAll(/"agentColor":"(\w+)"/g)]
      color = SESSION_COLORS[all.at(-1)?.[1] ?? ""]
      break
    }
  } catch {}
  colorCache.set(sessionId, { at: Date.now(), color })
  return color
}
