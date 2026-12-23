// A small text editor for one file: type, click, save. The view that holds it hands over keys and the mouse, and gives
// it a place to draw; it knows nothing of the rest of the screen and never ends the process.
//
// It isn't built on tui's Textarea, which has no selection, no undo, no line numbers and no colours, and draws a tab
// as one cell. What is in a line is edited with the same functions Textarea uses (words, clusters, widths).
//
// The text is one string and the cursor an index into it. A long line takes several rows on the screen; a place there
// is a line and a row in it, so only the lines on the screen are ever laid out.
import { isUtf8 } from "node:buffer"
import { randomBytes } from "node:crypto"
import { accessSync, chmodSync, constants, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { clusterAt, clusterEnd, clusterWidth, createTextEditing, matchesShortcut, paint, text as put, wrap, type Frame, type Key, type Mouse, type Rect, type StyleInput } from "tui"
import { highlight, langOf, type Kind, type Token } from "./highlight.ts"

const MAX = 10 // MB
const PLAIN = 2 * 1024 * 1024 // longer text has no colours, as in the files view
const STEPS = 1000 // undo
const TAB = 2 // columns a tab takes, as in the files view
const WHEEL = 3 // rows
/** How much source is coloured for one screen. Past it the colours start a little above the screen, not at the top. */
const COLOURED = 128 * 1024

// The files view's colours, with a stronger one for the selection. The view can't be imported: it starts when it is.
const hex = (n: number) => `#${n.toString(16).padStart(6, "0")}` as `#${string}`
const C = { bg: 0x0b0d10, sel: 0x2b4058, text: 0xeceff4, sub: 0x9aa3ae, faint: 0x5b6470, accent: 0x7cc4ff, badge: 0xb18cff, code: 0xffcf70 }
const SYNTAX: Record<Kind, number> = { plain: C.text, keyword: C.badge, string: 0x8fd6a0, comment: 0x7a8594, number: C.code, key: C.accent, punct: C.sub }

/** Why a file can't be edited here; `message` is for the person. */
export class EditorRefused extends Error {
  readonly reason: "size" | "binary" | "encoding"
  constructor(reason: EditorRefused["reason"], message: string) {
    super(message)
    this.name = "EditorRefused"
    this.reason = reason
  }
}

export type Saved = { ok: true } | { ok: false; why: string }
export type Editor = {
  /** `ch` is the character typed, "" for every other key. "saved": the file was written. "close": the editor is done,
   *  and whatever wasn't saved is meant to go. "ignored": not a key of the editor's. */
  key(key: Key, ch: string): "handled" | "saved" | "close" | "ignored"
  /** True when it did something. A drag selects also in an app that only hears of clicks: up to where the button is let go. */
  mouse(m: Mouse, area: Rect): boolean
  /** Draws the text, and a question or a problem over its last rows. */
  draw(frame: Frame, area: Rect): void
  readonly dirty: boolean
  /** The place of the cursor, and whether there is something to save. */
  status(): string
  /** The line the cursor is on, from 1. */
  readonly line: number
  /** Selects a part of a line, counted from 0, and shows it a third from the top: a match of the view's search. */
  select(line: number, start: number, end: number): void
  /** Refuses when the file isn't the one that was opened, and then asks what to do. */
  save(): Saved
  /** For a view that wants to go on without the editor: true when nothing would be lost. Else it asks, as esc does, and
   *  `key` says "close" if the answer lets it go. */
  leave(): boolean
  /** A question is on the screen, and the next keys are its answer. */
  readonly asking: boolean
  /** The whole file as `save` writes it, with its own line ends. */
  text(): string
}

/** One change: at `at`, `removed` gave way to `inserted`; the cursor was at `cursor` before it. */
type Step = { at: number; removed: string; inserted: string; cursor: number }
/** A row of the screen: a line, and which of its rows. */
type Row = { line: number; row: number }
const before = (a: Row, b: Row) => a.line < b.line || (a.line === b.line && a.row < b.row)

/** A file's text without what the editor keeps for it: a byte order mark, CRLF line ends, the newline at its end. */
function read(source: string) {
  const size = Buffer.byteLength(source)
  if (size > MAX * 1024 * 1024) throw new EditorRefused("size", `This file is ${(size / 1024 / 1024).toFixed(1)} MB. Files over ${MAX} MB can't be edited here.`)
  if (source.includes("\0")) throw new EditorRefused("binary", "This file isn't text, so it can't be edited here.")
  const mark = source.startsWith("\ufeff") ? "\ufeff" : ""
  let value = source.slice(mark.length)
  // Only when every line ends that way. In a file with both, the \r are left in the text, and shown.
  const crlf = value.includes("\r\n") && !/(?<!\r)\n/.test(value)
  if (crlf) value = value.replace(/\r\n/g, "\n")
  const last = value.endsWith("\n")
  if (last) value = value.slice(0, -1)
  const count = (re: RegExp) => value.match(re)?.length ?? 0
  return { value, mark, end: crlf ? "\r\n" : "\n", last, indent: count(/^\t/gm) > count(/^ {2}/gm) ? "\t" : "  " }
}
const notUtf8 = () => new EditorRefused("encoding", "This file isn't UTF-8, so saving it here would damage it.")

/** What went wrong with a file, in a few words. */
function problem(e: unknown): string {
  const code = (e as NodeJS.ErrnoException).code ?? ""
  if (["EACCES", "EPERM", "EROFS"].includes(code)) return "no permission to write there"
  return code === "ENOENT" ? "it isn't there any more" : code === "ENOSPC" ? "the disk is full" : e instanceof Error ? e.message : String(e)
}

/** Columns the character at `i` takes. */
const cell = (s: string, i: number, c: number) => (s[i] === "\t" ? TAB : clusterWidth(c))
function columns(s: string, from: number, to: number): number {
  let used = 0
  for (let i = from; i < to;) { const c = clusterAt(s, i); used += cell(s, i, c); i = clusterEnd(c) }
  return used
}

/** Where each row of a line starts. It breaks after a space, or anywhere in a word longer than a row; spaces that don't
 *  fit stay at the end of their row, past the edge. */
function breaks(s: string, room: number): number[] {
  const rows = [0]
  let start = 0, used = 0, space = -1, upToSpace = 0
  for (let i = 0; i < s.length;) {
    const c = clusterAt(s, i), w = cell(s, i, c), blank = s[i] === " " || s[i] === "\t"
    while (used + w > room && !blank && i > start) {
      if (space > start) { start = space; used -= upToSpace } else { start = i; used = 0 }
      rows.push(start)
      space = -1
    }
    used += w
    i = clusterEnd(c)
    if (blank) { space = i; upToSpace = used }
  }
  return rows
}

/** `line`, from 1, is where the cursor starts, at the top of the screen. `copy` puts a text on the clipboard; without it
 *  there is no copy and no cut. */
export function createEditor(opts: { path: string; text: string; mtimeMs: number; line?: number; copy?: (text: string) => void }): Editor {
  const { path } = opts, lang = langOf(path), editing = createTextEditing()
  let mtimeMs = opts.mtimeMs
  let file = read(opts.text)
  // The view decoded it. U+FFFD may be what is left of bytes that aren't UTF-8: only the file itself can tell.
  if (opts.text.includes("\ufffd")) {
    let bytes: Buffer | undefined
    try { bytes = readFileSync(path) } catch { /* saving will say what is wrong with it */ }
    if (bytes && !isUtf8(bytes)) throw notUtf8()
  }

  // ── the text ──
  let value = "", saved = file.value
  let lines: string[] = [], starts: number[] = [], wrapped = new Map<number, number[]>()
  let cursor = 0
  let anchor = -1 // the other end of the selection
  let goal = -1 // the column up and down keep to
  let done: Step[] = [], undone: Step[] = []
  let run: "" | "type" | "delete" = "" // what the next change may join, so that undo takes back a word and not a letter

  function setValue(v: string) {
    value = v
    lines = v.split("\n")
    starts = []
    let at = 0
    for (const l of lines) { starts.push(at); at += l.length + 1 }
    wrapped.clear()
  }
  setValue(file.value)

  const whole = () => file.mark + (file.end === "\n" ? value : value.replace(/\n/g, file.end)) + (file.last ? file.end : "")
  const dirty = () => value !== saved
  const selection = () => (anchor < 0 || anchor === cursor ? undefined : { from: Math.min(anchor, cursor), to: Math.max(anchor, cursor) })
  const splice = (at: number, length: number, inserted: string) => setValue(value.slice(0, at) + inserted + value.slice(at + length))

  function change(at: number, length: number, inserted: string, kind: typeof run = "") {
    const removed = value.slice(at, at + length), last = done.at(-1)
    if (!removed && !inserted) return
    if (kind === "type" && run === "type" && last && !removed && at === last.at + last.inserted.length && !(/\S\s+$/.test(last.inserted) && /^\S/.test(inserted))) last.inserted += inserted
    else if (kind === "delete" && run === "delete" && last && at + length === last.at) { last.removed = removed + last.removed; last.at = at }
    else if (kind === "delete" && run === "delete" && last && at === last.at) last.removed += removed
    else {
      done.push({ at, removed, inserted, cursor })
      if (done.length > STEPS) done.shift()
    }
    undone = []
    splice(at, length, inserted)
    moveTo(at + inserted.length)
    run = kind
  }
  /** Puts `inserted` at the cursor, or in place of what is selected. */
  function insert(inserted: string, kind: typeof run = "") {
    const s = selection()
    change(s?.from ?? cursor, s ? s.to - s.from : 0, inserted, kind)
  }
  function undo() {
    const s = done.pop()
    if (!s) return
    undone.push(s)
    splice(s.at, s.inserted.length, s.removed)
    moveTo(s.cursor)
  }
  function redo() {
    const s = undone.pop()
    if (!s) return
    done.push(s)
    splice(s.at, s.removed.length, s.inserted)
    moveTo(s.at + s.inserted.length)
  }
  function moveTo(to: number, select = false) {
    anchor = !select ? -1 : anchor < 0 ? cursor : anchor
    cursor = to
    goal = -1; run = ""; follow = true
  }

  // ── rows ──
  let size = { columns: 80, rows: 24 } // of the place it was last drawn in
  let top: Row = { line: 0, row: 0 } // the first row on the screen
  let follow = true // the cursor moved: the next frame shows it
  if (opts.line) {
    top.line = Math.max(0, Math.min(lines.length, Math.floor(opts.line)) - 1)
    cursor = starts[top.line]!
  }

  /** Line numbers and two spaces, as the files view draws code; none where they would take half of a narrow pane. */
  const gutter = () => { const w = String(lines.length).length + 2; return size.columns >= w + 12 ? w : 0 }
  function rowsOf(line: number): number[] {
    let r = wrapped.get(line)
    // One column stays free, for the cursor after the last character of a full row.
    if (!r) wrapped.set(line, r = breaks(lines[line]!, Math.max(1, size.columns - gutter() - 1)))
    return r
  }
  function lineOf(index: number): number {
    let lo = 0, hi = lines.length - 1
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid]! <= index) lo = mid; else hi = mid - 1 }
    return lo
  }
  /** Where an index is on the screen. At a break, that is the start of the next row. */
  function placeOf(index: number): Row & { column: number } {
    const line = lineOf(index), at = index - starts[line]!, rows = rowsOf(line)
    let row = rows.length - 1
    while (rows[row]! > at) row--
    return { line, row, column: columns(lines[line]!, rows[row]!, at) }
  }
  /** The index at a column of a row, or the last one that is still on that row. */
  function indexAt({ line, row }: Row, column: number): number {
    const s = lines[line]!, rows = rowsOf(line), next = rows[row + 1], end = next ?? s.length
    let i = rows[row]!, used = 0
    while (i < end) {
      const c = clusterAt(s, i)
      used += cell(s, i, c)
      if (used > column || clusterEnd(c) === next) break
      i = clusterEnd(c)
    }
    return starts[line]! + i
  }
  /** `n` rows further down, or up; stops at the first and the last row. */
  function walk({ line, row }: Row, n: number): Row {
    while (n > 0) {
      const left = rowsOf(line).length - 1 - row
      if (n <= left || line === lines.length - 1) return { line, row: row + Math.min(n, left) }
      n -= left + 1; line++; row = 0
    }
    while (n < 0) {
      if (-n <= row || !line) return { line, row: Math.max(0, row + n) }
      n += row + 1; line--; row = rowsOf(line).length - 1
    }
    return { line, row }
  }
  /** Up and down by rows as they are drawn; past the first or the last one, to the end of the text. */
  function vertical(n: number, select: boolean) {
    const from = placeOf(cursor), column = goal < 0 ? from.column : goal, to = walk(from, n)
    const same = to.line === from.line && to.row === from.row
    moveTo(same ? (n < 0 ? 0 : value.length) : indexAt(to, column), select)
    goal = column
  }
  /** Fits the scroll to a place on the screen, and to the cursor when it moved. */
  function settle(area: Rect) {
    if (area.columns !== size.columns || area.rows !== size.rows) {
      if (area.columns !== size.columns) wrapped.clear()
      size = { columns: area.columns, rows: area.rows }
      follow = true
    }
    const line = Math.min(top.line, lines.length - 1)
    top = { line, row: Math.min(top.row, rowsOf(line).length - 1) }
    if (follow) {
      const at = placeOf(cursor)
      if (before(at, top)) top = { line: at.line, row: at.row }
      else if (before(walk(top, size.rows - 1), at)) top = walk(at, 1 - size.rows)
      follow = false
    }
    const lowest = walk({ line: lines.length - 1, row: rowsOf(lines.length - 1).length - 1 }, 1 - size.rows)
    if (before(lowest, top)) top = lowest
  }

  // ── colours ──
  let coloured = { value: "", from: 0, to: -1, tokens: [] as Token[][] }
  /** The tokens of lines first…last, or none when the language isn't known, or the text or its lines are too long to colour. */
  function tokensOf(first: number, last: number): (line: number) => Token[] | undefined {
    if (!lang || value.length > PLAIN) return () => undefined
    // From the top of the file, because a string or a comment may have opened far above the screen.
    let from = 0
    const end = starts[last]! + lines[last]!.length
    while (from < first && end - starts[from]! > COLOURED) from++
    if (end - starts[from]! > COLOURED) return () => undefined
    if (coloured.value !== value || coloured.from !== from || coloured.to < last) coloured = { value, from, to: last, tokens: highlight(value.slice(starts[from], end), lang) }
    return (line) => coloured.tokens[line - from]
  }

  // ── questions and saving ──
  /** What the editor waits for an answer to. */
  let ask: "" | "close" | "conflict" = ""
  let leaving = false // a conflict that came up while closing: once it is saved, close
  let why = "" // the conflict
  let note = "" // a problem, until the next key

  /** Writes beside the file and renames, so there is never half a file. A link stays a link: its target is written. */
  function write(): Saved {
    let temp = ""
    note = ""
    try {
      const mode = statSync(path, { throwIfNoEntry: false })?.mode
      const target = mode === undefined ? path : realpathSync(path)
      if (mode !== undefined) accessSync(target, constants.W_OK) // a rename would replace a read-only file too
      temp = join(dirname(target), `.rexdeck-${randomBytes(6).toString("hex")}.tmp`)
      writeFileSync(temp, whole(), { flag: "wx", flush: true })
      if (mode !== undefined) chmodSync(temp, mode & 0o7777)
      const at = statSync(temp).mtimeMs
      renameSync(temp, target)
      mtimeMs = at; saved = value; run = ""
      return { ok: true }
    } catch (e) {
      if (temp) rmSync(temp, { force: true })
      const w = problem(e)
      note = `not saved: ${w}`
      return { ok: false, why: w }
    }
  }
  function save(): Saved {
    let now: number | undefined
    try { now = statSync(path, { throwIfNoEntry: false })?.mtimeMs } catch (e) { const w = problem(e); note = `not saved: ${w}`; return { ok: false, why: w } }
    if (now === mtimeMs) { ask = ""; return write() }
    ask = "conflict"
    why = now === undefined ? "the file is gone from disk" : "the file changed on disk"
    return { ok: false, why }
  }
  /** The file as it is now, without the edits and their undo steps; the cursor stays on its line. */
  function reload() {
    try {
      const at = statSync(path).mtimeMs, bytes = readFileSync(path)
      if (!isUtf8(bytes)) throw notUtf8()
      const next = read(bytes.toString("utf8")), { line, row } = placeOf(cursor), column = placeOf(cursor).column
      file = next; mtimeMs = at; saved = next.value; done = []; undone = []
      setValue(next.value)
      const l = Math.min(line, lines.length - 1)
      moveTo(indexAt({ line: l, row: Math.min(row, rowsOf(l).length - 1) }, column))
    } catch (e) { note = `not reloaded: ${problem(e)}` }
  }
  function answer(key: Key, ch: string): ReturnType<Editor["key"]> {
    const c = ch.toLowerCase(), was = ask
    if (matchesShortcut(key, "escape")) { ask = ""; leaving = false }
    else if (was === "close" && c === "d") { ask = ""; return "close" }
    else if (was === "close" && c === "s") {
      ask = ""
      if (save().ok) return "close"
      leaving = !!ask
    } else if (was === "conflict" && c === "o") {
      const close = leaving
      ask = ""; leaving = false
      if (write().ok) return close ? "close" : "saved"
    } else if (was === "conflict" && c === "r") { ask = ""; leaving = false; reload() }
    return "handled"
  }
  const bar = () => (ask === "close" ? "not saved: s save · d discard · esc keep editing"
    : ask === "conflict" ? `${why}: o overwrite · ${why.includes("gone") ? "" : "r reload, your edits go · "}esc keep editing` : note)

  // ── keys ──
  function key(k: Key, ch: string): ReturnType<Editor["key"]> {
    if (k.event === "release" || k.name === "mouse") return "ignored"
    if (ask) return answer(k, ch)
    const is = (shortcut: string) => matchesShortcut(k, shortcut), { name } = k
    if (name !== "reply" && name !== "focus" && name !== "blur") note = ""
    if (is("ctrl+s") || is("ctrl+o")) return save().ok ? "saved" : "handled"
    const marked = selection()
    if (marked && opts.copy && (is("ctrl+c") || is("ctrl+x"))) {
      opts.copy(value.slice(marked.from, marked.to))
      if (is("ctrl+x")) insert("")
      return "handled"
    }
    // An app ends on a ctrl+c that nobody takes, and the edits with it: with something to save, it asks as esc does.
    if (is("escape") || (is("ctrl+c") && dirty())) {
      if (!dirty()) return "close"
      ask = "close"
      return "handled"
    }
    if (is("ctrl+z")) { undo(); return "handled" }
    if (is("ctrl+y")) { redo(); return "handled" }
    if (ch) { insert(ch, "type"); return "handled" }
    if (name === "paste") { insert(k.text.replace(/\r\n?/g, "\n").replace(/\0/g, "")); return "handled" }
    if (name === "enter" || name === "newline") {
      // The indent of the line it leaves, as far as it is before the cursor: what is after it goes along anyway.
      const at = marked?.from ?? cursor
      insert("\n" + value.slice(starts[lineOf(at)]!, at).match(/^[ \t]*/)![0])
      return "handled"
    }
    if (is("tab")) { insert(file.indent); return "handled" }
    if (name === "up" || name === "down") { vertical(name === "up" ? -1 : 1, k.shift); return "handled" }
    if (name === "pageup" || name === "pagedown") { vertical((name === "pageup" ? -1 : 1) * Math.max(1, size.rows - 1), k.shift); return "handled" }
    if (name === "char" && !k.ctrl && !k.alt) return "ignored"

    const s = marked, back = name === "left" || name === "backspace", forth = name === "right" || name === "delete"
    if (s && (name === "backspace" || name === "delete")) { insert(""); return "handled" }
    if (s && (name === "left" || name === "right") && !k.shift && !k.ctrl && !k.alt) { moveTo(back ? s.from : s.to); return "handled" }
    const line = lineOf(cursor), l = lines[line]!, at = cursor - starts[line]!
    // Over the end of a line, where the editing of one line stops.
    const over = back && at === 0 && line > 0 ? cursor - 1 : forth && at === l.length && line < lines.length - 1 ? cursor : -1
    if (over >= 0) {
      if (name === "left" || name === "right") moveTo(name === "left" ? over : over + 1, k.shift)
      else change(over, 1, "", "delete")
      return "handled"
    }
    const next = editing.edit({ value: l, cursor: at }, k)
    if (!next) return back || forth ? "handled" : "ignored"
    if (next.reason === "cursor") moveTo(starts[line]! + next.cursor, k.shift)
    // All that is left for it to do is delete, and what it deleted was at the cursor it gives back.
    else change(starts[line]! + next.cursor, l.length - next.value.length, "", k.ctrl || k.alt ? "" : "delete")
    return "handled"
  }

  // ── the mouse ──
  let pressed = false
  function mouse(m: Mouse, area: Rect): boolean {
    if (area.rows < 1 || area.columns < 1) return false
    settle(area)
    const inside = m.x >= area.x && m.x < area.x + area.columns && m.y >= area.y && m.y < area.y + area.rows
    if (m.action === "scroll-up" || m.action === "scroll-down") {
      if (!inside) return false
      top = walk(top, m.action === "scroll-up" ? -WHEEL : WHEEL)
      settle(area)
      return true
    }
    if (ask) return false
    if (m.action === "move") pressed = false // no button is down: it was let go where the terminal couldn't tell
    const press = m.action === "press" && m.button === "left" && inside
    if (!press && !(pressed && (m.action === "drag" || m.action === "release"))) return false
    // Held above or below the text, it scrolls a row at a time.
    if (m.y < area.y) top = walk(top, -1)
    else if (m.y >= area.y + area.rows) { top = walk(top, 1); settle(area) }
    const y = Math.max(0, Math.min(area.rows - 1, m.y - area.y))
    moveTo(indexAt(walk(top, y), Math.max(0, m.x - area.x - gutter())), !press)
    follow = false
    pressed = m.action !== "release"
    if (press) note = ""
    return true
  }

  // ── drawing ──
  function draw(frame: Frame, area: Rect) {
    if (area.rows < 1 || area.columns < 1) return
    settle(area)
    const style = (fg: number, bg: number = C.bg, extra: StyleInput = {}) => frame.styles.style({ fg: hex(fg), bg: hex(bg), ...extra })
    paint(frame, area, style(C.text))
    const g = gutter(), right = area.x + area.columns, here = placeOf(cursor), sel = selection()
    const last = walk(top, area.rows - 1), tokens = tokensOf(top.line, last.line)
    let at: Row = top
    for (let y = area.y; y < area.y + area.rows; y++) {
      const s = lines[at.line]!, rows = rowsOf(at.line), start = starts[at.line]!, end = rows[at.row + 1] ?? s.length
      if (g && !at.row) put(frame, area.x, y, String(at.line + 1).padStart(g - 2), style(at.line === here.line ? C.sub : C.faint), area)
      const line = tokens(at.line)
      let x = area.x + g, i = rows[at.row]!, t = 0, tokenEnd = line?.[0]?.text.length ?? s.length
      let piece = "", look = 0, from = x
      while (i < end && x < right) {
        while (line && i >= tokenEnd && t < line.length - 1) tokenEnd += line[++t]!.text.length
        const c = clusterAt(s, i), marked = sel && start + i >= sel.from && start + i < sel.to
        const next = style(SYNTAX[line?.[t]?.kind ?? "plain"], marked ? C.sel : C.bg)
        if (piece && next !== look) { put(frame, from, y, piece, look, area); piece = "" }
        if (!piece) { from = x; look = next }
        piece += s[i] === "\t" ? " ".repeat(TAB) : s.slice(i, clusterEnd(c))
        x += cell(s, i, c)
        i = clusterEnd(c)
      }
      if (piece) put(frame, from, y, piece, look, area)
      // A selected line end shows as one cell, so a selected empty line does too.
      if (sel && i === s.length && start + i >= sel.from && start + i < sel.to) put(frame, x, y, " ", style(C.text, C.sel), area)
      if (at.line === last.line && at.row === last.row) break
      at = walk(at, 1)
    }
    const says = bar()
    if (says) {
      const all = wrap(says, Math.max(1, area.columns - 2)).slice(-area.rows), look = style(C.bg, C.badge, { bold: true })
      const box = { ...area, y: area.y + area.rows - all.length, rows: all.length }
      paint(frame, box, look)
      all.forEach((l, i) => put(frame, area.x + 1, box.y + i, l, look, area))
    }
    if (!ask && !before(here, top) && !before(last, here)) {
      let y = area.y
      for (let r: Row = top; before(r, here); r = walk(r, 1)) y++
      frame.cursor = { x: Math.min(right - 1, area.x + g + here.column), y }
    }
  }

  return {
    key, mouse, draw, save,
    get dirty() { return dirty() },
    get asking() { return ask !== "" },
    get line() { return lineOf(cursor) + 1 },
    select(line, start, end) {
      const l = Math.max(0, Math.min(lines.length - 1, line)), { length } = lines[l]!
      moveTo(starts[l]! + Math.min(end, length))
      anchor = starts[l]! + Math.min(start, length)
      const at = placeOf(anchor)
      top = walk({ line: at.line, row: at.row }, -Math.floor(size.rows / 3))
    },
    leave() {
      if (!dirty()) return true
      ask = "close"
      return false
    },
    status() {
      const line = lineOf(cursor)
      let column = 1
      for (let i = 0, at = cursor - starts[line]!; i < at; column++) i = clusterEnd(clusterAt(lines[line]!, i))
      return `line ${line + 1}, column ${column}${dirty() ? " · modified" : ""}`
    },
    text: whole,
  }
}
