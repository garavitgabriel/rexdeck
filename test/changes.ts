// What git says has changed, in projects made for it: the files, one file's diff, and when to look again.
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { changedFiles, fileDiff, since, watchChanges, type Changes, type DiffLine, type FileDiff, type NoChanges } from "../src/changes.ts"

setTimeout(() => { console.log("FAIL  still running after 60 seconds"); process.exit(1) }, 60_000).unref()
// Only what a test sets itself: not the person's config, nor the place of the project this may be run from.
for (const k of Object.keys(process.env)) if (k.startsWith("GIT_")) delete process.env[k]
Object.assign(process.env, { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" })

let bad = 0
/** The same whatever the order of names. */
const text = (v: unknown): string => JSON.stringify(v, (_, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x)) ?? "undefined"
function ok(name: string, got: unknown, want: unknown = true) {
  const good = text(got) === text(want)
  if (!good) bad++
  console.log(good ? `ok    ${name}` : `FAIL  ${name}\n      want ${text(want)}\n      got  ${text(got)}`)
}

const temp = realpathSync(mkdtempSync(join(tmpdir(), "rexdeck-changes-")))
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
const put = (path: string, body: string | Buffer) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, body) }
const rows = (n: number, word = "line") => Array.from({ length: n }, (_, i) => `${word} ${i + 1}\n`).join("")
function project(name: string) {
  const top = join(temp, name)
  mkdirSync(top); git(top, "init", "-q", "-b", "main"); git(top, "config", "user.name", "Test"); git(top, "config", "user.email", "test@example.com")
  return top
}
const commit = (top: string, message = "x") => { git(top, "add", "-A"); git(top, "commit", "-q", "-m", message) }
const names = (c: Changes | NoChanges, top: string) => (c.git ? Object.fromEntries([...c.files].map(([p, f]) => [relative(top, p), f.from ? { ...f, from: relative(top, f.from) } : f])) : c)
const folders = (c: Changes | NoChanges, top: string) => (c.git ? Object.fromEntries([...c.folders].map(([p, n]) => [relative(top, p) || ".", n])) : c)
const hunks = (d: FileDiff) => ("hunks" in d ? d.hunks : [])
const lines = (d: FileDiff) => hunks(d).flatMap((h) => h.lines)
/** A line as `git diff` writes it, with its numbers. */
const line = (l: DiffLine) => `${l.oldLine ?? "."} ${l.newLine ?? "."} ${{ context: " ", add: "+", remove: "-" }[l.kind]}${l.text}`

