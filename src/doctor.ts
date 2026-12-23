// rexdeck doctor — checks what the apps need and shows where settings come from.
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { CONFIG_PATH, FILES_KEYS, SRC, STATE_DIR, loadConfig } from "./config.ts"
const ok = (b: boolean) => (b ? "✓" : "✗")
const has = (bin: string, args: string[]) => { try { return execFileSync(bin, args, { encoding: "utf8" }).trim().split("\n")[0] } catch { return "" } }
const major = Number(process.versions.node.split(".")[0])
console.log(`${ok(major >= 24)} node ${process.versions.node} (needs 24+)`)
const rex = has("rex", ["version"]); console.log(`${ok(!!rex)} rex ${rex || "not found — agents board and keys need it"}`)
const gh = has("gh", ["--version"]); console.log(`${ok(!!gh)} gh ${gh || "not found — builders board shows no PRs"}`)
console.log(`${ok(existsSync(CONFIG_PATH))} config ${CONFIG_PATH}${existsSync(CONFIG_PATH) ? "" : " (none: defaults; copy examples/config.json)"}`)
if (existsSync(CONFIG_PATH)) {
  let user: unknown
  try { user = JSON.parse(readFileSync(CONFIG_PATH, "utf8")) } catch (e) {
    console.log(`✗ config cannot be parsed: ${(e as Error).message}`)
    process.exit(1)
  }
  const schemaPath = join(SRC, "..", "config.schema.json")
  if (!existsSync(schemaPath)) console.log(`  schema: ${schemaPath} not found, config not checked`)
  else {
    const problems = check(user, JSON.parse(readFileSync(schemaPath, "utf8")))
    console.log(`${ok(!problems.length)} config schema: ${problems.length ? problems.length + " problem" + (problems.length > 1 ? "s" : "") : "no problems"}`)
    for (const p of problems) console.log(`  ${p}`)
  }
  for (const p of deadKeys(user)) console.log(`✗ ${p}`)
}
const c = loadConfig()
console.log(`  builders: ${c.builders.repos.length ? c.builders.repos.length + " repos" : "scan " + c.builders.scanRoot} · ${c.builders.returns.length} returns folders`)
for (const [k, h] of Object.entries(c.hubs)) console.log(`  hub ${k}${k === c.defaultHub ? " (default)" : ""}: ${h.label} · state ${h.state?.path && existsSync(h.state.path.replace(/^~/, process.env.HOME!)) ? "✓" : "✗"}`)
console.log(`  state: ${STATE_DIR}`)

/** The files.commands entries that can never run: the files view uses the key itself, or it isn't one character. */
function deadKeys(user: unknown): string[] {
  const own = (user as { files?: { commands?: object } } | null)?.files?.commands
  return Object.keys(own && typeof own === "object" ? own : {}).flatMap((k) =>
    FILES_KEYS.includes(k) ? [`files.commands: the files view already uses the key ${JSON.stringify(k)}, so this entry is ignored`]
    : [...k].length !== 1 ? [`files.commands: ${JSON.stringify(k)} is not a single character, so this entry is ignored`] : [])
}

// A small JSON Schema checker: just the parts config.schema.json uses (type, properties, additionalProperties,
// items, enum, required, minItems/maxItems, local $ref). Problems are warnings: doctor still exits 0.
type Schema = { type?: string; properties?: Record<string, Schema>; additionalProperties?: boolean | Schema; items?: Schema; enum?: unknown[]; required?: string[]; minItems?: number; maxItems?: number; $ref?: string; $defs?: Record<string, Schema> }
function check(value: unknown, root: Schema): string[] {
  const out: string[] = []
  const typeOf = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v)
  const walk = (v: unknown, s: Schema, path: string) => {
    if (s.$ref) s = s.$ref.replace(/^#\//, "").split("/").reduce((o: any, k) => o?.[k], root) ?? {}
    if (s.enum && !s.enum.includes(v)) { out.push(`${path}: ${JSON.stringify(v)} is not one of ${s.enum.map((e) => JSON.stringify(e)).join(", ")}`); return }
    if (s.type && typeOf(v) !== s.type) { out.push(`${path}: should be ${s.type === "array" || s.type === "object" ? "an" : "a"} ${s.type}, got ${typeOf(v)} ${JSON.stringify(v)}`); return }
    if (Array.isArray(v)) {
      if (s.minItems !== undefined && v.length < s.minItems) out.push(`${path}: needs at least ${s.minItems} items, has ${v.length}`)
      if (s.maxItems !== undefined && v.length > s.maxItems) out.push(`${path}: allows at most ${s.maxItems} items, has ${v.length}`)
      if (s.items) v.forEach((x, i) => walk(x, s.items!, `${path}[${i}]`))
    } else if (v && typeof v === "object") {
      for (const r of s.required ?? []) if (!(r in v)) out.push(`${path}: missing required key "${r}"`)
      for (const [k, x] of Object.entries(v)) {
        const sub = s.properties?.[k] ?? (typeof s.additionalProperties === "object" ? s.additionalProperties : undefined)
        if (sub) walk(x, sub, `${path}.${k}`)
        else if (s.additionalProperties === false) out.push(`${path}.${k}: unknown key${s.properties ? ` (known: ${Object.keys(s.properties).join(", ")})` : ""}`)
      }
    }
  }
  walk(value, root, "$")
  return out
}
