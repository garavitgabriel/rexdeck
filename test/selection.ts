// src/selection.ts: what a copy of some cells is, and the word and the line under one.
import type { Line } from "tui"
import { amount, goesOn, kept, lineAt, shown, startOf, textOf, union, wordAt, type Pos, type Span } from "../src/selection.ts"

let bad = 0
const check = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) bad++
  console.log(ok ? `ok    ${name}` : `FAIL  ${name}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`)
}
const span = (text: string, more: Partial<Span> = {}): Span => ({ text, style: 0, ...more })
const at = (row: number, col: number): Pos => ({ row, col })
const copy = (lines: Line[], a: Pos, b: Pos) => textOf(lines, { from: a, to: b })
const END = Infinity

const page: Line[] = [
  /* 0 */ [span("Morning brief")],
  /* 1 */ [],
  /* 2 */ [span("• "), span("The index was "), span("rebuilt")],
  /* 3 */ [span("  "), span("overnight in src/very-", { join: " " })],
  /* 4 */ [span("  "), span("long/path.md. Don't wait.", { join: "" })],
  /* 5 */ [span("  "), span("  if x:", { join: "\n" })],
  /* 6 */ [span("  "), span(shown("\trun(a)"), { src: kept("\trun(a)"), join: "\n" })],
  /* 7 */ [span("↪ "), span(shown("\t# end"), { src: kept("\t# end"), join: "" })],
  /* 8 */ [span("日本語 text")],
]
check("rows as they are, an empty one too", copy(page, at(0, 0), at(2, END)), "Morning brief\n\n• The index was rebuilt")
check("from a cell to a cell, both included", copy(page, at(0, 8), at(2, 4)), "brief\n\n• The")
check("a part of one row", copy(page, at(0, 0), at(0, 6)), "Morning")
check("a line that goes on is one line", copy(page, at(2, 0), at(4, END)), "• The index was rebuilt overnight in src/very-long/path.md. Don't wait.")
check("code: its own indent, no ↪, tabs as tabs", copy(page, at(5, 0), at(7, END)), "  if x:\n\trun(a)\t# end")
check("one half of a wide character takes all of it", copy(page, at(8, 1), at(8, 2)), "日本")
check("under the last row there is nothing", [copy(page, at(9, 0), at(9, 0)), copy(page, at(8, 7), at(9, 0))], ["", "text"])
check("beside a row's text there is nothing", [copy(page, at(2, 60), at(3, 10)), copy(page, at(4, 24), at(5, 1))], ["overnight", "it."])
check("where a row's text starts", page.map(startOf), [0, 0, 0, 2, 2, 2, 2, 2, 0])
check("which rows go on", page.map(goesOn), [false, false, false, true, true, false, false, true, false])

const word = (row: number, col: number) => { const r = wordAt(page, at(row, col)); return r && textOf(page, r) }
check("words", [word(0, 0), word(0, 12), word(2, 3), word(8, 7)], ["Morning", "brief", "The", "text"])
check("a path cut over two rows is one word", [word(3, 20), word(4, 3)], ["src/very-long/path.md", "src/very-long/path.md"])
check("an apostrophe is in a word, a full stop at its end isn't", [word(4, 17), word(4, 24)], ["Don't", "wait"])
check("no word on a space, beside the text or on a mark that isn't copied", [word(0, 7), word(0, 40), word(1, 0), word(7, 0), word(20, 0)], [undefined, undefined, undefined, undefined, undefined])
check("a line is every row it takes", [lineAt(page, at(3, 5)), lineAt(page, at(0, 5)), lineAt(page, at(9, 0))], [{ from: at(2, 0), to: at(4, END) }, { from: at(0, 0), to: at(0, END) }, undefined])
check("two ranges, whichever comes first", union({ from: at(4, 1), to: at(4, 3) }, { from: at(2, 5), to: at(2, 9) }), { from: at(2, 5), to: at(4, 3) })

const record = (y: number, ...rest: Span[]): Line => [span("• "), span("", { whole: { at: y, rows: 2, text: "Search index rebuild │ Priya" } }), ...rest]
const table: Line[] = [[span("Packet"), span(" │ "), span("Owner")], record(0, span("Search index"), span(" │ "), span("Priya")), record(1, span("rebuild     "), span(" │ ")), [span("after")]]
check("a table's row over two rows is one line when all of it is selected", copy(table, at(0, 0), at(3, END)), "Packet │ Owner\n• Search index rebuild │ Priya\nafter")
check("a part of it is as it is shown", copy(table, at(1, 9), at(2, END)), "index │ Priya\n• rebuild      │ ")
check("its line is all of it", lineAt(table, at(2, 4)), { from: at(1, 0), to: at(2, END) })

const say = (a: Pos, b: Pos) => amount(page, { from: a, to: b })
check("how much it was", [say(at(0, 0), at(2, END)), say(at(0, 0), at(0, END)), say(at(2, 0), at(4, END)), say(at(0, 0), at(0, 4)), say(at(0, 0), at(0, 0)), say(at(8, 0), at(8, 1))],
  ["3 lines", "1 line", "1 line", "5 characters", "1 character", "1 character"])
process.exit(bad ? 1 : 0)
