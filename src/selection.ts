// Text under a mouse selection: from cells of laid-out rows to what is copied. No screen here; the files view draws it.
//
// A row is what the reader draws. Some of it isn't the page's text (a ↪, a line number, the indent of a row that goes on),
// and one line of the source may take several rows, so a row's pieces say where its text starts and what was before it.
import { clusterAt, clusterEnd, clusterWidth, widthOf, type Line } from "tui"

/** A piece of a row, with what a copy needs to know about it. */
export type Span = Line[number] & {
  /** The row's text starts here, and what is before it on the row is never copied. The value is what the source has between
   *  this text and the row above: a line break, or for a line that goes on, the space it was cut at ("" inside a word). */
  join?: string
  /** What to copy for `text`, character by character. A tab is drawn as two spaces and stands here as "\t\0". */
  src?: string
  /** On the first piece of each row of a table's row: which of its rows this is, of how many, and all of it on one line. */
  whole?: { at: number; rows: number; text: string }
}
/** A cell: a row of the page and a column of that row, both from 0. */
export type Pos = { row: number; col: number }
/** Two cells and everything between them. Both are part of it, and `from` is never after `to`. */
export type Range = { from: Pos; to: Pos }

/** A source text with its tabs as they are drawn, and as they are copied; both have the same length. */
export const shown = (t: string) => t.replace(/\t/g, "  ")
export const kept = (t: string) => t.replace(/\t/g, "\t\0")

const after = (a: Pos, b: Pos) => a.row > b.row || (a.row === b.row && a.col > b.col)
export const same = (a: Pos, b: Pos) => a.row === b.row && a.col === b.col
/** The smallest range with both in it. */
export const union = (a: Range, b: Range): Range => ({ from: after(a.from, b.from) ? b.from : a.from, to: after(a.to, b.to) ? a.to : b.to })

const spans = (line: Line | undefined) => (line ?? []) as Span[]
const width = (line: Line | undefined) => spans(line).reduce((n, s) => n + widthOf(s.text), 0)
const wholeOf = (line: Line | undefined) => spans(line).find((s) => s.whole)?.whole
/** Whether a row goes on with the line of the row above it. */
export const goesOn = (line: Line | undefined) => spans(line).some((s) => s.join !== undefined && s.join !== "\n")
/** The column a row's text starts at. */
export function startOf(line: Line | undefined): number {
  const all = spans(line), at = all.findLastIndex((s) => s.join !== undefined)
  return at < 0 ? 0 : width(all.slice(0, at))
}

/** A row's text from column `from` to column `to`; a character two columns wide counts when either is in there. */
function piece(line: Line | undefined, from: number, to: number) {
  let join = "\n", out = "", some = false, col = 0
  for (const s of spans(line)) {
    const src = s.src ?? s.text
    if (s.join !== undefined) { join = s.join; out = ""; some = false }
    some ||= s.text !== ""
    if (from <= 0 && to === Infinity) { out += src; continue }
    for (let i = 0; i < s.text.length;) {
      const c = clusterAt(s.text, i), end = clusterEnd(c), wide = clusterWidth(c)
      if (col + Math.max(1, wide) > from && col <= to) out += src.slice(i, end)
      col += wide
      i = end
    }
  }
  return { join, out, some }
}

/** What a copy of the range is: the text as shown, each line that was cut to fit put back together. */
export function textOf(lines: readonly Line[], { from, to }: Range): string {
  const last = Math.min(to.row, lines.length - 1)
  let out = "", begun = false
  for (let r = from.row; r <= last; r++) {
    const line = lines[r], first = r === from.row ? from.col : 0, whole = wholeOf(line)
    const end = whole ? r + whole.rows - 1 : r
    if (whole && whole.at === 0 && first <= 0 && (end < to.row || (end === to.row && to.col >= width(lines[end]) - 1))) {
      const mark = spans(line).slice(0, spans(line).findIndex((s) => s.whole)).map((s) => s.text).join("")
      out += (begun ? "\n" : "") + mark + whole.text
      begun = true
      r = end
      continue
    }
    const p = piece(line, first, r === to.row ? to.col : Infinity)
    // At either end, a row with text of which only the empty part or a mark is covered adds no empty line.
    if (!p.out && p.some && (r === from.row || r === to.row)) continue
    out += (begun ? p.join : "") + p.out
    begun = true
  }
  return out.replaceAll("\0", "")
}

/** The whole line a cell is on: every row it takes. */
export function lineAt(lines: readonly Line[], { row }: Pos): Range | undefined {
  if (!lines[row]) return undefined
  const whole = wholeOf(lines[row])
  let from = row, to = row
  if (whole) { from = row - whole.at; to = from + whole.rows - 1 } else {
    while (from > 0 && goesOn(lines[from])) from--
    while (goesOn(lines[to + 1])) to++
  }
  return { from: { row: from, col: 0 }, to: { row: to, col: Infinity } }
}

// As in most terminals a path or a URL is one word, so only spaces, quotes and brackets end one.
const EDGE = /[\s'’"“”‘«»`│|;,()[\]{}<>—]/, LETTER = /[\p{L}\p{N}]/u
/** The word a cell is on, also when it was cut to fit; a single mark for one that isn't in a word. */
export function wordAt(lines: readonly Line[], pos: Pos): Range | undefined {
  const line = wholeOf(lines[pos.row]) ? { from: pos, to: pos } : lineAt(lines, pos)
  if (!line) return undefined
  const cells: { row: number; col: number; wide: number; t: string }[] = []
  for (let row = line.from.row; row <= line.to.row; row++) {
    const all = spans(lines[row]), start = startOf(lines[row]), join = all.findLast((s) => s.join !== undefined)?.join
    if (cells.length && join) cells.push({ row, col: -1, wide: 0, t: " " })
    let col = 0
    for (const s of all) for (let i = 0; i < s.text.length;) {
      const c = clusterAt(s.text, i), end = clusterEnd(c)
      if (col >= start) cells.push({ row, col, wide: clusterWidth(c), t: s.text.slice(i, end) })
      col += clusterWidth(c)
      i = end
    }
  }
  const at = cells.findIndex((c) => c.row === pos.row && c.col <= pos.col && pos.col < c.col + c.wide)
  const letter = (i: number) => LETTER.test(cells[i]?.t ?? "")
  const inWord = (i: number) => !!cells[i] && (!EDGE.test(cells[i]!.t) || (/['’]/.test(cells[i]!.t) && letter(i - 1) && letter(i + 1)))
  if (at < 0 || !cells[at]!.t.trim()) return undefined
  let from = at, to = at
  if (inWord(at)) {
    while (inWord(from - 1)) from--
    while (inWord(to + 1)) to++
    while (to > at && /[.:!?…]/.test(cells[to]!.t)) to-- // the end of a sentence, not of the word
  }
  const cell = (i: number): Pos => ({ row: cells[i]!.row, col: cells[i]!.col })
  return { from: cell(from), to: cell(to) }
}

/** What a copy is called: "3 lines", or "12 characters" for a part of one line. */
export function amount(lines: readonly Line[], range: Range): string {
  const text = textOf(lines, range), n = text.replace(/\n$/, "").split("\n").length
  const part = !text.includes("\n") && ![range.from, range.to].some((p) => { const l = lineAt(lines, p); return l && textOf(lines, l) === text })
  const [count, name] = part ? [[...new Intl.Segmenter().segment(text)].length, "character"] : [n, "line"]
  return `${count} ${name}${count === 1 ? "" : "s"}`
}
