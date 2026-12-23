// The newest files under some folders, checked in a temp folder with set modification times.
import { execFileSync } from "node:child_process"
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, extname, join, relative } from "node:path"
import { gitIgnored, recentFiles, watchFiles } from "../src/recent.ts"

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

  ok("also enters a folder that is left out otherwise", () => names([docs], { ignore, also: ["drafts", ".git"], limit: 2 }), ["docs/.git/x.md", "docs/drafts/d.md"])
  ok("wants picks files by their path", () => names([docs], { ignore, wants: (p) => p.endsWith(".txt") }), ["docs/notes.txt"])

  // Files as they are written, in a repo that ignores out/.
  const repo = realpathSync(mkdtempSync(join(root, "repo-"))), wait = (ms: number) => new Promise((r) => setTimeout(r, ms)), put = (path: string, text = "x") => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text) }
  execFileSync("git", ["init", "-q", repo])
  writeFileSync(join(repo, ".gitignore"), "out/\n*.tmp.md\n")
  for (const f of ["a/b/old.md", "out/old.md", "inner/keep.md"]) put(f)
  const ignored = [...await gitIgnored(["a/b/old.md", "out/old.md", "out", "x.tmp.md", "gone/not.md"].map((f) => join(repo, f)))].map((f) => relative(repo, f)).sort()
  ok("what git ignores, also a folder and a file that isn't there", () => ignored, ["out", "out/old.md", "x.tmp.md"])
  const none = [...await gitIgnored([join(docs, "new.md")])]
  ok("without a repo nothing is ignored", () => none, [])

  /** What a watch tells of while `run` writes, as names and sizes. */
  const told = async (run: () => unknown, opts: Partial<Parameters<typeof watchFiles>[1]> = {}, at = repo) => {
    const got: string[] = [], w = watchFiles([at], { wants: (p) => extname(p) === ".md", ...opts }, (f) => got.push(`${relative(repo, f.path)} ${f.size}`))
    await wait(200)
    await run()
    await wait(1000)
    w.close()
    return got
  }
  const says = async (name: string, want: string[], ...a: Parameters<typeof told>) => { const got = await told(...a); ok(name, () => got, want) }
  await says("a file in a new folder is told of once", ["a/new/deep/r.md 5"], () => put("a/new/deep/r.md", "hello"))
  await says("in two halves 200 ms apart: once, whole", ["a/half.md 8"], async () => { put("a/half.md", "one "); await wait(200); appendFileSync(join(repo, "a/half.md"), "two "); })
  await says("changed again: told of again", ["a/twice.md 1", "a/twice.md 2"], async () => { put("a/twice.md", "1"); await wait(800); put("a/twice.md", "12") })
  await says("of several at a time the newest", ["a/last.md 1"], async () => { put("a/first.md"); await wait(30); put("a/last.md") })
  await says("not one of another kind, an empty one, a dotfile, in node_modules, or ignored by name", [], () => { put("a/x.log"); put("a/empty.md", ""); put(".h/x.md"); put("node_modules/x.md"); put("drafts/x.md") }, { ignore })
  await says("not what git ignores", [], () => { put("out/new.md"); put("x.tmp.md") })
  await says("an ignored one doesn't hide the one before it", ["a/seen.md 1"], async () => { put("a/seen.md"); await wait(30); put("out/newer.md") })
  await says("a folder named in also is told of, ignored by git or by name", ["out/also.md 1", "drafts/also.md 2"], async () => { put("out/also.md"); await wait(800); put("drafts/also.md", "xx") }, { ignore, also: ["out", "drafts"] })
  await says("a root that is ignored itself", ["out/in.md 1"], () => put("out/in.md"), {}, join(repo, "out"))
  await says("a file moved in, also an old one", ["a/moved.md 1"], () => renameSync(join(repo, "inner/keep.md"), join(repo, "a/moved.md")))
  await says("a link to a file elsewhere isn't", [], () => symlinkSync(join(docs, "new.md"), join(repo, "a/link.md")))
  await says("fits has the last word", [], () => put("a/big.md", "xxxx"), { fits: (f) => f.size < 4 })
  const late: string[] = [], shut = watchFiles([repo], { wants: () => true }, (f) => late.push(f.path))
  put("a/late.md")
  await wait(150)
  shut.close()
  await wait(700)
  ok("closed before it settled: nothing", () => late, [])
  // A folder that can't be watched is read again: here it isn't there yet when the watch starts.
  const later = join(repo, "later")
  await says("where a folder can't be watched it is read again", ["later/s.md 3"], async () => { put("later/s.md", "abc"); await wait(1200) }, { every: 300 }, later)
} finally { rmSync(root, { recursive: true, force: true }) }
process.exit(bad ? 1 : 0)
