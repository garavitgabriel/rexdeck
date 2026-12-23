// Search: in one text, and across a project made for it: the fixtures, and beside them what must be left out.
import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"
import { findInText, groupByFile, searchFiles, type FileMatch, type QueryOptions, type SearchItem, type SearchOptions } from "../src/search.ts"

setTimeout(() => { console.log("FAIL  still running after 60 seconds"); process.exit(1) }, 60_000).unref()
let bad = 0
const ok = (name: string, got: unknown, want: unknown = true) => {
  const pass = JSON.stringify(got) === JSON.stringify(want)
  if (!pass) bad++
  console.log(pass ? `ok    ${name}` : `FAIL  ${name}\n      want ${JSON.stringify(want)}\n      got  ${JSON.stringify(got)}`)
}

// ── in one text ──
/** Each match as "line:start text", its text cut out of the line with the offsets. */
const find = (text: string, query: string, opts?: QueryOptions & { limit?: number }) => {
  const r = findInText(text, query, opts), lines = text.split(/\r\n?|\n/)
  return "error" in r ? r : r.map((m) => `${m.line}:${m.start} ${lines[m.line]!.slice(m.start, m.end)}`)
}
const notes = readFileSync(join(import.meta.dirname, "fixtures/search/notes.md"), "utf8")
ok("smart case: a query in lower case finds any case", find("Plan\nthe plan, PLAN", "plan"), ["0:0 Plan", "1:4 plan", "1:10 PLAN"])
ok("smart case: an upper-case letter in it finds that case only", find("Plan\nthe plan, PLAN", "Plan"), ["0:0 Plan"])
ok("smart case: É counts as upper case, the S of \\S doesn't", [find("été Été", "Été"), find("Foo1", "foo\\S", { regex: true })], [["0:4 Été"], ["0:0 Foo1"]])
ok("a query is text: its signs mean nothing", find("a.b axb (a.b)", "a.b"), ["0:0 a.b", "0:9 a.b"])
ok("whole word", find("cat concat cats cat_1 (cat) cat", "cat", { word: true }), ["0:0 cat", "0:23 cat", "0:28 cat"])
ok("whole word beside a letter that isn't ASCII, and with a sign at its end", [find("éclair clair", "clair", { word: true }), find("total(x) subtotal(x)", "total(", { word: true })], [["0:7 clair"], ["0:0 total("]])
ok("a regular expression, with ^ and $ for each line", find("one 12\n345\nsix", "^\\d+$|\\d\\d", { regex: true }), ["0:4 12", "1:0 345"])
ok("a regular expression stays in its line, and empty matches are left out", find("a b\n\n😀 bb", "\\s|b*", { regex: true }), ["0:1  ", "0:2 b", "2:2  ", "2:3 bb"])
ok("a regular expression and whole word", find("tea team tee", "te.", { regex: true, word: true }), ["0:0 tea", "0:9 tee"])
ok("a { as people write it in a pattern", find("if (x) { y }", "\\) {", { regex: true }), ["0:5 ) {"])
ok("a bad regular expression gives an error", [findInText("a(b", "(b", { regex: true }), findInText("a", "\\p{Nope}", { regex: true })], [{ error: "Unterminated group" }, { error: "Invalid property name" }])
ok("a pattern that is too much for a line of 16 MB gives an error too, and is fine on 64 KB", [findInText("a".repeat(16e6), "^(a|b)*c", { regex: true }), findInText("a".repeat(65536), "^(a|b)*c", { regex: true })], [{ error: "This pattern needs too much memory on a line this long" }, []])
ok("the same characters as text are no error", find("a(b", "(b"), ["0:1 (b"])
ok("a CRLF text: its line numbers, and $ before the \\r", [find("one\r\ntwo\r\n\r\ntwo", "two"), find("one\r\ntwo\r\n\r\ntwo", "o$", { regex: true })], [["1:0 two", "3:0 two"], ["1:2 o", "3:2 o"]])
ok("a single \\r ends a line too, as in the reader", find("one\rtwo\n\rtwo", "two"), ["1:0 two", "3:0 two"])
ok("the last line, without a newline", find("one\ntwo", "two"), ["1:0 two"])
ok("right after a wide character and an emoji", find("漢x 😀x 👩‍💻x", "x"), ["0:1 x", "0:5 x", "0:12 x"])
ok("a pattern counts an emoji as one character", find("a😀b", "a.b", { regex: true }), ["0:0 a😀b"])
ok("the fixture page", find(notes, "harbour", { word: true }), ["0:2 Harbour", "2:4 harbour", "3:0 Harbour", "4:3 harbour", "4:15 harbour", "4:29 harbour", "5:30 harbour"])
ok("a limit, an empty query and an empty text", [find("a a a", "a", { limit: 2 }), find("abc", ""), find("", "a")], [["0:0 a", "0:2 a"], [], []])

