// The docs against the code: node test/docs.ts
//
// docs/files.md has a row for every key of the files view, in its table of keys, and one for every setting under `files`
// and `webpane` in config.schema.json, in its table of settings. A name that is only in the text around them doesn't
// count. The relative links in the docs lead to files that are there.
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { FILES_KEYS } from "../src/config.ts"

const ROOT = join(import.meta.dirname, "..")
const read = (file: string) => { try { return readFileSync(join(ROOT, file), "utf8") } catch { return "" } }
let bad = 0
/** One line for a check: ok with how many things it looked at, or what is missing. Nothing looked at is a failure too. */
function report(name: string, looked: number, missing: string[]) {
  const ok = looked > 0 && !missing.length
  if (!ok) bad++
  console.log(ok ? `ok    ${name} (${looked})` : `FAIL  ${name}: ${looked ? missing.join(", ") : "found nothing to check"}`)
}

const GUIDE = "docs/files.md", KEYS = "## Every key", SETTINGS = "## Every setting"
/** The first cell of each row of the table under a heading, as the names in it: its pieces of code and the words between them. */
function rows(heading: string): string[][] {
  const part = read(GUIDE).split(/^(?=## )/m).find((p) => p.startsWith(heading + "\n")) ?? ""
  return [...part.matchAll(/^\| *((?:\\.|[^|\n])*?) *\|/gm)].slice(2)
    .map(([, cell]) => [...cell!.matchAll(/(`+) ?(.+?) ?\1(?!`)|[^\s`]+/g)].filter((m) => m[0] !== "/").map((m) => m[2] ?? m[0]))
}

/** What the ? list calls a key by its sign, the guide calls by its name. */
const NAMES: Record<string, string[]> = { "⇥": ["Tab"], "⏎": ["Enter"], "⌫": ["Backspace"], "↑↓": ["↑", "↓"], "⇧↓": ["shift+↓"], "⇧↑": ["shift+↑"], esc: ["Esc"], " ": ["space"] }
/** "J K / ⇧↓ ⇧↑" as its four keys. A / alone is a key itself. */
function names(label: string): string[] {
  const all = label.split(" ")
  return all.filter((k) => all.length === 1 || k !== "/").flatMap((k) => NAMES[k] ?? [k])
}

// The view starts when it is imported, so its ? list is read from the source: the first text of every entry. Your own keys
// at its end have none.
const list = read("src/apps/files.ts").match(/^const KEYS: \[string, string\]\[\] = \[\n([\s\S]*?)^\]/m)?.[1] ?? ""
const labels: string[] = [], unread: string[] = []
for (const line of list.split("\n").filter((l) => l.trim() && !l.includes("...[...OWN].map("))) {
  const label = line.match(/\["([^"]+)", /)?.[1]
  if (label) labels.push(label)
  else unread.push(`can't read ${line.trim()}`)
}
const keys = rows(KEYS)
// All of a row's keys, so "-" isn't found in the row of "+ - 0 1", nor esc in the one that says what it does in the editor.
report("docs-keys", labels.length, [...unread, ...labels.filter((l) => !keys.some((row) => row.join(" ") === names(l).join(" ")))])
report("docs-reserved-keys", FILES_KEYS.length, FILES_KEYS.filter((k) => !keys.some((row) => row.includes(k === " " ? "space" : k))))

type Schema = { properties?: Record<string, Schema>; additionalProperties?: boolean | Schema }
/** The settings under one, by their whole names: files.preview.bind, files.commands.<key>.run. */
function settings(s: Schema | undefined, path: string): string[] {
  const each = typeof s?.additionalProperties === "object" ? s.additionalProperties : undefined
  if (s?.properties) return Object.entries(s.properties).flatMap(([name, sub]) => settings(sub, `${path}.${name}`))
  return each?.properties ? settings(each, `${path}.<key>`) : [path]
}
const schema: Schema = JSON.parse(read("config.schema.json")), wanted = ["files", "webpane"].flatMap((name) => settings(schema.properties?.[name], name))
const said = new Set(rows(SETTINGS).map((row) => row[0]))
report("docs-settings", wanted.length, wanted.filter((s) => !said.has(s)))

for (const file of ["README.md", GUIDE, "webpane/README.md", "CHANGELOG.md"]) {
  const text = read(file).replace(/^ *(```+|~~~+)[\s\S]*?^ *\1 *$/gm, "").replace(/(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, "")
  // Images too. A link with a scheme isn't a file of ours, and one that is only a # stays on its page.
  const links = [...text.matchAll(/\]\(<?([^()<>\s]+)/g)].map((m) => m[1]!).filter((l) => !/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(l))
  const missing = links.filter((l) => !existsSync(join(ROOT, dirname(file), decodeURI(l.replace(/[?#].*/, "")))))
  if (!read(file)) report(`docs-links ${file}`, 1, ["it isn't there"])
  else if (!links.length) console.log(`ok    docs-links ${file} (no links to files)`)
  else report(`docs-links ${file}`, links.length, missing.map((l) => `${l} isn't there`))
}
process.exit(bad ? 1 : 0)
