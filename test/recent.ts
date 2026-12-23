// The newest files under some folders, checked in a temp folder with set modification times.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"
import { recentFiles } from "../src/recent.ts"

const root = mkdtempSync(join(tmpdir(), "rexdeck-recent-"))
let bad = 0
function ok(name: string, run: () => unknown, want: unknown) {
  let got: unknown
  try { got = run() } catch (e) { got = `threw ${e}` }
  const good = JSON.stringify(got) === JSON.stringify(want)
  if (!good) bad++
  console.log((good ? "ok    " : "FAIL  ") + name + (good ? "" : `\n      want ${JSON.stringify(want)}\n      got  ${JSON.stringify(got)}`))
}
/** A file last written `age` minutes ago. */
function file(path: string, age: number, text = "x") {
  const p = join(root, path)
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, text)
  utimesSync(p, 1_800_000_000 - age * 60, 1_800_000_000 - age * 60)
}
const names = (...a: Parameters<typeof recentFiles>) => recentFiles(...a).map((f) => relative(root, f.path))

try {
  file("docs/old.md", 30)
  file("docs/new.md", 1, "hello")
  file("docs/sub/report.html", 5)
  file("docs/sub/deep/er/Notes.MARKDOWN", 10)
  file("docs/node_modules/pkg/readme.md", 0)
  file("docs/.hidden.md", 0)
  file("docs/.git/x.md", 0)
  file("docs/notes.txt", 0)
  file("docs/drafts/d.md", 0)
  file("elsewhere/linked.md", 0)
  symlinkSync(join(root, "elsewhere"), join(root, "docs/link"))
  const docs = join(root, "docs"), ignore = ["drafts"]
  const all = ["docs/new.md", "docs/sub/report.html", "docs/sub/deep/er/Notes.MARKDOWN", "docs/old.md"]

  ok("newest first; node_modules, dotfiles, .txt, ignored names and linked folders left out", () => names([docs], { ignore }), all)
  ok("limit cuts the list", () => names([docs], { ignore, limit: 2 }), all.slice(0, 2))
  ok("ignore is what leaves a folder out", () => names([docs], { limit: 1 }), ["docs/drafts/d.md"])
  ok("path, time and size", () => recentFiles([docs], { ignore, limit: 1 }), [{ path: join(docs, "new.md"), mtimeMs: (1_800_000_000 - 60) * 1000, size: 5 }])
  ok("extensions", () => names([docs], { extensions: [".txt"] }), ["docs/notes.txt"])
  ok("maxDepth", () => names([docs], { ignore, maxDepth: 1 }), ["docs/new.md", "docs/sub/report.html", "docs/old.md"])
  ok("a root that doesn't exist gives an empty list", () => recentFiles([join(root, "nope")]), [])
  ok("a root that is a file, or missing, doesn't hide the others", () => names([join(docs, "old.md"), join(root, "nope"), join(root, "elsewhere")]), ["elsewhere/linked.md"])
  ok("a root inside another root is listed once", () => names([docs, join(docs, "sub")], { ignore }), all)
  ok("a root may be a link", () => names([join(docs, "link")]), ["docs/link/linked.md"])

  mkdirSync(join(root, "huge"))
  for (let i = 0; i < 20_500; i++) writeFileSync(join(root, "huge", i + ".md"), "")
  ok("reading stops after 20,000 entries", () => recentFiles([join(root, "huge")], { limit: 1e6 }).length, 20_000)
} finally { rmSync(root, { recursive: true, force: true }) }
process.exit(bad ? 1 : 0)