// ── across a project ──
const top = mkdtempSync(join(tmpdir(), "rexdeck-search-")), root = join(top, "project")
const put = (path: string, text: string | Buffer) => { const p = join(top, path); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text) }
/** Everything a search gives; the paths from the folder of this test. */
const all = async (roots: string[], query: string, opts?: SearchOptions) => {
  const items: SearchItem[] = []
  for await (const m of searchFiles(roots.map((r) => join(top, r)), query, opts)) items.push("path" in m ? { ...m, path: relative(top, m.path) } : m)
  return items
}
const isMatch = (m: SearchItem): m is FileMatch => "path" in m
const paths = async (...a: Parameters<typeof all>) => [...new Set((await all(...a)).map((m) => (isMatch(m) ? m.path : JSON.stringify(m))))]
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))

try {
  cpSync(join(import.meta.dirname, "fixtures/search"), root, { recursive: true })
  put("project/.gitignore", "built/\n*.tmp\n")
  put("project/built/out.md", "harbour in a folder that git ignores\n"); put("project/guide/built/out.md", "harbour in another\n"); put("project/guide/scratch.tmp", "harbour in a file that git ignores\n")
  put("project/node_modules/pkg/readme.md", "harbour in a package\n"); put("project/guide/node_modules/readme.md", "harbour in a package\n")
  put("project/.env.md", "harbour in a dotfile\n"); put("project/.cache/x.md", "harbour in a dot folder\n")
  put("project/drafts/d.md", "harbour in a draft\n")
  put("project/data.bin", Buffer.from("harbour\0harbour\n")); put("project/big.txt", "harbour\n" + "x".repeat(200_000))
  put("outside/o.md", "harbour in a linked folder\n"); symlinkSync(join(top, "outside"), join(root, "linked"))
  const opts = { ignore: ["drafts"], maxSize: 0.1 }
  const shown = ["project/guide/deep/plan.md", "project/guide/berths2.ts", "project/guide/berths10.ts", "project/notes.md"]
  const plain = ["project/built/out.md", "project/guide/built/out.md", "project/guide/deep/plan.md", "project/guide/berths2.ts", "project/guide/berths10.ts", "project/guide/scratch.tmp", "project/notes.md"]

  ok("without git: node_modules, dotfiles, ignored names, a binary, a large file and a linked folder are left out", await paths(["project"], "harbour", opts), plain)
  execFileSync("git", ["init", "-q"], { cwd: root })
  ok("in a git project: what .gitignore names is left out too, and the order is the tree's", await paths(["project"], "harbour", opts), shown)
  ok("a match in a nested folder: its line, its column and the text", (await all(["project"], "three folders", opts)), [{ path: "project/guide/deep/plan.md", line: 2, column: 13, text: "One harbour, three folders down.", start: 13, end: 26 }])
  ok("each rule by itself: the draft, the large file", [await paths(["project"], "draft", { maxSize: 0.1 }), await paths(["project"], "harbour", { ...opts, maxSize: 1 })], [["project/drafts/d.md"], [...shown.slice(0, 3), "project/big.txt", "project/notes.md"]])
  execFileSync("git", ["add", "-f", "guide/scratch.tmp"], { cwd: root })
  ok("a file that is tracked isn't ignored", (await paths(["project"], "file that git", opts)), ["project/guide/scratch.tmp"])
  ok("a root further down in the project, and one that is itself ignored", [await paths(["project/guide"], "harbour in", opts), await paths(["project/built"], "harbour", opts)], [["project/guide/scratch.tmp"], ["project/built/out.md"]])
  ok("a root inside another is searched once; one that isn't there is passed over", await paths(["project", "nope", "project/guide"], "harbour", { ...opts, extensions: ["ts", ".MD"] }), shown)
  const PATH = process.env.PATH
  process.env.PATH = join(top, "nothing")
  ok("without a git program the same walk still works", await paths(["project"], "harbour", opts), plain)
  process.env.PATH = PATH
  ok("a bad regular expression is the only item", await all(["project"], "(", { regex: true }), [{ error: "Unterminated group" }])

  // ── what is long ──
  put("long/crlf.txt", "one\r\n漢 two\r\nthree two")
  ok("a CRLF file, with a match in the last line without a newline", (await all(["long"], "two")).map((m) => isMatch(m) && [m.line, m.column, m.text]), [[1, 2, "漢 two"], [2, 6, "three two"]])
  // Files are read 32 KB at a time. é is two bytes, so in one of the two texts a cut falls in the middle of it.
  const row = "é".repeat(20) + " row\r\n", many = row.repeat(4000)
  for (const pad of ["", "x"]) put(`parts/p${pad}.txt`, pad + many.replace(/row(?=\r\n$)/, "needle") + "needle")
  ok("line numbers and offsets in a file that is read in parts", (await all(["parts"], "needle")).map((m) => isMatch(m) && [m.line, m.column]), [[3999, 21], [4000, 0], [3999, 21], [4000, 0]])
  ok("the same matches as findInText, in each file", groupByFile((await all(["parts"], "row$", { regex: true, limit: 1e6, perFile: 1e6 })).filter(isMatch)).map((g) => JSON.stringify(g.matches.map((m) => [m.line, m.column])) === JSON.stringify((findInText(readFileSync(join(top, g.path), "utf8"), "row") as { line: number; start: number }[]).map((m) => [m.line, m.start]))), [true, true])
  // One long line, with a match every 1,009 characters; \r\n after it, on every place of a cut.
  const long = ("😀" + "-".repeat(1000) + "needle").repeat(100)
  for (let i = 0; i < 3; i++) put(`line/${i}.txt`, "\r\n" + "x".repeat(65535 - 2 - i) + "\r\nneedle\r\n" + long + "\r\nneedle")
  const cuts = (await all(["line"], "needle", { perFile: 1000 })).filter(isMatch)
  ok("a line that is searched in pieces: every match once, in its place", [0, 1, 2].map((i) => { const got = cuts.filter((m) => m.path === `line/${i}.txt`); return JSON.stringify(got.map((m) => [m.line, m.column])) === JSON.stringify([[2, 0], ...Array.from({ length: 100 }, (_, n) => [3, n * 1008 + 1002]), [4, 0]]) }), [true, true, true])
  ok("^ is only the start of that line", (await all(["line"], "^[-x]|^needle", { regex: true })).filter(isMatch).map((m) => `${m.line}:${m.column}`), ["1:0", "2:0", "4:0", "1:0", "2:0", "4:0", "1:0", "2:0", "4:0"])
  ok("the text: about 200 characters round the match, no half emoji, and where the match is in it", cuts.every((m) => m.text.slice(m.start, m.end) === "needle" && m.text.length <= 202 && m.text.isWellFormed()) && cuts[50]!.text.length > 190 && cuts[50]!.text.startsWith("…-") && cuts[50]!.text.endsWith("-…"))

  put("edge/e.txt", "😀".repeat(300) + "-needle-" + "😀".repeat(300)) // both ends of the text would fall inside an emoji
  ok("the text is never cut inside an emoji", (await all(["edge"], "needle")).map((m) => isMatch(m) && [m.column, m.text.isWellFormed(), m.text.slice(m.start, m.end)]), [[601, true, "needle"]])
  execFileSync("mkfifo", [join(top, "outside/pipe")]); mkdirSync(join(top, "links"))
  for (const [name, to] of [["a.md", "o.md"], ["b.md", "pipe"], ["c.md", "gone"], ["d.md", "."]]) symlinkSync(join(top, "outside", to!), join(top, "links", name!))
  ok("a link to a file is searched; one to a pipe, to nothing or to a folder is passed over", await paths(["links"], "harbour"), ["links/a.md"])

  // ── limits, aborting, drawing ──
  for (let i = 0; i < 60; i++) put(`many/f${i}.txt`, "word\n".repeat(i === 59 ? 3 : 60))
  const cut = await all(["many"], "word"), last = (items: SearchItem[]) => items.at(-1)
  ok("the limit: 2,000 matches, 50 a file, and then truncated", [cut.length, last(cut), groupByFile(cut).every((g) => g.count === 50)], [2001, { truncated: true }, true])
  ok("a limit of its own", [await all(["many"], "word", { limit: 2, perFile: 1 })].map((a) => [a.length, last(a)]), [[3, { truncated: true }]])
  ok("truncated also when only a file had more, and not when nothing was left out", [last(await all(["many"], "word", { limit: 1e6 })), isMatch(last(await all(["many"], "word", { limit: 59 * 60 + 3, perFile: 60 }))!)], [{ truncated: true }, true])
  ok("groupByFile: the files in order, each with its matches and a count", groupByFile(await all(["project"], "harbour", { ...opts, extensions: [".ts", ".md"] })).map((g) => [g.path, g.count, g.matches.length]), shown.map((p) => [p, p.endsWith("notes.md") ? 8 : 1, p.endsWith("notes.md") ? 8 : 1]))

  const line = "2026-12-23T14:42:33.120Z INFO session 4aeb6a0 wrote src/apps/files.ts, 2073 lines, in 12 ms\n"
  const log = line.repeat(Math.ceil((20 * 1024 * 1024) / line.length))
  let t = performance.now()
  const hits = findInText(log + "the needle", "needle")
  t = performance.now() - t
  ok(`findInText on a 20 MB log, a word at its end: ${t.toFixed(0)} ms`, [hits, t < 1000], [[{ line: log.length / line.length, start: 4, end: 10 }], true])

  for (let i = 0; i < 3; i++) put(`logs/${i}.txt`, log)
  /** Searches the logs, 60 MB; how long the longest wait for a timer was, and how long it all took. */
  const watch = async (signal?: AbortSignal) => {
    const start = performance.now(), items: SearchItem[] = []
    let gap = 0, from = start
    const timer = setInterval(() => { const now = performance.now(); gap = Math.max(gap, now - from); from = now }, 1)
    for await (const m of searchFiles([join(top, "logs")], "nowhere|INFO", { regex: true, maxSize: 30, limit: 1e9, perFile: 1e9, signal })) items.push(m)
    clearInterval(timer)
    return { items, gap: Math.max(gap, performance.now() - from), took: performance.now() - start }
  }
  const stop = new AbortController()
  let at = 0
  setTimeout(() => { at = performance.now(); stop.abort() }, 100)
  const some = await watch(stop.signal), after = performance.now() - at
  ok(`aborting stops it: ${after.toFixed(1)} ms after, with ${some.items.length} matches so far and nothing after them`, [at > 0 && after < 50, some.items.length > 0 && some.items.length < 3 * log.length / line.length, isMatch(last(some.items)!)], [true, true, true])
  const early = new AbortController(); early.abort()
  ok("aborted before it starts: nothing", await all(["project"], "harbour", { signal: early.signal }), [])
  rmSync(join(top, "logs"), { recursive: true }); put("logs/0.txt", log)
  await wait(50)
  const whole = await watch()
  ok(`a caller gets its turn while a 20 MB file is searched: the longest wait was ${whole.gap.toFixed(1)} ms of ${whole.took.toFixed(0)}`, [whole.items.length, whole.gap < 100], [log.length / line.length, true])
} finally { rmSync(top, { recursive: true, force: true }) }
process.exit(bad ? 1 : 0)
