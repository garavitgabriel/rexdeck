// The editor on copies of small files, driven by keys and the mouse with no terminal. Keys are the bytes a terminal
// sends, read by tui's own reader; what is on the screen comes from tui's test app.
import { chmodSync, copyFileSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { createKeyReader, createTestApp, type Mouse } from "tui"
import { EditorRefused, createEditor, type Editor } from "../src/editor.ts"

let bad = 0
const ok = (name: string, pass: boolean, got: unknown = "") => {
  if (!pass) bad++
  console.log(pass ? `ok    ${name}` : `FAIL  ${name}\n      got ${JSON.stringify(got)}`)
}

const top = mkdtempSync(join(tmpdir(), "rexdeck-editor-"))
const disk = (path: string) => readFileSync(path, "utf8")
const open = (path: string) => createEditor({ path, text: disk(path), mtimeMs: statSync(path).mtimeMs })
let made = 0
/** A new file with this text, and an editor on it. */
function make(text: string, name = "a.txt") {
  const path = join(top, `${++made}-${name}`)
  writeFileSync(path, text)
  return { path, ed: open(path) }
}
function fixture(name: string) {
  const path = join(top, `${++made}-${name}`)
  copyFileSync(new URL(`fixtures/edit/${name}`, import.meta.url), path)
  return { path, ed: open(path) }
}

const [ESC, ENTER, BACK, DEL, UP, DOWN, RIGHT, LEFT, HOME, END] = ["\x1b", "\r", "\x7f", "\x1b[3~", "\x1b[A", "\x1b[B", "\x1b[C", "\x1b[D", "\x1b[H", "\x1b[F"]
const [SAVE, SAVE2, UNDO, REDO, CTRL_C, CTRL_X] = ["\x13", "\x0f", "\x1a", "\x19", "\x03", "\x18"]
const paste = (t: string) => `\x1b[200~${t}\x1b[201~`
/** Sends keys, each its own read as when a person types. Gives what the editor said to the last one. */
function send(ed: Editor, ...all: string[]) {
  let said = ""
  for (const bytes of all) {
    const reader = createKeyReader()
    for (const k of [...reader.read(bytes), ...reader.flush()]) said = ed.key(k, k.name === "char" && !k.ctrl && !k.alt ? k.text : "")
  }
  return said
}
const type = (ed: Editor, text: string) => send(ed, ...text)
const AREA = { x: 5, y: 2, columns: 40, rows: 10 }
const at = (action: Mouse["action"], x: number, y: number): Mouse => ({ action, button: "left", x, y })
const click = (ed: Editor, x: number, y: number) => { ed.mouse(at("press", x, y), AREA); ed.mouse(at("release", x, y), AREA) }
const screen = (ed: Editor, area = AREA) => createTestApp({ view: (frame) => ed.draw(frame, area), columns: 60, rows: 16 })
/** What the screen says, however it wrapped. */
const words = (ed: Editor) => screen(ed).screen().join(" ").replace(/\s+/g, " ")

// ── typing and saving ──
{
  const { path, ed } = make("one\ntwo\n"), clean = ed.dirty
  type(ed, "Hi é😀 "); send(ed, END, ENTER, "x")
  const dirty = ed.dirty, status = ed.status(), said = send(ed, SAVE)
  ok("type and save round trip", !clean && dirty && status === "line 2, column 2 · modified" && said === "saved" && !ed.dirty && disk(path) === "Hi é😀 one\nx\ntwo\n" && ed.text() === disk(path), [said, status, disk(path)])
  ok("a second save, with the other key", type(ed, "y") === "handled" && send(ed, SAVE2) === "saved" && disk(path) === "Hi é😀 one\nxy\ntwo\n", disk(path))
  ok("no temp file is left", !readdirSync(top).some((n) => n.startsWith(".rexdeck")), readdirSync(top))
}
{
  const { path, ed } = make("run\n", "a.sh")
  chmodSync(path, 0o775)
  type(ed, "x"); send(ed, SAVE)
  ok("save keeps the mode", (statSync(path).mode & 0o7777) === 0o775 && disk(path) === "xrun\n", (statSync(path).mode & 0o7777).toString(8))
}
for (const [name, text, want] of [
  ["a final newline", "a\nb\n", "a\nbx\n"], ["no final newline", "a\nb", "a\nbx"],
  ["CRLF, also on new lines", "a\r\nb\r\n", "a\r\nbx\r\ny\r\n"], ["a byte order mark", "\ufeffa\nb\n", "\ufeffa\nbx\n"], ["mixed line ends", "a\r\nb\nc\n", "a\r\nbx\nc\n"],
] as const) {
  const { path, ed } = make(text), same = ed.text() === text
  send(ed, DOWN, END, "x")
  if (text === "a\r\nb\r\n") send(ed, ENTER, "y")
  send(ed, SAVE)
  ok(`save keeps ${name}`, same && disk(path) === want, disk(path))
}
{
  const { path, ed } = make("real\n"), link = join(top, "link.txt")
  symlinkSync(path, link)
  const through = open(link)
  type(through, "x")
  ok("save through a link writes its target and keeps the link", through.save().ok && lstatSync(link).isSymbolicLink() && disk(path) === "xreal\n" && !ed.dirty, disk(path))
  chmodSync(path, 0o444)
  const locked = open(path)
  type(locked, "y")
  const said = locked.save()
  ok("a read-only file is not replaced", !said.ok && said.why === "no permission to write there" && locked.dirty && disk(path) === "xreal\n", said)
  ok("why a save failed is on the screen", words(locked).includes("not saved: no permission to write there"), words(locked))
}

// ── undo ──
{
  const { ed } = make("start\n")
  send(ed, END); type(ed, " one two"); send(ed, BACK, BACK); send(ed, paste("P1\rP2\r\nP3"))
  const seen = [ed.text()]
  for (let i = 0; i < 4; i++) { send(ed, UNDO); seen.push(ed.text()) }
  const clean = !ed.dirty
  for (let i = 0; i < 4; i++) { send(ed, REDO); seen.push(ed.text()) }
  const steps = ["start one tP1\nP2\nP3\n", "start one t\n", "start one two\n", "start one \n", "start\n"]
  ok("undo and redo across typing, deletion and a paste", clean && JSON.stringify(seen) === JSON.stringify([...steps, ...steps.slice(0, 4).reverse()]), seen)
  send(ed, UNDO); type(ed, "Z"); const text = ed.text(); send(ed, REDO)
  ok("typing after an undo ends the redo", ed.text() === text, ed.text())
}
{
  const { ed } = make("")
  for (let i = 0; i < 250; i++) send(ed, "a", ENTER)
  for (let i = 0; i < 400; i++) send(ed, UNDO)
  ok("400 steps back", ed.text() === "a\n".repeat(50), ed.text().length)
}

// ── moving and selecting ──
{
  const { ed } = make("one two\nthree\n")
  send(ed, "\x1b[1;2C", "\x1b[1;2C", "\x1b[1;2C"); type(ed, "ONE")
  const first = ed.text()
  send(ed, HOME, "\x1b[1;2B", BACK)
  ok("a selection replaced by typing, and deleted", first === "ONE two\nthree\n" && ed.text() === "three\n", [first, ed.text()])
  send(ed, UNDO); ok("that is one step back", ed.text() === first, ed.text())
}
{
  const { ed } = make("one two\nthree\n") // text starts at column 5 + 3
  ed.mouse(at("press", 8 + 4, 2), AREA); ed.mouse(at("drag", 8 + 1, 3), AREA); ed.mouse(at("release", 8 + 2, 3), AREA)
  type(ed, "X")
  const dragged = ed.text()
  send(ed, UNDO)
  ed.mouse(at("press", 8, 3), AREA); ed.mouse(at("release", 8 + 3, 2), AREA)
  type(ed, "Y")
  ok("a drag selects, also when only the press and the release arrive", dragged === "one Xree\n" && ed.text() === "oneYthree\n", [dragged, ed.text()])
}
{
  const { ed } = make("alpha beta\ngamma\n")
  send(ed, "\x1b[1;5C", "|", "\x1b[1;3C", "|", "\x1b[1;5D", "\x1b[1;5D", "|") // ctrl and alt
  const moved = ed.text()
  send(ed, END, DEL, HOME, LEFT, RIGHT, DOWN, DOWN, "!")
  ok("word moves; arrows and Delete across lines; down at the end", moved === "|alpha| beta|\ngamma\n" && ed.text() === "|alpha| beta|gamma!\n", [moved, ed.text()])
}
{
  // 40 columns: 3 of line number, 1 kept for the cursor, 36 of text. Three words and their spaces are 33; the fourth
  // would end at 43, so the second row starts at character 33, "abcdefghij xyz".
  const { path, ed } = fixture("long.md")
  const rows = screen(ed).screen().slice(2, 6).map((l) => l.slice(5))
  ok("a long line wraps under its number", JSON.stringify(rows) === JSON.stringify(["1  short", "2  abcdefghij abcdefghij abcdefghij", "   abcdefghij xyz", "3  end"]), rows)
  click(ed, 5 + 3 + 4, 2 + 2)
  const status = ed.status(), cursor = screen(ed).frame.cursor
  type(ed, "X"); send(ed, SAVE)
  ok("a click on the second row of a wrapped line", status === "line 2, column 38" && cursor?.x === 12 && cursor.y === 4 && disk(path) === "short\nabcdefghij abcdefghij abcdefghij abcdXefghij xyz\nend\n", [status, cursor, disk(path)])
  send(ed, UP); const up = ed.status(); send(ed, DOWN, DOWN); const down = ed.status()
  ok("up and down go by the rows on the screen", up === "line 2, column 6" && down === "line 3, column 4", [up, down])
}
{
  const { ed } = make(Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join("\n") + "\n") // text starts at 5 + 5
  const app = screen(ed)
  const draw = () => { app.resize(60, 16); return app.screen()[2]!.trim() }
  for (let i = 0; i < 2; i++) ed.mouse(at("scroll-down", 20, 5), AREA)
  const wheel = draw(), still = ed.status()
  click(ed, 5 + 5 + 4, 2 + 1); const clicked = ed.status()
  send(ed, "\x1b[6~"); const down = ed.status(); send(ed, "\x1b[5~")
  ok("the wheel scrolls and leaves the cursor; page up and down", wheel === "7  line 7" && still === "line 1, column 1" && clicked === "line 8, column 5" && down === "line 17, column 5" && ed.status() === clicked, [wheel, still, clicked, down, ed.status()])
}
{
  const go = fixture("tabs.go"), py = fixture("spaces.py")
  for (const { ed } of [go, py]) { send(ed, "\t"); type(ed, "x") }
  ok("tab width follows the file", go.ed.text().startsWith("\txpackage") && py.ed.text().startsWith("  xdef"), [go.ed.text(), py.ed.text()])
  send(go.ed, UNDO, UNDO)
  click(go.ed, 5 + 3 + 2, 2 + 3); type(go.ed, "|") // a tab is drawn two columns wide
  ok("a click after a tab", go.ed.text().includes('\n\t|println'), go.ed.text())
}
{
  const { ed } = fixture("tabs.go"), app = createTestApp({ view: (frame) => ed.draw(frame, AREA), columns: 60, rows: 16 })
  const look = (t: string) => { const p = app.find(t)!; return app.cell(p.x, p.y).fg }
  ok("code is in colours", new Set([look("package"), look("main"), look('"tabs"')]).size === 3, [look("package"), look("main"), look('"tabs"')])
}

// ── copy, cut, indent, the starting line ──
{
  const { path } = make("one two\nthree\n"), copies: string[] = []
  const ed = createEditor({ path, text: disk(path), mtimeMs: statSync(path).mtimeMs, copy: (t) => copies.push(t) })
  const none = [send(ed, CTRL_C), send(ed, CTRL_X)]
  send(ed, END, "\x1b[1;2D", "\x1b[1;2D", "\x1b[1;2D")
  const said = send(ed, CTRL_C)
  ok("copy: ctrl+c gives the selection away and leaves the text", said === "handled" && JSON.stringify(copies) === '["two"]' && !ed.dirty && !ed.asking, [said, copies, ed.text()])
  ok("copy: without a selection ctrl+c and ctrl+x copy nothing", none.join() === "ignored,ignored" && copies.length === 1, [none, copies])
  send(ed, "\x1b[1;2B")
  const cut = send(ed, CTRL_X), after = ed.text()
  ok("cut: ctrl+x takes the selection out, over two lines", cut === "handled" && copies.length === 2 && copies[1] === "\nthre" && after === "one twoe\n", [cut, copies, after])
  send(ed, UNDO)
  ok("cut: that is one step back", ed.text() === "one two\nthree\n" && !ed.dirty, ed.text())
}
{
  const { ed } = make("one\n")
  send(ed, "\x1b[1;2F")
  ok("cut: with nowhere to copy to, nothing is deleted", send(ed, CTRL_X) === "ignored" && ed.text() === "one\n", ed.text())
}
{
  const { ed } = make("def f():\n    a = 1\n\tb\n")
  send(ed, DOWN, END, ENTER); type(ed, "c")
  const spaces = ed.text()
  send(ed, UNDO, UNDO)
  const undone = ed.text()
  send(ed, DOWN, END, ENTER); type(ed, "d")
  ok("Enter keeps the indent of the line it leaves", spaces === "def f():\n    a = 1\n    c\n\tb\n" && ed.text() === "def f():\n    a = 1\n\tb\n\td\n", [spaces, ed.text()])
  ok("and that is one step back", undone === "def f():\n    a = 1\n\tb\n", undone)
}
{
  const { ed } = make("    a = 1\n")
  send(ed, ENTER); const start = ed.text(); send(ed, UNDO)
  send(ed, HOME, RIGHT, RIGHT, ENTER); const inside = ed.text(); send(ed, UNDO)
  send(ed, END, paste("\nx\ny"))
  ok("Enter inside the indent adds none; a paste gets none", start === "\n    a = 1\n" && inside === "  \n    a = 1\n" && ed.text() === "    a = 1\nx\ny\n", [start, inside, ed.text()])
}
{
  const text = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join("\n") + "\n", { path } = make(text)
  const at = (line: number) => createEditor({ path, text, mtimeMs: statSync(path).mtimeMs, line })
  const rows = (ed: Editor) => screen(ed).screen().slice(2, 12).map((l) => l.trim().split(/\s+/)[0])
  const mid = at(40), end = at(98), past = at(500)
  ok("opening at a line: it is on top, with the cursor", rows(mid)[0] === "40" && mid.status() === "line 40, column 1" && mid.line === 40 && screen(mid).frame.cursor?.y === 2, [rows(mid), mid.status()])
  ok("opening at a line near the end, and past it", rows(end).join() === "91,92,93,94,95,96,97,98,99,100" && end.line === 98 && past.line === 100, [rows(end), end.status(), past.status()])
}

// ── changed on disk ──
/** Someone else writes the file. The time is set, because two writes can fall in the same tick. */
const other = (path: string, text: string) => { writeFileSync(path, text); utimesSync(path, new Date(), new Date(Date.now() + 5000)) }
{
  const { path, ed } = make("mine\n")
  type(ed, "x"); other(path, "theirs\n")
  const said = ed.save()
  ok("changed on disk: save refuses and says why", !said.ok && said.why === "the file changed on disk" && disk(path) === "theirs\n" && ed.dirty, said)
  ok("and asks", ["the file changed on disk: o overwrite", "r reload", "esc keep"].every((t) => words(ed).includes(t)), words(ed))
  const kept = send(ed, ESC), again = send(ed, "y", SAVE)
  ok("esc keeps editing, and the next save refuses again", kept === "handled" && again === "handled" && disk(path) === "theirs\n" && ed.text() === "xymine\n", [kept, again, ed.text()])
  ok("o overwrites", send(ed, "o") === "saved" && disk(path) === "xymine\n" && !ed.dirty && send(ed, "z", SAVE) === "saved" && disk(path) === "xyzmine\n", disk(path))
}
{
  const { path, ed } = make("mine\n")
  type(ed, "x"); other(path, "theirs\r\n")
  const refused = send(ed, SAVE), said = send(ed, "r")
  ok("r reloads and drops the edits", refused === "handled" && said === "handled" && ed.text() === "theirs\r\n" && !ed.dirty && disk(path) === "theirs\r\n", ed.text())
  ok("and saves again after it", send(ed, "x", SAVE) === "saved" && /^.*x.*\r\n$/.test(disk(path)), disk(path))
  type(ed, "y"); rmSync(path)
  const gone = ed.save()
  ok("a file that is gone: refused, then o writes it", !gone.ok && gone.why === "the file is gone from disk" && send(ed, "o") === "saved" && disk(path) === ed.text(), gone)
}

// ── leaving ──
{
  const { path, ed } = make("text\n")
  ok("esc with nothing to save closes", send(ed, ESC) === "close")
  type(ed, "x")
  const asked = send(ed, ESC), shown = !!screen(ed).find("s save · d discard"), other = send(ed, "q"), kept = send(ed, ESC)
  type(ed, "y")
  ok("dirty: esc asks, and esc again keeps editing", asked === "handled" && shown && other === "handled" && kept === "handled" && ed.text() === "xytext\n", [asked, shown, other, kept, ed.text()])
  ok("dirty: d closes without writing", send(ed, ESC, "d") === "close" && disk(path) === "text\n", disk(path))
  ok("dirty: ctrl+c asks too", send(ed, CTRL_C) === "handled" && send(ed, "s") === "close" && disk(path) === "xytext\n" && send(ed, CTRL_C) === "ignored", disk(path))
}
{
  const { path, ed } = make("mine\n")
  type(ed, "x"); other(path, "theirs\n")
  ok("s on a file that changed asks once more, then closes", send(ed, ESC, "s") === "handled" && disk(path) === "theirs\n" && send(ed, "o") === "close" && disk(path) === "xmine\n", disk(path))
}
{
  const { path, ed } = make("mine\n"), clean = ed.leave() && !ed.asking
  type(ed, "x")
  const left = ed.leave(), asked = ed.asking && !!screen(ed).find("s save · d discard"), kept = send(ed, ESC)
  const over = !ed.asking && ed.text() === "xmine\n"
  ok("leave: true with nothing to save, else it asks; esc stays", clean && !left && asked && kept === "handled" && over, [clean, left, asked, kept])
  ed.leave()
  ok("leave: d closes, and the file is as it was", send(ed, "d") === "close" && disk(path) === "mine\n", disk(path))
}

// ── large ones ──
{
  // How many colours a line of code has, in a file just under 2 MB and in one over it.
  const [under, over] = [170_000, 180_000].map((n) => {
    const { path, ed } = make("const a = 1\n".repeat(n), "a.ts"), app = createTestApp({ view: (frame) => ed.draw(frame, AREA), columns: 60, rows: 16 })
    const look = (t: string) => { const p = app.find(t)!; return app.cell(p.x, p.y).fg }, looks = new Set([look("const"), look("a = "), look("= 1")]).size
    type(ed, "// "); send(ed, SAVE)
    return { looks, saved: disk(path) === "// " + "const a = 1\n".repeat(n) }
  })
  ok("over 2 MB there are no colours, and it saves as any other", under!.looks > 1 && over!.looks === 1 && under!.saved && over!.saved, [under, over])
}

// ── refused ──
const refused = (text: string | Buffer, name = "big.txt") => {
  const path = join(top, name)
  writeFileSync(path, text)
  try { open(path); return "opened" } catch (e) { return e instanceof EditorRefused ? `${e.reason}: ${e.message}` : String(e) }
}
{
  const MB = 1024 * 1024, big = refused("a".repeat(11 * MB)), limit = refused("a".repeat(10 * MB)), three = refused("a line of text\n".repeat(3 * MB / 15)), nul = refused("a\0b\n"), latin = refused(Buffer.from("caf\xe9\n", "latin1"))
  ok("an 11 MB file is refused, 10 MB is not", big === "size: This file is 11.0 MB. Files over 10 MB can't be edited here." && limit === "opened", [big, limit])
  ok("a 3 MB file opens", three === "opened", three)
  ok("a file with a NUL byte is refused", nul.startsWith("binary: "), nul)
  ok("a file that isn't UTF-8 is refused; a real U+FFFD is not", latin.startsWith("encoding: ") && refused("a \ufffd b\n") === "opened", latin)
}

rmSync(top, { recursive: true, force: true })
console.log(bad ? `${bad} failed (${basename(import.meta.url)})` : "all passed")
process.exit(bad ? 1 : 0)