try {
  // ── a project with one of everything ──
  const top = project("shop"), at = (name: string) => join(top, name)
  for (const f of ["src/edited.ts", "src/staged.ts", "src/both.ts", "src/deep/gone.ts", "old name.md", "clash.txt", "same.txt", "kept.txt"]) put(at(f), rows(10, f))
  put(at(".gitignore"), "out/\n*.log\n"); put(at("pic.bin"), Buffer.from([1, 0, 2, 3]))
  commit(top)
  git(top, "checkout", "-q", "-b", "other"); put(at("clash.txt"), "theirs\n"); commit(top)
  git(top, "checkout", "-q", "main"); put(at("clash.txt"), "ours\n"); commit(top)
  try { git(top, "merge", "other") } catch {} // it stops at the conflict
  put(at("src/edited.ts"), rows(10, "src/edited.ts").replace("ts 5\n", "ts five\nand more\n"))
  put(at("src/staged.ts"), rows(12, "src/staged.ts")); git(top, "add", "src/staged.ts")
  put(at("src/both.ts"), rows(11, "src/both.ts")); git(top, "add", "src/both.ts"); put(at("src/both.ts"), rows(12, "src/both.ts"))
  rmSync(at("src/deep"), { recursive: true })
  git(top, "mv", "old name.md", "new name.md"); put(at("new name.md"), rows(10, "old name.md") + "one more\n")
  put(at("notes/ideas/a b.md"), "one\ntwo"); put(at("notes/café.md"), "un\n"); put(at("notes/data.bin"), Buffer.from([0, 10, 0])); symlinkSync("../same.txt", at("notes/link"))
  put(at("pic.bin"), Buffer.from([1, 0, 9, 9]))
  put(at("out/report.md"), "ignored\n"); put(at("run.log"), "ignored\n")

  const all = await changedFiles(top), found = names(all, top) as Record<string, unknown>
  ok("a modified file, not staged", found["src/edited.ts"], { state: "modified", staged: false, added: 2, removed: 1 })
  ok("a staged file", found["src/staged.ts"], { state: "modified", staged: true, added: 2, removed: 0 })
  ok("a file staged and then edited again: staged, with the lines of both", found["src/both.ts"], { state: "modified", staged: true, added: 2, removed: 0 })
  ok("an untracked file inside an untracked folder, with a space in its name", found["notes/ideas/a b.md"], { state: "new", staged: false, added: 2, removed: 0 })
  ok("a name with é", found["notes/café.md"], { state: "new", staged: false, added: 1, removed: 0 })
  ok("a deleted file, its folder too", found["src/deep/gone.ts"], { state: "deleted", staged: false, added: 0, removed: 10 })
  ok("a renamed file, edited after it: one entry, with where it was", [found["new name.md"], found["old name.md"]], [{ state: "renamed", staged: true, added: 1, removed: 0, from: "old name.md" }, undefined])
  ok("a conflicted file", found["clash.txt"], { state: "conflict", staged: false, added: 4, removed: 0 })
  ok("a binary file has no counts, tracked or not", [found["pic.bin"], found["notes/data.bin"]], [{ state: "modified", staged: false }, { state: "new", staged: false }])
  ok("a link is one line, not the file it points to", found["notes/link"], { state: "new", staged: false, added: 1, removed: 0 })
  ok("ignored files and files that are as they were are absent", Object.keys(found).filter((f) => /^out|log$|same|kept|gitignore/.test(f)), [])
  ok("nothing else", Object.keys(found).length, 11)
  ok("folder counts add up", folders(all, top), { ".": 11, src: 4, "src/deep": 1, notes: 4, "notes/ideas": 1 })

  ok("from a sub-folder: the same files, and the folders in it", await changedFiles(at("src")).then((c) => [text(names(c, top)) === text(found), folders(c, top)]), [true, { src: 4, "src/deep": 1 }])
  symlinkSync(top, join(temp, "link"))
  ok("through a link: paths start as the root was written", await changedFiles(join(temp, "link/src")).then((c) => c.git && [c.files.has(join(temp, "link/src/edited.ts")), c.files.has(join(temp, "link/clash.txt")), c.folders.get(join(temp, "link/src"))]), [true, true, 4])
  for (const [k, v] of [["color.ui", "always"], ["diff.external", "false"], ["diff.relative", "true"], ["diff.renames", "false"], ["diff.noprefix", "true"], ["diff.context", "0"], ["status.showUntrackedFiles", "no"], ["status.relativePaths", "true"]] as const) git(top, "config", k, v)
  ok("the person's git config changes nothing", await changedFiles(at("src")).then((c) => text(names(c, top)) === text(found)) && lines(await fileDiff(at("src/edited.ts"))).length === 9)

  // ── what `status` and `diff` don't agree on ──
  const odd = project("odd"), oddAt = (name: string) => join(odd, name)
  for (const f of ["cached.txt", "back.txt", "[a].txt", "a.txt"]) put(oddAt(f), rows(3, f))
  commit(odd)
  git(odd, "rm", "-q", "--cached", "cached.txt"); put(oddAt("cached.txt"), rows(4, "cached.txt"))
  put(oddAt("back.txt"), "x\n"); git(odd, "add", "back.txt"); put(oddAt("back.txt"), rows(3, "back.txt"))
  put(oddAt("brief.txt"), "x\n"); git(odd, "add", "brief.txt"); rmSync(oddAt("brief.txt"))
  put(oddAt("a.txt"), "x\n"); mkdirSync(oddAt("inner")); git(oddAt("inner"), "init", "-q"); put(oddAt("inner/x.md"), "x\n")
  ok("out of the index but on disk; staged and put back; staged and deleted; another project inside", names(await changedFiles(odd), odd), {
    "cached.txt": { state: "modified", staged: true }, "back.txt": { state: "modified", staged: true, added: 0, removed: 0 }, "brief.txt": { state: "deleted", staged: true, added: 0, removed: 0 },
    "a.txt": { state: "modified", staged: false, added: 1, removed: 3 }, inner: { state: "new", staged: false },
  })
  ok("the diff of a file out of the index but on disk is what changed in it", lines(await fileDiff(oddAt("cached.txt"))).filter((l) => l.kind !== "context").map(line), [". 4 +cached.txt 4"])
  ok("a name with [ ] is a name, not a pattern", await fileDiff(oddAt("[a].txt")), { hunks: [], added: 0, removed: 0 })

  // ── other places ──
  const bare = project("empty")
  ok("a project with no commit and no file", await changedFiles(bare).then((c) => [names(c, bare), folders(c, bare)]), [{}, {}])
  put(join(bare, "a.md"), "a\n"); put(join(bare, "b/c.md"), "b\nc\n"); git(bare, "add", "a.md")
  ok("a project with no commit yet", await changedFiles(bare).then((c) => [names(c, bare), folders(c, bare)]), [{ "a.md": { state: "new", staged: true, added: 1, removed: 0 }, "b/c.md": { state: "new", staged: false, added: 2, removed: 0 } }, { ".": 2, b: 1 }])
  ok("a diff in it", lines(await fileDiff(join(bare, "a.md"))).map(line), [". 1 +a"])
  const tree = join(temp, "tree")
  git(odd, "worktree", "add", "-q", "-b", "side", tree); put(join(tree, "a.txt"), rows(4, "a.txt")); put(join(tree, "sub/n.md"), "n\n"); git(tree, "add", "sub/n.md")
  ok("a linked worktree has its own changes", names(await changedFiles(tree), tree), { "a.txt": { state: "modified", staged: false, added: 1, removed: 0 }, "sub/n.md": { state: "new", staged: true, added: 1, removed: 0 } })
  mkdirSync(join(temp, "plain")); put(join(temp, "plain/x.md"), "x\n")
  ok("not a git project", [await changedFiles(join(temp, "plain")), await changedFiles(join(temp, "nowhere")), await since(join(temp, "plain"), "session", { after: 0 })], [{ git: false }, { git: false }, { git: false }])
  ok("a diff outside a project, of a folder and of nothing says why there is none", [await fileDiff(join(temp, "plain/x.md")), await fileDiff(at("src")), await fileDiff(at("nothing.md"))], [{ error: "not in a git project" }, { error: "a folder has no diff" }, { error: "no such file" }])

  // ── since ──
  const log = project("log"), logAt = (name: string) => join(log, name), old = Date.now() - 3_600_000, start = old + 1_800_000
  const aged = (name: string, ms: number) => utimesSync(logAt(name), ms / 1000, ms / 1000)
  put(logAt(".gitignore"), "out/\nnode_modules/\n"); put(logAt("a.md"), rows(5)); put(logAt("b.md"), rows(5, "b")); put(logAt("c.md"), rows(5, "c")); commit(log)
  const first = git(log, "rev-parse", "HEAD")
  git(log, "branch", "before"); put(logAt("a.md"), rows(6)); put(logAt("made.md"), "made\n"); git(log, "mv", "b.md", "moved.md"); commit(log)
  put(logAt("c.md"), rows(7, "c")); git(log, "add", "c.md"); put(logAt("loose.md"), "loose\n")
  const sinceFirst = {
    "a.md": { state: "modified", staged: false, added: 1, removed: 0 }, "made.md": { state: "new", staged: false, added: 1, removed: 0 }, "moved.md": { state: "renamed", staged: false, added: 0, removed: 0, from: "b.md" },
    "c.md": { state: "modified", staged: true, added: 2, removed: 0 }, "loose.md": { state: "new", staged: false, added: 1, removed: 0 },
  }
  ok("since a commit: what was committed after it, and what isn't committed", names(await since(log, first), log), sinceFirst)
  ok("since a branch: the same", names(await since(log, "before"), log), sinceFirst)
  ok("since a ref that isn't there, or looks like an option", [await since(log, "nope"), await since(log, "--all")], [{ git: false, error: "git doesn't know nope" }, { git: false, error: "git doesn't know --all" }])
  put(logAt("out/deep/report.md"), "r\n"); put(logAt("out/stale.md"), "s\n"); put(logAt("node_modules/p/x.js"), "x\n"); put(logAt("skip/s.md"), "s\n"); put(logAt("skip/.gitignore"), "*\n")
  for (const f of [".gitignore", "a.md", "moved.md", "out/stale.md"]) aged(f, old)
  const session = await since(log, "session", { after: start, ignore: ["skip"] })
  ok("since a time: what isn't committed, an ignored file written after it, and one committed after it", names(session, log), {
    "c.md": sinceFirst["c.md"], "loose.md": sinceFirst["loose.md"], "made.md": sinceFirst["made.md"], "out/deep/report.md": { state: "new", staged: false, added: 1, removed: 0 },
  })
  ok("those count for their folders", folders(session, log), { ".": 4, out: 1, "out/deep": 1 })
  aged("out/stale.md", old); await sleep(20); const mark = Date.now(); await sleep(20); put(logAt("out/stale.md"), "s\nt\n")
  ok("an ignored file that was there and is written to: modified, without counts", (names(await since(log, "session", { after: mark }), log) as Record<string, unknown>)["out/stale.md"], { state: "modified", staged: false })
  ok("without that time it is absent", Object.keys(names(await since(log, "session"), log)).sort(), ["c.md", "loose.md"])

  // ── a file's diff ──
  const edited = await fileDiff(at("src/edited.ts"))
  ok("an edit in the middle of a file: one hunk, three lines around it, both numbers", [hunks(edited).map((h) => [h.oldStart, h.newStart]), lines(edited).map((l) => line(l).replace("src/edited.ts", "f"))], [[[2, 2]], [
    "2 2  f 2", "3 3  f 3", "4 4  f 4", "5 . -f 5", ". 5 +f five", ". 6 +and more", "6 7  f 6", "7 8  f 7", "8 9  f 8",
  ]])
  ok("with context 1", lines(await fileDiff(at("src/edited.ts"), { context: 1 })).length, 5)
  put(at("kept.txt"), rows(10, "kept.txt").replace("txt 1\n", "txt one\n").replace("txt 10\n", "txt ten"))
  ok("two edits far apart are two hunks, and a last line without its newline is one line", hunks(await fileDiff(at("kept.txt"))).map((h) => [h.oldStart, h.newStart, h.lines.length]), [[1, 1, 5], [7, 7, 5]])
  ok("an untracked file is all additions", await fileDiff(at("notes/ideas/a b.md")), { hunks: [{ oldStart: 0, newStart: 1, lines: [{ kind: "add", text: "one", newLine: 1 }, { kind: "add", text: "two", newLine: 2 }] }], added: 2, removed: 0 })
  ok("so is an ignored one", lines(await fileDiff(at("out/report.md"))).map(line), [". 1 +ignored"])
  ok("a binary file, changed or untracked", [await fileDiff(at("pic.bin")), await fileDiff(at("notes/data.bin"))], [{ binary: true }, { binary: true }])
  ok("a deleted file, whose folder is gone too, is all removals", lines(await fileDiff(at("src/deep/gone.ts"))).map((l) => l.kind + l.oldLine), Array.from({ length: 10 }, (_, i) => `remove${i + 1}`))
  put(at("src/deep"), "now a file\n")
  ok("also when a file is now where that folder was", lines(await fileDiff(at("src/deep/gone.ts"))).length, 10)
  const moved = await fileDiff(at("new name.md"))
  ok("a renamed file is compared with what it was", ["from" in moved && moved.from, lines(moved).filter((l) => l.kind !== "context").map(line)], [at("old name.md"), [". 11 +one more"]])
  ok("a conflicted file shows the marks in it", lines(await fileDiff(at("clash.txt"))).map(line), [". 1 +<<<<<<< HEAD", "1 2  ours", ". 3 +=======", ". 4 +theirs", ". 5 +>>>>>>> other"])
  ok("against a ref", lines(await fileDiff(logAt("a.md"), { ref: "before", context: 0 })).map(line), [". 6 +line 6"])
  put(at("same.txt"), "--- a/x\n+++ b/x\n@@ -1 +1 @@\nBinary files a and b differ\n")
  ok("lines that look like a diff's own are text", lines(await fileDiff(at("same.txt"))).filter((l) => l.kind === "add").map((l) => l.text), ["--- a/x", "+++ b/x", "@@ -1 +1 @@", "Binary files a and b differ"])

  // ── words ──
  const words = project("words"), page = join(words, "page.md")
  /** Each changed line with its spans in [ ]. */
  const marked = async (before: string, after: string) => {
    put(page, before); commit(words); put(page, after)
    return lines(await fileDiff(page)).filter((l) => l.kind !== "context").map((l) => (l.kind === "add" ? "+" : "-") + [...(l.spans ?? [])].reverse().reduce((t, s) => `${t.slice(0, s.start)}[${t.slice(s.start, s.end)}]${t.slice(s.end)}`, l.text))
  }
  ok("one word changed: it is marked in both lines", await marked("the quick brown fox\n", "the slow brown fox\n"), ["-the [quick] brown fox", "+the [slow] brown fox"])
  ok("a word added: only the new line has a mark", await marked("const a = 1\n", "const a = 1 + b\n"), ["-const a = 1", "+const a = 1[ + b]"])
  ok("offsets are right after é and an emoji", await marked("café 👩‍💻 is open now\n", "café 👩‍💻 is shut now\n"), ["-café 👩‍💻 is [open] now", "+café 👩‍💻 is [shut] now"])
  ok("two lines with nothing in common have no marks", await marked("alpha beta\n", "return x;\n"), ["-alpha beta", "+return x;"])
  ok("a line that was split off: the one like it is marked", await marked("let total = price * count\n", "// the sum\nlet total = price * amount\n"), ["-let total = price * [count]", "+// the sum", "+let total = price * [amount]"])
  const long = "word ".repeat(100)
  ok("a line of 500 characters or more has none", (await marked(`${long}a\n`, `${long}b\n`)).join().includes("["), false)
  ok("a line's end isn't in its text", await marked("one two\r\n", "one three\r\n"), ["-one [two]", "+one [three]"])

  // ── when to look again ──
  let calls = 0
  const until = async (n: number, ms: number) => { const t = Date.now(); while (calls < n && Date.now() - t < ms) await sleep(20); return Date.now() - t }
  const watched = watchChanges(log, () => { calls++; void changedFiles(log) }) // looking is what a view does then
  await sleep(1500)
  ok("a watcher says nothing while nothing happens", calls, 0)
  git(log, "add", "loose.md")
  const took = await until(1, 2000)
  ok("it calls back within 2 seconds of a git add", calls === 1 && took < 2000, true)
  await sleep(1500)
  ok("once, though the callback looks at git itself", calls, 1)
  git(log, "commit", "-q", "-m", "x"); await until(2, 4000)
  ok("and after a commit", calls >= 2, true)
  await sleep(1200); calls = 0
  for (let i = 0; i < 30; i++) { watched.changed(); await sleep(50) }
  ok("a caller's own word counts, and 30 in 1.5 seconds are 2 calls at most", calls === 1 || calls === 2, true)
  watched.changed(); watched(); await sleep(200); calls = 0
  put(logAt("late.md"), "late\n"); git(log, "add", "late.md"); watched.changed(); await sleep(3500)
  ok("after it is stopped it says nothing more", calls, 0)
  const side = watchChanges(tree, () => { calls++ })
  await sleep(300); calls = 0; git(tree, "add", "a.txt"); await until(1, 2000); side()
  ok("in a linked worktree too, where the index is elsewhere", calls, 1)
} finally { rmSync(temp, { recursive: true, force: true }) }
process.exit(bad ? 1 : 0)
