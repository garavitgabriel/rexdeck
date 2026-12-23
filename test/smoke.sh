#!/bin/sh
# Smoke test: start each view against the demo world in a pseudo-terminal and check its first screen.
# No Rex panes are needed except for the agents view, which is skipped when rex isn't installed.
cd "$(dirname "$0")/.." || exit 1
unset XDG_STATE_HOME # the views keep where they were in the state folder: here in the home folders made for this test
sh examples/demo.sh >/dev/null || { echo "FAIL demo.sh"; exit 1; }
D="$PWD/examples/demo"; OUT="$(mktemp -d)"; fail=0
view() { # name, text that must appear, args…
  name=$1 want=$2; shift 2
  HOME="$D/home" REXDECK_CONFIG="$D/config.json" script -q -t 0 "$OUT/$name.raw" sh -c "stty cols 160 rows 45; exec node src/cli.ts $* --smoke-$$" </dev/null >/dev/null 2>&1 &
  # Stop only this test's copies: they carry a --smoke-<this script's pid> marker. Never match views by name.
  pid=$!; sleep 6; pkill -f -- "--smoke-$$" 2>/dev/null; kill $pid 2>/dev/null; wait $pid 2>/dev/null
  if sed 's/\x1b\[[0-9;?]*[a-zA-Z]//g' "$OUT/$name.raw" | tr -d '\r' | grep -q "$want"; then echo "ok    $name"; else echo "FAIL  $name (no \"$want\")"; fail=1; fi
}
view hub "NEEDS YOU" hub atlas
view hub-unreported "not reported" hub atlas
view builders "NOT LAUNCHED" builders
view builders-notes "multi-word search" builders
view context "CONTEXT" context c3e5a7b9-0000-4000-8000-000000000003
# y on the builders board: the launch line a chief printed for a notes packet is found in its transcript.
if HOME="$D/home" REXDECK_CONFIG="$D/config.json" node -e 'import("./src/launch-line.ts").then(({ printedLaunchLine: f }) => { const fs = require("node:fs"), dir = process.env.HOME + "/notes/returns"; const p = fs.readdirSync(dir).find((x) => x.endsWith("shop-docs-search-builder.md")); const r = p && f(dir + "/" + p); process.exit(r && r.name === "atlas" && /^cd .* && claude "\/goal /.test(r.line) ? 0 : 1) })' 2>/dev/null; then echo "ok    launch-line"; else echo "FAIL  launch-line"; fail=1; fi
# The y view draws long commands over several lines; selected and pasted, they must run as the same command.
if node test/shell-wrap.ts >/dev/null 2>&1; then echo "ok    shell-wrap"; else echo "FAIL  shell-wrap"; fail=1; fi
# What the files view is built on: HTML as markdown, and the newest files under some folders.
for t in html-md recent; do
  if node "test/$t.ts" >/dev/null 2>&1; then echo "ok    $t"; else echo "FAIL  $t (node test/$t.ts says why)"; fail=1; fi
done
# Its syntax colours, and a page's headings, links and anchors.
for t in highlight md-outline; do
  if node "test/$t.ts" >/dev/null 2>&1; then echo "ok    $t"; else echo "FAIL  $t (node test/$t.ts says why)"; fail=1; fi
done
node test/editor.ts || fail=1 # its text editor: a line of its own for each case
node test/docs.ts || fail=1 # the docs name every key and setting of it, and link to files that are there
node test/search.ts || fail=1 # finding text in a page and across a project: a line of its own for each case
# The files view on the fixtures: every "+text" must be on its screen and no "-text" may be. $during runs beside it.
files() { # name, path, +text or -text…
  name=$1 path=$2; shift 2
  HOME="$D/home" REXDECK_CONFIG="$D/config.json" script -q -t 0 "$OUT/$name.raw" sh -c "stty cols 160 rows 45; ${during:-:} & exec node src/cli.ts files $path --smoke-$$" </dev/null >/dev/null 2>&1 &
  pid=$!; sleep "${wait_s:-5}"; pkill -f -- "--smoke-$$" 2>/dev/null; kill $pid 2>/dev/null; wait $pid 2>/dev/null
  sed 's/\x1b\[[0-9;?]*[a-zA-Z]//g' "$OUT/$name.raw" | tr -d '\r' > "$OUT/$name.txt"; bad=""
  for t in "$@"; do
    case "$t" in
      +*) grep -qF -- "${t#+}" "$OUT/$name.txt" || bad="$bad (no \"${t#+}\")" ;;
      -*) grep -qF -- "${t#-}" "$OUT/$name.txt" && bad="$bad (shows \"${t#-}\")" ;;
    esac
  done
  if [ -z "$bad" ]; then echo "ok    $name"; else echo "FAIL  $name$bad"; fail=1; fi
}
files files-markdown test/fixtures/docs/plan.md "+Quarterly plan" "+Checkout rework" "-## " "-**" "-|---"
files files-tree test/fixtures/docs "+plan.md" "+notes" "+sample.ts" "-.hidden.md"
files files-code test/fixtures/docs/sample.ts "+return items.reduce((sum, item) => sum + item.cost, 0)"
files files-html test/fixtures/html/report.html "+Checkout latency: week 32" "+Price & discount" "-<table" "-<script" "-<p>"
# The newest files: markdown and HTML only, so sample.ts would mean the tree is showing. The age depends on the checkout.
files files-recent "--recent test/fixtures/docs" "+plan.md" "-sample.ts"
if grep -Eq 'plan\.md.* [0-9]+[smhd]' "$OUT/files-recent.txt"; then echo "ok    files-recent-age"; else echo "FAIL  files-recent-age"; fail=1; fi
# Just under 2 MB in one paragraph of markers that never close: as markdown it would take minutes to lay out.
{ printf 'First words of it. '; yes 'word *a [b ' | head -n 180000 | tr -d '\n'; } > "$OUT/long.md"
files files-long "$OUT/long.md" "+First words of it. word *a [b"
# Large ones: over 2 MB as it is, under a note that says why (also markdown); over files.maxSize, 20 MB without one, not at all.
{ echo '# First **line**'; yes 'a line of plain text' | head -c 5242880; } > "$OUT/five.md"; cp "$OUT/five.md" "$OUT/five.txt"; yes 'a line of plain text' | head -c 26214400 > "$OUT/over.log"
note="5.0 MB · over 2 MB a file is shown raw, without colours: r has nothing to switch to"
files files-large "$OUT/five.txt" "+$note" "+a line of plain text"
files files-large-markdown "$OUT/five.md" "+$note" "+# First **line**"
files files-too-large "$OUT/over.log" "+over.log is 25.0 MB. Text over 20 MB isn't shown here" "-a line of plain text"
rm -f "$OUT/five.md" "$OUT/five.txt" "$OUT/over.log"
# A save that replaces the file (temp file, then rename) is redrawn. The resize after it makes the view draw every
# cell again: a redraw only sends the cells that changed, so the new heading would not be in the capture whole.
cp test/fixtures/docs/plan.md "$OUT/plan.md"
during="(sleep 3; sed 's/^# .*/# Second version/' '$OUT/plan.md' > '$OUT/plan.tmp'; mv '$OUT/plan.tmp' '$OUT/plan.md'; sleep 2; stty cols 150 </dev/tty)" wait_s=8
files files-reload "$OUT/plan.md" "+Quarterly plan" "+Second version"
during="" wait_s=""
# The readers show rendered markdown: open one with keys, then look for a table cell or heading, a code line or
# bold text, and for no markdown markers. -t 0 writes the capture as it comes; each screen row is a line of it.
reader() { # name, keys (a printf format), two texts that must appear, args…
  name=$1 keys=$2 want=$3 want2=$4; shift 4
  { sleep 6; printf "$keys"; sleep 5; } | HOME="$D/home" REXDECK_CONFIG="$D/config.json" script -q -t 0 "$OUT/$name.raw" sh -c "stty cols 160 rows 45; exec node src/cli.ts $* --smoke-$$" >/dev/null 2>&1 &
  pid=$!; sleep 9; pkill -f -- "--smoke-$$" 2>/dev/null; kill $pid 2>/dev/null; wait $pid 2>/dev/null
  sed -e 's/\x1b\[[0-9;?]*[a-zA-GI-Z]//g' -e 's/\x1b\[[0-9;]*H/\
/g' "$OUT/$name.raw" | tr -d '\r' > "$OUT/$name.txt"
  if ! grep -qF "$want" "$OUT/$name.txt" || ! grep -qF "$want2" "$OUT/$name.txt"; then echo "FAIL  $name (no \"$want\" or no \"$want2\")"; fail=1
  elif grep -qE '\|---|```|\*\*|## ' "$OUT/$name.txt"; then echo "FAIL  $name (markdown markers on screen)"; fail=1
  else echo "ok    $name"; fi
}
reader builders-reader 'je' 'hard decline │ rejected │ 0' 'const outcome = await retry(charge, { times: 1, waitMs: 2000 })' builders
reader hub-reader '\r' 'Regions compared' 'The monthly cost is for' hub atlas
# Keys in the files view, one step at a time: what the screen gets after step N is $OUT/<name>.N (0: before any key).
# A step's keys are a printf format. The view closes with the q sent at the end; one that doesn't is stopped.
steps() { # name, path, keys of step 1, keys of step 2…
  name=$1 path=$2; shift 2; : > "$OUT/$name.at"
  { sleep 5; for k in "$@" q; do wc -c < "$OUT/$name.raw" >> "$OUT/$name.at"; printf "$k"; sleep 2; done; } |
    HOME="$D/home" REXDECK_CONFIG="$OUT/keys.json" REX_BIN="$OUT/rex" COLORTERM=truecolor script -q -t 0 "$OUT/$name.raw" sh -c "stty cols 160 rows 45; exec node src/cli.ts files '$path'" >/dev/null 2>&1 &
  pid=$!; sleep $(($# * 2 + 8)); kill $pid 2>/dev/null; wait $pid 2>/dev/null
  from=0 n=0
  for to in $(cat "$OUT/$name.at"); do
    tail -c +$((from + 1)) "$OUT/$name.raw" | head -c $((to - from)) > "$OUT/$name.$n.raw"
    sed -e 's/\x1b\[[0-9;?]*[a-zA-GI-Z]//g' -e 's/\x1b\[[0-9;]*H/\
/g' "$OUT/$name.$n.raw" | tr -d '\r' > "$OUT/$name.$n"
    from=$to n=$((n + 1))
  done
}
has() { # name of the check, capture, text that must be in it…
  name=$1 file="$OUT/$2"; shift 2; bad=""
  for t in "$@"; do grep -qF -- "$t" "$file" || bad="$bad (no \"$t\")"; done
  if [ -z "$bad" ]; then echo "ok    $name"; else echo "FAIL  $name$bad"; fail=1; fi
}
# A stand-in for rex: one pane, with the demo session "atlas" in it. It writes down what it is told to do.
atlas=$(sed -n 's/^{"pid":\([0-9]*\),.*"name":"atlas".*/\1/p' "$D"/home/.claude/sessions/*.json)
cat > "$OUT/rex" <<END
#!/bin/sh
case "\$*" in
  "ls --json") echo '{"sessions":[{"session_id":"s1"}]}' ;;
  "block ls"*) echo '{"blocks":[{"block_id":"b1"}]}' ;;
  *program_status) echo '{"records":[{"state":"idle","pid":$atlas}]}' ;;
  *) printf '%s|' "\$@" >> "$OUT/rex.log"; echo >> "$OUT/rex.log" ;;
esac
END
chmod +x "$OUT/rex"
cat > "$OUT/keys.json" <<END
{ "files": { "commands": {
  "m": { "label": "stamp", "run": "echo {file} >> '$OUT/stamp.log'" },
  "f": { "label": "broken", "run": "echo first >&2; echo second >&2; exit 3" },
  "a": { "label": "hand over", "send": "Read {file} and " },
  "q": { "label": "never", "run": "echo q >> '$OUT/stamp.log'" }
} } }
END
# In a folder with a space in its name. more.md links to a line of code, to nothing, and to the second of two
# headings with one name, which is far enough down that only the jump can show it.
mkdir -p "$OUT/my docs/notes"
cp test/fixtures/docs/plan.md test/fixtures/docs/sample.ts "$OUT/my docs/"; cp test/fixtures/docs/notes/second.md "$OUT/my docs/notes/"
{ printf '# More\n\n[code](sample.ts:5) [lost](lost.md) [again](#part-1)\n\n## Part\n\n'; yes '- filler' | head -n 90; printf '\n## Part\n\nThe second part.\n\n'; yes '- filler' | head -n 90; } > "$OUT/my docs/more.md"

steps keys-plan "$OUT/my docs/plan.md" h '\033' l '\r' '\177' m j f a 'j\r'
has files-headings keys-plan.1 "HEADINGS · 3" "Quarterly plan" "  Goals" "  Budget"
has files-links keys-plan.3 "LINKS · 1" "the goals page"
has files-link-opens keys-plan.4 "Second note"
has files-back keys-plan.5 "Quarterly plan"
has files-own-key keys-plan.6 "stamp: done"
# The whole path on one line, and nothing from the entry on q, a key the view uses itself.
if [ "$(cat "$OUT/stamp.log" 2>&1)" = "$OUT/my docs/plan.md" ]; then echo "ok    files-own-key-path"; else echo "FAIL  files-own-key-path ($(cat "$OUT/stamp.log" 2>&1))"; fail=1; fi
has files-own-key-error keys-plan.8 "broken: first"
has files-own-key-sessions keys-plan.9 "HAND OVER" "atlas" "api rate limits"
has files-own-key-send rex.log "send|-s|s1|-b|b1|--|Read $OUT/my docs/plan.md and |" "focus|-s|s1|b1|"
steps keys-more "$OUT/my docs/more.md" lj '\r' 'j\r' b 'l\r' ']' 
has files-link-missing keys-more.2 "lost.md isn't there"
has files-link-anchor keys-more.3 "The second part."
has files-link-line keys-more.5 "sample.ts" "export function total"
# Code in colours: a comment, a keyword, a name and a number, by the escape codes in front of them.
steps keys-code test/fixtures/docs/sample.ts
colours=$(grep -aoE '38;2;[0-9;]*m(// A small|return| items|0)' "$OUT/keys-code.0.raw" | cut -d ';' -f 3-5 | sort -u | wc -l | tr -d ' ')
if [ "$colours" -ge 3 ]; then echo "ok    files-code-colours ($colours)"; else echo "FAIL  files-code-colours ($colours on the code lines, not 3)"; fail=1; fi
# doctor names a key the view uses itself, and has nothing to say about the example config.
doctor() { REXDECK_CONFIG=$1 node src/cli.ts doctor 2>&1; }
if doctor "$OUT/keys.json" | grep -q 'already uses the key "q"'; then echo "ok    doctor-taken-key"; else echo "FAIL  doctor-taken-key"; fail=1; fi
if doctor examples/config.json | grep -q 'config schema: no problems' && ! doctor examples/config.json | grep -q 'files.commands'; then echo "ok    doctor-example"; else echo "FAIL  doctor-example"; fail=1; fi
# The page at a phone's width, select mode and copying. A redraw only sends the cells that changed, so these checks
# replay a capture into a grid first: page.mjs has that, and the checks. It prints what is wrong, or nothing.
cat > "$OUT/page.mjs" <<'END'
import { readFileSync } from "node:fs"
const [check, ...args] = process.argv.slice(2)
const wide = (c) => c.codePointAt(0) > 0x1f000 && /\p{Extended_Pictographic}/u.test(c)
/** The screen after everything in a capture: rows of cells, each a character and the style codes it was sent with. */
function replay(file) {
  const grid = [], put = (y, x, cell) => { const row = (grid[y] ??= []); while (row.length < x) row.push({ c: " ", s: "" }); row[x] = cell }
  let x = 0, y = 0, s = ""
  for (const [t, p, f, c] of readFileSync(file, "utf8").matchAll(/\x1b\[([0-9;?<>=]*)([a-zA-Z@`])|\x1b[\]P_][\s\S]*?(?:\x07|\x1b\\)|\x1b[()#][0-9A-Z]|\x1b[=>78cM]|\r|\n|([\s\S])/gu)) {
    const n = (p ?? "").split(";").map(Number)
    if (f === "H") { y = (n[0] || 1) - 1; x = (n[1] || 1) - 1 }
    else if (f === "C") x += n[0] || 1
    else if (f === "G") x = (n[0] || 1) - 1
    else if (f === "m") s = p
    else if (f === "J" || (f === "h" && p === "?1049")) grid.length = 0
    else if (f === "K") grid[y]?.splice(x)
    else if (t === "\r") x = 0
    else if (t === "\n") y++
    else if (c >= " ") { put(y, x, { c, s }); if (wide(c)) put(y, x + 1, { c: "", s }); x += wide(c) ? 2 : 1 }
  }
  return Array.from(grid, (r) => r ?? [])
}
const lines = (file) => replay(file).map((r) => r.map((x) => x.c).join("").trimEnd())
/** The column of the line between the tree and the page; -1 when only one of them shows. */
const divider = (all) => Array.from({ length: 60 }, (_, x) => x).findIndex((x) => all.every((l) => l[x] === "│"))
/** The page's rows without the header, the footer, the tree and the margin; `from` is a text on its first one. */
const body = (file, from) => { const rows = lines(file).slice(2, -1), all = rows.map((l) => l.slice(divider(rows) + 3)); return all.slice(all.findIndex((l) => l.includes(from))) }
const bad = []
const need = (ok, why) => { if (!ok) bad.push(why) }
const checks = {
  screen: (file) => console.log(lines(file).join("\n").trimEnd()),
  /** No comment, and nothing past the edge. */
  clean(file, columns) {
    const all = lines(file)
    need(all.length > 10, "nothing on the screen")
    for (const l of all) { need(!/<!--|-->/.test(l), `a comment: ${l}`); need([...l].length <= columns, `${[...l].length} columns: ${l}`) }
  },
  /** No line under 30 characters when the next one starts with something that would have fitted on it: a word, or the
   *  first part of a path. Not looked at: a line that starts an item, table rows, and the code between its first and last line. */
  filled(file, columns, from, code1, code2) {
    const all = body(file, from), a = all.findIndex((l) => l.includes(code1)), b = all.findIndex((l) => l.includes(code2))
    let seen = 0
    all.forEach((l, i) => {
      const next = (all[i + 1] ?? "").replace(/^│ /, ""), line = l.replace(/^│ /, "")
      if (!line.trim() || !next.trim() || (i >= a && i <= b) || /│|─┼─/.test(line + next) || /^\s*(?:[•◦▪☐☑]|\d+\.)\s/.test(next)) return
      seen++
      const word = next.trim().match(/^[^\s/_.-]*[/_.-]+|^\S+/)[0]
      need(line.length >= 30 || line.length + 1 + word.length > columns - 4, `short: "${line}" then "${next.trim()}"`)
    })
    need(seen > 5, "no wrapped lines to look at")
  },
  /** Every cell of the source's first table is on the page, put back together from the rows its column wrapped over. */
  cells(file, source, how) {
    const rows = readFileSync(source, "utf8").split("\n").filter((l) => l.startsWith("|") && !l.startsWith("|---")).map((l) => l.split("|").slice(1, -1).map((c) => c.trim().replace(/`/g, "")))
    const all = body(file, how === "list" ? rows[1][0].split(" ")[0] : rows[0][0]), squash = (t) => t.replace(/\s/g, "")
    const table = all.filter((l) => l.split("│").length === rows[0].length), whole = squash(all.join(""))
    need(how === "list" ? !table.length : table.length >= rows.length, `not drawn as a ${how}`)
    if (how === "table") need(all.some((l) => /^─+┼─+┼/.test(l)), "no line under the table's header")
    for (const row of rows) row.forEach((cell, i) => {
      const column = how === "list" ? whole : squash(table.map((l) => l.split("│")[i]).join(""))
      need(column.includes(squash(cell)), `no cell "${cell}"`)
      if (how === "list" && row !== rows[0]) need(whole.includes(squash(rows[0][i] + ":" + cell)), `no "${rows[0][i]}: ${cell}"`)
    })
  },
  /** Headings without colour: bold, an empty line above, a heavy rule under level 1, a light one under 2, none under 3. */
  headings(file, one, two, three) {
    const grid = replay(file), all = lines(file)
    for (const [t, rule] of [[one, "━"], [two, "─"], [three, ""]]) {
      const y = all.findIndex((l) => l.trim() === t || l.split("│ ").pop().trim() === t)
      need(y > 0, `no "${t}"`)
      if (y < 0) continue
      const x = grid[y].findIndex((_, i) => grid[y].slice(i, i + 3).map((c) => c.c).join("") === t.slice(0, 3)), at = (dy) => (all[y + dy] ?? "").slice(x).trim()
      need(/(^|;)1(;|$)/.test(grid[y][x].s), `"${t}" isn't bold`)
      need(!at(-1), `no empty line above "${t}"`)
      need(rule ? at(1).startsWith(rule.repeat(5)) : !/^[━─]/.test(at(1)), `the line under "${t}": ${at(1)}`)
    }
  },
  /** How texts look: each must differ from the first. Prints the style codes. */
  styles(file, ...texts) {
    const grid = replay(file), look = (t) => { for (const r of grid) { const i = r.map((c) => c.c || "\0").join("").indexOf(t); if (i >= 0) return r[i].s } return undefined }
    const [plain, ...rest] = texts.map(look)
    texts.forEach((t, i) => console.error(`      ${JSON.stringify(t)}: ${[plain, ...rest][i]}`))
    need(plain !== undefined, `no "${texts[0]}"`)
    rest.forEach((s, i) => need(s !== undefined && s !== plain, `"${texts[i + 1]}" looks like body text (${s})`))
    need(new Set(rest).size === rest.length, "two of them look the same")
  },
  /** Select mode: before it the tree and the divider are there; in it neither, and the page isn't drawn again. */
  select(before, during, sent, ...tree) {
    const split = (f) => divider(lines(f).slice(2, -1)) >= 0
    need(split(before) && tree.every((t) => lines(before).some((l) => l.includes(t))), "no tree to hide")
    need(!split(during), "the divider is still there")
    for (const t of tree) need(!lines(during).slice(2).some((l) => l.includes(t)), `the tree's "${t}" is still there`)
    const frames = readFileSync(sent, "utf8").split("\x1b[?2026h").length - 1
    need(frames === 1, `drawn ${frames} times`)
  },
  /** Where a text is, as a mouse sequence counts: its first cell, or with "end" its last one, "column;row" from 1. */
  at(file, text, end) {
    const all = lines(file), y = all.findIndex((l) => l.includes(text))
    if (y < 0) throw new Error(`no "${text}" on the screen`)
    console.log(`${all[y].indexOf(text) + (end ? text.length : 1)};${y + 1}`)
  },
  /** The rows from the one with `first` on, `count` of them, without the tree and the margin; all to the page's end without a count. */
  rows(file, first, count) { console.log(body(file, first).slice(0, count ? Number(count) : undefined).join("\n").trimEnd()) },
  /** What is in reverse video, a line for each row: where it starts, then its text. */
  reversed(file) { for (const r of reversed(file)) console.log(`${r.x};${r.y} ${r.text}`) },
  /** The same text is in reverse video in both, `up` rows higher in the second. */
  scrolled(before, after, up) {
    const [a, b] = [before, after].map(reversed)
    need(a.length > 0 && a.every((r) => r.text.trim()), "nothing in reverse video")
    need(JSON.stringify(b) === JSON.stringify(a.map((r) => ({ ...r, y: r.y - Number(up) }))), `then ${JSON.stringify(b)}, from ${JSON.stringify(a)}`)
  },
  /** The last text sent to the terminal's own clipboard (OSC 52) is the one in the file. */
  osc52(file, want) {
    const sent = [...readFileSync(file, "utf8").matchAll(/\x1b\]52;c;([A-Za-z0-9+/=]*)(?:\x07|\x1b\\)/g)].at(-1)?.[1]
    need(sent !== undefined, "no OSC 52 sequence")
    need(Buffer.from(sent ?? "", "base64").equals(readFileSync(want)), "another text")
  },
  /** A copy of the whole page: a line for every row on the screen, with its text. Code is copied without its indent. */
  whole(file, copy) {
    const all = body(file, "owner: sam"), got = readFileSync(copy, "utf8").split("\n")
    while (!all.at(-1)) all.pop()
    need(got.length === all.length, `${got.length} lines copied, ${all.length} on the page`)
    all.forEach((l, i) => need(l.trim() === got[i]?.trim(), `line ${i + 1}: "${got[i]}" for "${l}"`))
  },
  /** The list on the left as it is drawn, or the whole screen between header and footer where only one side shows. */
  tree(file) { const rows = lines(file).slice(2, -1), x = divider(rows); console.log(rows.map((l) => (x < 0 ? l : l.slice(0, x)).trimEnd()).filter(Boolean).join("\n")) },
  /** The row the list's cursor is on, by its background while the list has the focus. */
  cursor(file) { for (const r of replay(file)) { const on = r.filter((c) => c.s.includes("48;2;28;38;51")); if (on.length) console.log(on.map((c) => c.c).join("").trim()) } },
  footer(file) { console.log(lines(file).at(-1).trim()) },
}
/** The rows of the screen with cells in reverse video: 7 in their style, where it isn't a part of a colour. */
function reversed(file) {
  return replay(file).flatMap((row, y) => {
    const on = row.map((c) => /(^|;)7(;|$)/.test(c.s.replace(/[34]8;(?:2;\d+;\d+;\d+|5;\d+)/g, ""))), x = on.indexOf(true)
    return x < 0 ? [] : [{ x: x + 1, y: y + 1, text: row.filter((_, i) => on[i]).map((c) => c.c).join("") }]
  })
}
checks[check](...args)
if (bad.length) console.log(bad.slice(0, 12).join("; "))
END
# A clipboard that keeps what it gets in files: the first copy in clip.1, the next in clip.2.
mkdir -p "$OUT/bin" "$OUT/page"
cat > "$OUT/bin/pbcopy" <<END
#!/bin/sh
n=1; while [ -e "$OUT/clip.\$n" ]; do n=\$((n + 1)); done; cat > "$OUT/clip.\$n"; echo "\$LC_ALL" > "$OUT/clip.locale"
END
chmod +x "$OUT/bin/pbcopy"
page() { # name, columns, rows, path, keys of step 1… After step N: what was sent in it is <name>.N.raw, all of it so far <name>.N.all
  name=$1 cols=$2 lines=$3 path=$4; shift 4; : > "$OUT/$name.at"
  { sleep 4; for k in "$@" q; do wc -c < "$OUT/$name.raw" >> "$OUT/$name.at"; printf "$k"; sleep 2; done; } |
    PATH="$OUT/bin:$PATH" HOME="$D/home" REXDECK_CONFIG="$D/config.json" COLORTERM=truecolor script -q -t 0 "$OUT/$name.raw" sh -c "stty cols $cols rows $lines; exec node src/cli.ts files '$path' --smoke-$$" >/dev/null 2>&1 &
  pid=$!; sleep $(($# * 2 + 7)); pkill -f -- "--smoke-$$" 2>/dev/null; kill $pid 2>/dev/null; wait $pid 2>/dev/null
  from=0 n=0
  for to in $(cat "$OUT/$name.at"); do
    head -c "$to" "$OUT/$name.raw" > "$OUT/$name.$n.all"; tail -c +$((from + 1)) "$OUT/$name.$n.all" > "$OUT/$name.$n.raw"
    from=$to n=$((n + 1))
  done
}
looks() { # name, a check of page.mjs, its arguments
  name=$1; shift
  why=$(node "$OUT/page.mjs" "$@" 2>"$OUT/looks.err") || why="$why $(tail -n 3 "$OUT/looks.err")"
  if [ -z "$why" ]; then echo "ok    $name"; else echo "FAIL  $name ($why)"; fail=1; fi
}
same() { if cmp -s "$2" "$3"; then echo "ok    $1"; else echo "FAIL  $1"; fail=1; fi; } # name, two files
# A fresh copy: its age in the header changes every second, so a view that redraws shows it.
cp test/fixtures/docs/*.* "$OUT/page/"; B="$OUT/page/brief.md"
page brief54 54 130 "$B"
looks files-page-54 clean "$OUT/brief54.0.all" 54
looks files-page-filled filled "$OUT/brief54.0.all" 54 "Morning brief" "# One line" "export const"
looks files-table-54 cells "$OUT/brief54.0.all" "$B" table
looks files-page-headings headings "$OUT/brief54.0.all" "Morning brief for the search team" "What needs you" "Where the numbers come from"
looks files-page-styles styles "$OUT/brief54.0.all" "The index was" "two things" "Thursday" "npm run status"
page brief36 36 200 "$B"
looks files-page-36 clean "$OUT/brief36.0.all" 36
looks files-table-list cells "$OUT/brief36.0.all" "$B" list
# A heading inside a list item is where h goes: its row has the mark in the margin.
page heading 54 20 "$B" h 'jj\r'
if node "$OUT/page.mjs" screen "$OUT/heading.2.all" | grep -q '^▸ .*A heading inside the second item'; then echo "ok    files-heading-in-item"; else echo "FAIL  files-heading-in-item"; fail=1; fi
# select mode, twice, then the whole file and its first code block to the clipboard.
page brief120 120 110 "$B" s s c C '\r'
looks files-table-120 cells "$OUT/brief120.0.all" "$B" table
if node "$OUT/page.mjs" screen "$OUT/brief120.0.all" | grep -q 'Search index rebuild │ Priya │ finished │ 2026-03-04 │ merge after review'; then echo "ok    files-table-120-row"; else echo "FAIL  files-table-120-row"; fail=1; fi
looks files-select select "$OUT/brief120.0.all" "$OUT/brief120.1.all" "$OUT/brief120.1.raw" "● brief.md" "plan.md" "sample.ts"
has files-select-mouse-off brief120.1.raw "[?1000l" "[?1006l" "select mode · s or esc to leave"
has files-select-mouse-on brief120.2.raw "[?1000h" "[?1006h" "plan.md"
has files-copy-says brief120.3.raw "copied $(wc -l < "$B" | tr -d ' ') lines"
same files-copy "$OUT/clip.1" "$B"
has files-copy-locale clip.locale "UTF-8"
has files-copy-code-list brief120.4.raw "CODE BLOCKS · 2" "# One line that is longer than any phone" "export const limits"
awk '/^```/ { n++; next } n == 1' "$B" | { IFS= read -r l; printf '%s' "$l"; while IFS= read -r l; do printf '\n%s' "$l"; done; } > "$OUT/block.want"
same files-copy-code "$OUT/clip.2" "$OUT/block.want"
# A page that is mostly layout says so on top; a report doesn't.
files files-layout test/fixtures/html/layout.html "+this page is mostly layout · o opens it in the browser" "+01 How it works" "+0–4s · TRUST Palm resting"
files files-not-layout test/fixtures/html/report.html "+Checkout latency: week 32" "-mostly layout"
# Pages in a browser: markdown as HTML, and the server that hands them out.
for t in md-html preview; do
  if node "test/$t.ts" >/dev/null 2>&1; then echo "ok    $t"; else echo "FAIL  $t (node test/$t.ts says why)"; fail=1; fi
done
# o, then curl on the address it opened while the view runs, then O, q, and curl once more: all in the order they are
# written here, so the last one says whether the port closed with the view and not with the kill after it.
served() { # name, config, path, log the address is written to. <name>.html is what curl got, <name>.after its exit code at the end
  name=$1 config=$2 path=$3 log=$4; : > "$log"
  { sleep 4; printf o; sleep 3; url=$(grep -o 'http://[^|]*' "$log" | tail -n 1); echo "$url" > "$OUT/$name.url"
    curl -s -m 5 "$url" > "$OUT/$name.html"
    head -c "$(wc -c < "$OUT/$name.raw")" "$OUT/$name.raw" > "$OUT/$name.o.all"
    printf O; sleep 7; cp "$OUT/$name.raw" "$OUT/$name.7s.all"; sleep 5; cp "$OUT/$name.raw" "$OUT/$name.12s.all"
    printf q; sleep 2; curl -s -m 5 "$url" >/dev/null; echo $? > "$OUT/$name.after"; } |
    PATH="$OUT/bin:$PATH" HOME="$D/home" REXDECK_CONFIG="$config" REX_BIN="$OUT/rex" COLORTERM=truecolor script -q -t 0 "$OUT/$name.raw" sh -c "stty cols 200 rows 45; exec node src/cli.ts files '$path' --smoke-$$" >/dev/null 2>&1 &
  pid=$!; sleep 23; pkill -f -- "--smoke-$$" 2>/dev/null; kill $pid 2>/dev/null; wait $pid 2>/dev/null
}
onscreen() { node "$OUT/page.mjs" screen "$1" | grep -qF -- "$2"; } # capture, text
is() { if [ "$2" = 0 ]; then echo "ok    $1"; else echo "FAIL  $1${3:+ ($3)}"; fail=1; fi; } # name, exit code of the check, what was found
# Of the preview's checks, the ones in a real browser: a page copied while it is dark, or why they were left out.
node test/preview.ts 2>/dev/null | grep -E 'dark copy|while it copies' > "$OUT/copy.txt"; cat "$OUT/copy.txt"
grep -q '^skip' "$OUT/copy.txt" || { [ -s "$OUT/copy.txt" ] && ! grep -q '^FAIL' "$OUT/copy.txt"; is preview-dark-copy $? "a FAIL above, or none of them ran"; }
served preview-rex "$D/config.json" "$OUT/my docs/plan.md" "$OUT/rex.log"
url=$(cat "$OUT/preview-rex.url"); port=$(echo "$url" | sed -n 's,^http://127\.0\.0\.1:\([0-9]*\)/.*,\1,p')
grep -Eqx "open\|http://127\.0\.0\.1:[0-9]+/[A-Za-z0-9_-]{22}/.*/my%20docs/plan\.md\|" "$OUT/rex.log"; is files-preview-opens $? "$(cat "$OUT/rex.log")"
has files-preview-page preview-rex.html '<h1 id="quarterly-plan">Quarterly plan</h1>' "<td>Checkout rework</td>" '<pre><code class="language-sh">'
has files-preview-copy preview-rex.html ">Copy page</button>" ">Copy as markdown</button>" 'addEventListener("copy"'
onscreen "$OUT/preview-rex.o.all" "preview on :${port:-none}"; is files-preview-header $?
grep -qxF -- "${url:-none}" "$OUT"/clip.[0-9]*; is files-preview-copied $?
onscreen "$OUT/preview-rex.7s.all" "copied $url"; is files-preview-shown $?
! onscreen "$OUT/preview-rex.12s.all" "copied $url"; is files-preview-shown-10s $?
[ "$(cat "$OUT/preview-rex.after")" = 7 ]; is files-preview-closes $? "curl says $(cat "$OUT/preview-rex.after"), not 7: refused"
# files.browser instead of rex. Its words are split without a shell: a name with a space in quotes, a $ that stays one.
cat > "$OUT/my browser" <<END
#!/bin/sh
printf '%s|' "\$@" >> "$OUT/browser.log"; echo >> "$OUT/browser.log"
END
chmod +x "$OUT/my browser"
printf '{ "files": { "browser": "\\"%s\\" --title \\"a $HOME\\" {url} --beside" } }' "$OUT/my browser" > "$OUT/browser.json"
: > "$OUT/rex.log"
served preview-own "$OUT/browser.json" test/fixtures/html/report.html "$OUT/browser.log"
grep -Eqx -- "--title\|a \\\$HOME\|http://127\.0\.0\.1:[0-9]+/[A-Za-z0-9_-]{22}/.*/test/fixtures/html/report\.html\|--beside\|" "$OUT/browser.log" && [ ! -s "$OUT/rex.log" ]; is files-preview-browser $? "$(cat "$OUT/browser.log" "$OUT/rex.log")"
has files-preview-html preview-own.html "$(sed -n 1p test/fixtures/html/report.html)" "new EventSource"
! grep -qF 'addEventListener("copy"' "$OUT/preview-own.html"; is files-preview-html-copy $?
[ "$(cat "$OUT/preview-own.after")" = 7 ]; is files-preview-browser-closes $?
# Any other file opens as before: itself, and no server.
steps keys-code-open "$OUT/my docs/sample.ts" o
has files-open-code rex.log "open|$OUT/my docs/sample.ts|"
# The web pane helper (macOS, built by hand with webpane/build.sh): where it puts a page, for fixed windows and layouts.
if [ -x webpane/build/rexdeck-webpane ]; then webpane/build/rexdeck-webpane --selftest > "$OUT/webpane.txt" 2>&1; is webpane-geometry $? "$(grep -v '^ok' "$OUT/webpane.txt")"
else echo "skip  webpane-geometry (webpane/build.sh hasn't been run)"; fi
# Its --open-beside: what it asks Rex for, from webpane.place, with "here" as the pane it runs in. A stand-in rex says what it got.
if [ -x webpane/build/rexdeck-webpane ]; then
  mkdir -p "$OUT/argv"; printf '#!/bin/sh\nprintf "%%s|" "$@"\n' > "$OUT/argv/rex"; chmod +x "$OUT/argv/rex"
  printf '{ "webpane": { "place": "below", "size": 40 } }' > "$OUT/webpane.json"; url='http://127.0.0.1:1/a%20b?x=1&y=$HOME'; me="$PWD/webpane/build/rexdeck-webpane"
  got=$(PATH="$OUT/argv:$PATH" REXDECK_CONFIG="$OUT/webpane.json" REX_BLOCK=b1 "$me" --open-beside here "$url")
  [ "$got" = "split|-b|b1|--split=below|--ratio|40|--env|REXDECK_FROM=b1|--env|REXDECK_SIZE=40|--env|REXDECK_CONFIG=$OUT/webpane.json|--|$me|$url|" ]; is webpane-open-beside $? "$got"
  got=$(PATH="$OUT/argv:$PATH" REXDECK_CONFIG="$OUT/none.json" "$me" --open-beside b2 "$url" --focus=false)
  [ "$got" = "split|-b|b2|--split=right|--ratio|45|--focus=false|--env|REXDECK_FROM=b2|--env|REXDECK_SIZE=45|--env|REXDECK_CONFIG=$OUT/none.json|--|$me|$url|" ]; is webpane-open-default $? "$got"
  ! PATH="$OUT/argv:$PATH" "$me" --open-beside b2 file:///etc/hosts >/dev/null 2>&1; is webpane-open-refuses $?
else echo "skip  webpane-open-beside (webpane/build.sh hasn't been run)"; fi
node test/changes.ts || fail=1 # what git says has changed: a line of its own for each case
# Selecting with the mouse. The clipboard above starts at clip.1 again for each run here. Where a text is on the screen comes
# from a capture taken before: the same page at the same size. A press, a drag and a release are one step.
if node test/selection.ts >/dev/null 2>&1; then echo "ok    selection"; else echo "FAIL  selection (node test/selection.ts says why)"; fail=1; fi
at() { node "$OUT/page.mjs" at "$@"; } # capture, text, "end" for its last cell
drag() { printf '\\033[<0;%sM\\033[<32;%sM\\033[<32;%sM\\033[<0;%sm' "$1" "$2" "$3" "$3"; } # from, over, to: a printf format
click() { printf '\\033[<0;%sM\\033[<0;%sm' "$1" "$1"; }
C0="$OUT/brief120.0.all"; first=$(at "$C0" "Search index rebuild │"); rm -f "$OUT"/clip.*
word=$(at "$C0" "overnight")
page select120 120 110 "$B" "$(drag "$first" "$(at "$C0" "Crawler limits  ")" "$(at "$C0" "read the two open questions" end)")" "$(click "$first")" n '' "$(click "$word")$(click "$word")" "$(click "$word")$(click "$word")$(click "$word")"
node "$OUT/page.mjs" rows "$C0" "Search index rebuild │" 3 > "$OUT/rows.want"; printf '%s' "$(cat "$OUT/rows.want")" > "$OUT/rows.want"
same files-drag-copies "$OUT/clip.1" "$OUT/rows.want"
[ "$(wc -l < "$OUT/rows.want" | tr -d ' ')" = 2 ] && ! grep -q '^ ' "$OUT/clip.1"; is files-drag-no-margin $? "$(cat "$OUT/clip.1")"
onscreen "$OUT/select120.1.all" "copied 3 lines"; is files-drag-says $?
onscreen "$OUT/select120.1.all" "a whole page · c copy the file" && onscreen "$OUT/select120.1.all" "esc deselects"; is files-drag-hint $?
[ "$(node "$OUT/page.mjs" reversed "$OUT/select120.1.all" | wc -l | tr -d ' ')" = 3 ]; is files-drag-drawn $? "$(node "$OUT/page.mjs" reversed "$OUT/select120.1.all")"
[ -z "$(node "$OUT/page.mjs" reversed "$OUT/select120.2.all")" ]; is files-click-clears $?
# tui's drags need 1003; 1000, which it doesn't send with it, has to come first: the last one a terminal gets counts.
modes=$(grep -aoE '\[\?100[03]h' "$OUT/select120.0.raw" | tr -d '\n'); [ "$modes" = "[?1000h[?1003h" ]; is files-mouse-drags $? "$modes"
# n on a page that fits: the footer says where it is, and the heading's row is in the accent colour for two seconds.
onscreen "$OUT/select120.3.all" "heading 1 of 5: Morning brief for the search team"; is files-heading-says $?
grep -aq '48;2;124;196;255' "$OUT/select120.3.raw"; is files-heading-lit $?
node "$OUT/page.mjs" styles "$OUT/select120.4.all" "Morning brief for" 2>&1 | grep -q 'Morning brief for": .*38;2;124;196;255'; is files-heading-lit-ends $?
printf overnight | cmp -s - "$OUT/clip.2"; is files-double-click $? "$(cat "$OUT/clip.2")"
grep '^The index was' "$B" | tr -d '*`\n' | cmp -s - "$OUT/clip.4"; is files-triple-click $? "$(cat "$OUT/clip.4")"
# A line of code that takes several rows at 54 columns: the clipboard gets it as it is in the file, the terminal's too.
C0="$OUT/brief54.0.all"; rm -f "$OUT"/clip.*
page select54 54 130 "$B" "$(drag "$(at "$C0" "rsync --archive")" "$(at "$C0" "↪ ")" "$(at "$C0" "live/" end)")"
grep '^rsync' "$B" | tr -d '\n' > "$OUT/line.want"
same files-drag-wrapped-code "$OUT/clip.1" "$OUT/line.want"
[ "$(node "$OUT/page.mjs" rows "$C0" "rsync --archive" 9 | grep -c '↪')" -ge 2 ] && ! grep -q '↪' "$OUT/clip.1"; is files-drag-no-wrap-mark $?
has files-drag-osc52 select54.1.raw "$(printf '\033]52;')"
looks files-drag-osc52-text osc52 "$OUT/select54.1.raw" "$OUT/line.want"
# a, on a screen wide enough that no line is cut: as many lines as the page has rows, and what is on them.
rm -f "$OUT"/clip.*
page select300 300 110 "$B" a '\033' c
looks files-select-all whole "$OUT/select300.0.all" "$OUT/clip.1"
onscreen "$OUT/select300.1.all" "copied $(($(wc -l < "$OUT/clip.1") + 1)) lines"; is files-select-all-says $?
[ -n "$(node "$OUT/page.mjs" reversed "$OUT/select300.1.all")" ] && [ -z "$(node "$OUT/page.mjs" reversed "$OUT/select300.2.all")" ]; is files-esc-clears $?
same files-copy-source "$OUT/clip.2" "$B"; looks files-copy-osc52 osc52 "$OUT/select300.3.raw" "$B"
# On a screen the page doesn't fit on: the wheel moves the selection with its text; a drag held under the page scrolls it.
page select30 120 30 "$B" "$(drag "$(at "$OUT/brief120.0.all" "What needs you")" "$(at "$OUT/brief120.0.all" "Pricing page")" "$(at "$OUT/brief120.0.all" "Crawler limits: the")")" "\033[<65;$(at "$OUT/brief120.0.all" "What needs you")M" "\033[<0;$(at "$OUT/brief120.0.all" "Pricing page")M\033[<32;60;30M" "\033[<0;60;30m"
looks files-wheel-keeps-selection scrolled "$OUT/select30.1.all" "$OUT/select30.2.all" 3
! onscreen "$OUT/select30.2.all" "/srv/projects/search-index/scripts" && onscreen "$OUT/select30.3.all" "Auto-flushed by"; is files-drag-scrolls $?
# Editing in the reader's place, on copies of a Python file, with no editor in the environment.
unset EDITOR VISUAL
PY=test/fixtures/code/sample.py; mkdir -p "$OUT/edit"; cp test/fixtures/docs/plan.md "$OUT/edit/other.md"
fresh() { cp "$PY" "$OUT/edit/sample.py"; }
asks="not saved: s save · d discard · esc keep editing"
# e, a word, ctrl+s: on disk. esc: the reader shows it. Then e, shift+end, ctrl+c: the line is on both clipboards.
fresh; rm -f "$OUT"/clip.*; page edit 100 30 "$OUT/edit/sample.py" e 'word ' '\023' '\033' 'e\033[1;2F\003'
onscreen "$OUT/edit.1.all" "editing sample.py" && onscreen "$OUT/edit.1.all" "ctrl+s save · esc close" && onscreen "$OUT/edit.1.all" "line 1, column 1" && onscreen "$OUT/edit.1.all" "● sample.py"; is files-edit-opens $?
onscreen "$OUT/edit.2.all" "line 1, column 6 · modified" && onscreen "$OUT/edit.3.all" "saved · line 1, column 6"; is files-edit-says $?
{ printf 'word '; cat "$PY"; } > "$OUT/edit.want"; same files-edit-saves "$OUT/edit/sample.py" "$OUT/edit.want"
onscreen "$OUT/edit.4.all" " 1  word #!/usr/bin/env python3" && ! onscreen "$OUT/edit.4.all" "editing sample.py"; is files-edit-reader $?
printf 'word #!/usr/bin/env python3' > "$OUT/copy.want"; same files-edit-copies "$OUT/clip.1" "$OUT/copy.want"
looks files-edit-copy-osc52 osc52 "$OUT/edit.5.raw" "$OUT/copy.want"
# A q in the text is a letter. From the tree (shift+tab) it closes the view, and asks first; so does a click on another file.
fresh; other=$(at "$OUT/edit.0.all" "other.md")
page leave 100 30 "$OUT/edit/sample.py" e 'quick ' '\033[Zq' '\033' "$(click "$other")" '\033' '\033[Zq' d
onscreen "$OUT/leave.2.all" "quick #!/usr/bin/env python3" && ! onscreen "$OUT/leave.2.all" "$asks"; is files-edit-q-types $?
onscreen "$OUT/leave.3.all" "$asks" && onscreen "$OUT/leave.7.all" "$asks"; is files-edit-q-asks $?
onscreen "$OUT/leave.4.all" "quick #!/usr/bin/env python3" && ! onscreen "$OUT/leave.4.all" "$asks" && ! grep -qF "[?1049l" "$OUT/leave.7.all"; is files-edit-esc-stays $?
onscreen "$OUT/leave.5.all" "$asks" && onscreen "$OUT/leave.6.all" "editing sample.py"; is files-edit-other-asks $?
has files-edit-discard-closes leave.8.raw "[?1049l"
same files-edit-discard "$OUT/edit/sample.py" "$PY"
# s in that question saves and then opens the other file; b goes back to the one that was edited.
fresh; page after 100 30 "$OUT/edit/sample.py" e 'word ' "$(click "$other")" s b
same files-edit-save-and-go "$OUT/edit/sample.py" "$OUT/edit.want"
onscreen "$OUT/after.4.all" "Quarterly plan" && onscreen "$OUT/after.5.all" "word #!/usr/bin/env python3"; is files-edit-goes-on $?
# Four rows of text: the end of the file is lines 20 to 23, for the reader and then for the editor.
fresh; page line20 100 7 "$OUT/edit/sample.py" G e '\033'
onscreen "$OUT/line20.1.all" "20          match cents:" && ! onscreen "$OUT/line20.1.all" "query = "; is files-edit-line-before $?
onscreen "$OUT/line20.2.all" "20          match cents:" && onscreen "$OUT/line20.2.all" "line 20, column 1" && ! onscreen "$OUT/line20.2.all" "#!/usr/bin/env"; is files-edit-line $?
onscreen "$OUT/line20.3.all" "20          match cents:" && ! onscreen "$OUT/line20.3.all" "editing"; is files-edit-line-back $?
# Someone else writes the file while it is edited: ctrl+s asks, and r takes theirs.
fresh; (sleep 8; echo "theirs = 1" > "$OUT/edit/sample.py") &
page conflict 100 30 "$OUT/edit/sample.py" e 'word ' '' '' '\023' r
onscreen "$OUT/conflict.5.all" "the file changed on disk: o overwrite · r reload, your edits go ·" && onscreen "$OUT/conflict.5.all" "esc keep editing"; is files-edit-conflict $?
onscreen "$OUT/conflict.6.all" "1  theirs = 1" && [ "$(cat "$OUT/edit/sample.py")" = "theirs = 1" ]; is files-edit-reload $?
# files.editor: e runs it in a new pane, E edits here. This stand-in for rex runs what the new pane would.
printf '#!/bin/sh\nwhile [ $# -gt 0 ] && [ "$1" != -- ]; do shift; done; shift; exec "$@"\n' > "$OUT/rexpane"
printf '#!/bin/sh\nprintf "%%s|" "$@" >> "%s"\n' "$OUT/editor.log" > "$OUT/my editor"
chmod +x "$OUT/rexpane" "$OUT/my editor"; : > "$OUT/editor.log"
printf '{ "files": { "editor": "\\"%s\\" --wait {file}" } }' "$OUT/my editor" > "$OUT/editor.json"
fresh; : > "$OUT/own.raw"
{ sleep 4; printf e; sleep 3; cp "$OUT/own.raw" "$OUT/own.1.all"; cp "$OUT/editor.log" "$OUT/editor.1"; printf E; sleep 2; cp "$OUT/own.raw" "$OUT/own.2.all"; } |
  HOME="$D/home" REXDECK_CONFIG="$OUT/editor.json" REX_BIN="$OUT/rexpane" REX_BLOCK=b1 COLORTERM=truecolor script -q -t 0 "$OUT/own.raw" sh -c "stty cols 100 rows 30; exec node src/cli.ts files '$OUT/edit/sample.py' --smoke-$$" >/dev/null 2>&1 &
pid=$!; sleep 11; pkill -f -- "--smoke-$$" 2>/dev/null; kill $pid 2>/dev/null; wait $pid 2>/dev/null
[ "$(cat "$OUT/editor.1")" = "--wait|$OUT/edit/sample.py|" ] && ! onscreen "$OUT/own.1.all" "editing"; is files-edit-own-editor $? "$(cat "$OUT/editor.1")"
onscreen "$OUT/own.2.all" "editing sample.py" && cmp -s "$OUT/editor.log" "$OUT/editor.1"; is files-edit-E $?
# $EDITOR alone leaves e to the editor here, and a file that one can't take says why.
printf 'caf\351\n' > "$OUT/edit/latin.txt"
EDITOR="$OUT/my editor"; export EDITOR; page refused 100 30 "$OUT/edit/latin.txt" e; unset EDITOR
onscreen "$OUT/refused.1.all" "This file isn't UTF-8, so saving it here would damage it." && cmp -s "$OUT/editor.log" "$OUT/editor.1"; is files-edit-refused $?
# Browsing a project: the view started in one of its folders, without a path. Its home folder is $W/home, so - has a place to stop.
mkdir -p "$OUT/w/home/code/shop/docs/api" "$OUT/w/home/code/shop/src/lib" "$OUT/w/home/code/other"; W=$(cd "$OUT/w" && pwd -P); SHOP="$W/home/code/shop"; REPO=$PWD
git init -q "$SHOP"; echo '{}' > "$OUT/walk.json"
printf '# Shop\n\nThe front page.\n' > "$SHOP/README.md"; printf '# Guide\n\nWhere to start.\n' > "$SHOP/docs/guide.md"
printf '# Orders\n\nHow an order is placed.\n' > "$SHOP/docs/api/orders.md"; printf '# Returns\n\nHow a parcel comes back.\n' > "$SHOP/docs/api/returns.md"
echo 'export const cart = []' > "$SHOP/src/cart.ts"; echo 'export const cents = 100' > "$SHOP/src/lib/money.ts"; printf '# Notes\n\nBeside the project.\n' > "$W/home/code/notes.md"
walk() { # name, columns, folder, keys of step 1… As page(). The step "curl" asks for the address opened last: its status goes to <name>.status, a line each time
  name=$1 cols=$2 dir=$3; shift 3; : > "$OUT/$name.at"; : > "$OUT/rex.log"
  { sleep 4; for k in "$@" q; do wc -c < "$OUT/$name.raw" >> "$OUT/$name.at"
      if [ "$k" = curl ]; then url=$(grep -o 'http://[^|]*' "$OUT/rex.log" | tail -n 1); echo "$(curl -s -m 5 -o "$OUT/$name.html" -w '%{http_code}' "$url") $url" >> "$OUT/$name.status"; else printf "$k"; fi; sleep 2; done; } |
    (cd "$dir" && exec env -u REXDECK_FROM PATH="$OUT/bin:$PATH" HOME="$W/home" REXDECK_CONFIG="$OUT/walk.json" REX_BIN="$OUT/rex" COLORTERM=truecolor script -q -t 0 "$OUT/$name.raw" sh -c "stty cols $cols rows 30; exec node '$REPO/src/cli.ts' files --smoke-$$") >/dev/null 2>&1 &
  pid=$!; sleep $(($# * 2 + 7)); pkill -f -- "--smoke-$$" 2>/dev/null; kill $pid 2>/dev/null; wait $pid 2>/dev/null
  n=0; for to in $(cat "$OUT/$name.at"); do head -c "$to" "$OUT/$name.raw" > "$OUT/$name.$n.all"; n=$((n + 1)); done
}
shows() { node "$OUT/page.mjs" "$2" "$OUT/$3" > "$OUT/shows.got" 2>&1; cat > "$OUT/shows.want"; cmp -s "$OUT/shows.got" "$OUT/shows.want"; is "$1" $? "$(cat "$OUT/shows.got")"; } # name, a part of page.mjs, capture; what it must print is the input
footer() { node "$OUT/page.mjs" footer "$OUT/$1"; }
walk walk140 140 "$SHOP/docs/api" '\033[B' '\r' JJ - . '\033[1;2B' '\055----' '~' z Z
shows files-project-tree tree walk140.0.all <<'END'
 ▾ shop
   ▾ docs
     ▾ api
         orders.md
         returns.md
       guide.md
   ▸ src
     README.md
END
echo "▾ api" | shows files-project-cursor cursor walk140.0.all
onscreen "$OUT/walk140.1.all" "How an order is placed." && footer walk140.1.all | grep -q '^↑↓ move · ⏎ open' && [ "$(node "$OUT/page.mjs" cursor "$OUT/walk140.1.all")" = "● orders.md" ]; is files-arrow-shows $? "$(footer walk140.1.all)"
footer walk140.2.all | grep -q '^↑↓ scroll'; is files-enter-reader $? "$(footer walk140.2.all)"
onscreen "$OUT/walk140.3.all" "Where to start." && footer walk140.3.all | grep -q '^↑↓ scroll.* 3 of 4 · guide.md$'; is files-next-file $? "$(footer walk140.3.all)"
shows files-folder-above tree walk140.4.all <<'END'
 ▾ code
   ▸ other
   ▾ shop
     ▾ docs
       ▾ api
           orders.md
           returns.md
       ● guide.md
     ▸ src
       README.md
     notes.md
END
echo "▾ shop" | shows files-folder-above-cursor cursor walk140.4.all
onscreen "$OUT/walk140.4.all" "FILES  ~/code › shop/docs/guide.md"; is files-header-root $?
shows files-folder-back-in tree walk140.5.all <<'END'
 ▾ shop
   ▾ docs
     ▾ api
         orders.md
         returns.md
     ● guide.md
   ▸ src
     README.md
END
footer walk140.6.all | grep -q ' 1 of 4 · orders.md$'; is files-shift-down $? "$(footer walk140.6.all)"
onscreen "$OUT/walk140.7.all" "the tree doesn't go higher than $W" && node "$OUT/page.mjs" tree "$OUT/walk140.7.all" | head -n 1 | grep -qx ' ▾ w'; is files-folder-above-ends $? "$(footer walk140.7.all)"
node "$OUT/page.mjs" tree "$OUT/walk140.8.all" | head -n 1 | grep -qx ' ▾ home'; is files-home $?
echo " ▸ home" | shows files-close-all tree walk140.9.all
node "$OUT/page.mjs" cursor "$OUT/walk140.10.all" | grep -qx '● orders.md'; is files-open-chain $?
# Where only one side shows: moving opens nothing, and the footer starts with what w brings.
walk walk80 80 "$SHOP/docs/api" '\033[B' '\r' w
footer walk80.1.all | grep -q '^w page · ' && onscreen "$OUT/walk80.1.all" "FILES  1/2 ~/code/shop" && ! onscreen "$OUT/walk80.1.all" "How an order"; is files-narrow-list $? "$(footer walk80.1.all)"
footer walk80.2.all | grep -q '^w files · ' && onscreen "$OUT/walk80.2.all" "FILES  2/2 " && onscreen "$OUT/walk80.2.all" "How an order"; is files-narrow-page $? "$(footer walk80.2.all)"
footer walk80.3.all | grep -q '^w page · '; is files-narrow-back $? "$(footer walk80.3.all)"
# Two steps down at once read only the file they end on. The preview then follows the tree up, to a file beside the project.
walk preview-root 140 "$SHOP/docs/api" '\033[B\033[B' o curl - '/notes\r' o curl e 'word ' '\033[ZxK' d
onscreen "$OUT/preview-root.1.all" "How a parcel comes back." && ! grep -qF "How an order" "$OUT/preview-root.1.all"; is files-arrow-rests $?
onscreen "$OUT/preview-root.4.all" "preview restarted"; is files-preview-restarts $? "$(footer preview-root.4.all)"
[ "$(sed 's,^\([0-9]*\) .*/,\1 ,' "$OUT/preview-root.status" | tr '\n' ' ')" = "200 returns.md 200 notes.md " ] && grep -qF "Beside the project." "$OUT/preview-root.html"; is files-preview-follows $? "$(cat "$OUT/preview-root.status")"
[ "$(sed 's,^[0-9]* http://\([^/]*/[^/]*\)/.*,\1,' "$OUT/preview-root.status" | sort -u | wc -l | tr -d ' ')" = 2 ]; is files-preview-new-address $? "$(cat "$OUT/preview-root.status")"
onscreen "$OUT/preview-root.10.all" "$asks" && onscreen "$OUT/preview-root.11.all" "The front page." && grep -qx '# Notes' "$W/home/code/notes.md"; is files-next-asks $? "$(footer preview-root.10.all)"
# From a worktree (.git is a file there) in a hidden folder, with both sides at 60 columns (files.narrow 0): b comes back to
# the file that was read, not to the ones passed over; - keeps the hidden folder in the tree, and its files are served.
X="$SHOP/.claude/worktrees/x"; mkdir -p "$X/notes"; echo "gitdir: elsewhere" > "$X/.git"; for f in a b c; do echo "This is $f." > "$X/notes/$f.md"; done
echo '{ "files": { "narrow": 0 } }' > "$OUT/walk.json"
walk hidden60 60 "$X/notes" '\033[B\r' '\033' '\033[B' '\033[B' b '\055--' o curl
[ "$(node "$OUT/page.mjs" tree "$OUT/hidden60.0.all" | head -n 2 | tr -d '\n')" = " ▾ x   ▾ notes" ] && onscreen "$OUT/hidden60.1.all" "│  This is a."; is files-worktree-root $?
onscreen "$OUT/hidden60.4.all" "This is c." && onscreen "$OUT/hidden60.5.all" "This is a."; is files-back-skips-passed $?
shows files-hidden-folder-stays tree hidden60.6.all <<'END'
 ▾ shop
   ▾ .claude
     ▾ worktrees
       ▾ x
         ▾ notes
           ● a.md
             b.md
             c.md
   ▸ docs
   ▸ src
     README.md
END
echo "▾ .claude" | shows files-hidden-folder-cursor cursor hidden60.6.all
grep -q '^200 .*/a.md$' "$OUT/hidden60.status"; is files-hidden-folder-served $? "$(cat "$OUT/hidden60.status")"
# files.maxSize, in MB: 1 leaves out a file of 2 MB.
mkdir -p "$W/home/code/large"; yes 'a line of plain text' | head -c 2097152 > "$W/home/code/large/two.txt"; echo '{ "files": { "maxSize": 1 } }' > "$OUT/walk.json"
walk max140 140 "$W/home/code/large" '\033[B'
onscreen "$OUT/max140.1.all" "two.txt is 2.0 MB. Text over 1 MB isn't shown here" && ! onscreen "$OUT/max140.1.all" "a line of plain text"; is files-max-size $? "$(node "$OUT/page.mjs" screen "$OUT/max140.1.all")"
rm -r "$W/home/code/large"; echo '{}' > "$OUT/walk.json"
# ` goes back to where the tree started before - ~ and . and then to and fro, each place as it was left; the preview follows it once a time.
XDG_STATE_HOME="$OUT/state"; export XDG_STATE_HOME; back='`'
walk places140 140 "$SHOP/docs/api" '\033[B' o - '/notes\r' "$back" "$back" "$back" e 'word ' "\033[Z$back" d
node "$OUT/page.mjs" tree "$OUT/places140.1.all" > "$OUT/places.want"
grep -q '● orders.md' "$OUT/places.want" || echo "no open file in the tree" > "$OUT/places.want"
shows files-back-tree tree places140.5.all < "$OUT/places.want"
onscreen "$OUT/places140.5.all" "How an order is placed."; is files-back-file $?
footer places140.3.all | grep -qF '` back to shop ·' && footer places140.5.all | grep -qF '` back to code ·'; is files-back-says $? "$(footer places140.3.all) / $(footer places140.5.all)"
node "$OUT/page.mjs" tree "$OUT/places140.6.all" | head -n 1 | grep -qx ' ▾ code' && onscreen "$OUT/places140.6.all" "Beside the project."; is files-back-again $? "$(node "$OUT/page.mjs" tree "$OUT/places140.6.all")"
port() { node "$OUT/page.mjs" screen "$OUT/$1" | sed -n 's/.*preview on :\([0-9]*\).*/\1/p'; } # the one in the header
[ -n "$(port places140.5.all)" ] && [ "$(port places140.5.all)" != "$(port places140.4.all)" ] && [ "$(port places140.6.all)" != "$(port places140.5.all)" ] && footer places140.5.all | grep -q 'preview restarted$'; is files-back-preview $? "$(port places140.4.all), $(port places140.5.all), $(port places140.6.all), $(footer places140.5.all)"
onscreen "$OUT/places140.10.all" "$asks" && onscreen "$OUT/places140.11.all" "Beside the project." && ! grep -q word "$SHOP/docs/api/orders.md"; is files-back-asks $? "$(footer places140.10.all)"
# P in a view that is started later, somewhere else: the places of the one before, and Enter opens the project with its file.
walk places-next 140 "$W/home/code/other" P 'j\r'
onscreen "$OUT/places-next.1.all" "PLACES · 2" && onscreen "$OUT/places-next.1.all" "~/code/shop  docs/api/orders.md"; is files-places $? "$(node "$OUT/page.mjs" screen "$OUT/places-next.1.all")"
shows files-places-opens tree places-next.2.all < "$OUT/places.want"
onscreen "$OUT/places-next.2.all" "How an order is placed."; is files-places-file $?
# One that isn't there any more is left out.
mv "$SHOP" "$SHOP-gone"; walk places-gone 140 "$W/home/code/other" P; mv "$SHOP-gone" "$SHOP"
onscreen "$OUT/places-gone.1.all" "PLACES · 1" && ! onscreen "$OUT/places-gone.1.all" "~/code/shop"; is files-places-gone $? "$(node "$OUT/page.mjs" screen "$OUT/places-gone.1.all")"
unset XDG_STATE_HOME
# Following: what is written while the view runs. In a repo that ignores out/, with folders that are closed.
mkdir -p "$OUT/live/p/docs/deep" "$OUT/live/p/shut" "$OUT/live/p/out" "$OUT/live/p/dist"; V=$(cd "$OUT/live" && pwd -P)/p; git init -q "$V"; echo 'out/' > "$V/.gitignore"
printf '# Index\n\nStart here.\n' > "$V/index.md"; for f in docs/deep docs shut out dist; do printf '# Old\n\nFrom before.\n' > "$V/$f/old.md"; done
live() { # name, columns, folder, what follows "files", step 1… A step that starts with ! is a command run in the folder, any other one is keys. After step N the screen is <name>.N.all
  name=$1 cols=$2 dir=$3 args=$4; shift 4; : > "$OUT/$name.at"; : > "$OUT/$name.raw"
  { sleep 4; for k in "$@" q; do wc -c < "$OUT/$name.raw" >> "$OUT/$name.at"
      case "$k" in !*) (cd "$dir" && eval "${k#!}") >/dev/null 2>&1 ;; *) printf "$k" ;; esac; sleep 2; done; } |
    (cd "$dir" && env -u REXDECK_FROM PATH="$OUT/bin:$PATH" HOME="$OUT/live" XDG_STATE_HOME="$OUT/live-state" REXDECK_CONFIG="$OUT/live.json" REX_BIN="$OUT/rex" COLORTERM=truecolor script -q -t 0 "$OUT/$name.raw" sh -c "stty cols $cols rows 30; ${during:-:} & exec node '$REPO/src/cli.ts' files $args --smoke-$$"; : > "$OUT/$name.done") >/dev/null 2>&1 &
  pid=$! n=0; while [ ! -e "$OUT/$name.done" ] && [ $n -lt 90 ]; do sleep 1; n=$((n + 1)); done; pkill -f -- "--smoke-$$" 2>/dev/null; kill $pid 2>/dev/null; wait $pid 2>/dev/null
  from=0 n=0; for to in $(cat "$OUT/$name.at"); do head -c "$to" "$OUT/$name.raw" > "$OUT/$name.$n.all"; tail -c +$((from + 1)) "$OUT/$name.$n.all" > "$OUT/$name.$n.raw"; from=$to n=$((n + 1)); done
}
echo '{}' > "$OUT/live.json"
live follow140 140 "$V" "--follow" \
  "!printf '# Report\n\nThe first report.\n' > docs/deep/report.md" "!{ printf '# Halves\n\nOne half'; sleep 0.2; printf ' and the other.\n'; } > docs/halves.md" b \
  "!printf '# Late\n\nThe late one.\n' > docs/deep/late.md" '\r' e "!sleep 4; printf '# Other\n\nAnother one.\n' > docs/other.md" '\033' '!sleep 4' \
  "!printf '# No\n\nNot this one.\n' > out/no.md" F "!sleep 4; printf '# Quiet\n\nNobody asked.\n' > shut/quiet.md"
onscreen "$OUT/follow140.0.all" " FILES  following " && ! onscreen "$OUT/follow140.0.all" "Start here."; is follow-header $? "$(node "$OUT/page.mjs" screen "$OUT/follow140.0.all" | head -n 1)"
onscreen "$OUT/follow140.1.all" "The first report."; is follow-opens $? "$(node "$OUT/page.mjs" screen "$OUT/follow140.1.all")"
shows follow-opens-tree tree follow140.1.all <<'END'
 ▾ p
   ▸ dist
   ▾ docs
     ▾ deep
         old.md
       ● report.md
       old.md
   ▸ out
   ▸ shut
     index.md
END
echo "● report.md" | shows follow-opens-cursor cursor follow140.1.all
onscreen "$OUT/follow140.2.all" "One half and the other." && [ "$(grep -aoF 'One half' "$OUT/follow140.raw" | wc -l | tr -d ' ')" = "$(grep -aoF 'One half and the other.' "$OUT/follow140.raw" | wc -l | tr -d ' ')" ]; is follow-whole $? "$(grep -ao 'One half[^│]*' "$OUT/follow140.raw" | head -n 3)"
onscreen "$OUT/follow140.3.all" "The first report." && ! onscreen "$OUT/follow140.3.all" "One half"; is follow-back $? "$(node "$OUT/page.mjs" screen "$OUT/follow140.3.all")"
onscreen "$OUT/follow140.4.all" "The first report." && footer follow140.4.all | grep -q ' new: late.md · ⏎ opens$'; is follow-waits-for-keys $? "$(footer follow140.4.all)"
onscreen "$OUT/follow140.5.all" "The late one." && ! footer follow140.5.all | grep -qF 'new:'; is follow-enter $? "$(footer follow140.5.all)"
onscreen "$OUT/follow140.7.all" "editing late.md" && onscreen "$OUT/follow140.7.all" "The late one." && footer follow140.7.all | grep -qF 'new: other.md' && ! footer follow140.7.all | grep -qF '⏎'; is follow-waits-for-editor $? "$(footer follow140.7.all)"
onscreen "$OUT/follow140.8.all" "The late one." && footer follow140.8.all | grep -q ' new: other.md · ⏎ opens$' && onscreen "$OUT/follow140.9.all" "Another one."; is follow-then-opens $? "$(footer follow140.8.all) / $(footer follow140.9.all)"
onscreen "$OUT/follow140.10.all" "Another one." && ! grep -qaF 'no.md' "$OUT/follow140.raw"; is follow-not-ignored $? "$(footer follow140.10.all)"
! onscreen "$OUT/follow140.11.all" " FILES  following " && onscreen "$OUT/follow140.12.all" "Another one." && ! grep -qaE 'quiet|new:|following' "$OUT/follow140.12.raw"; is follow-off $? "$(footer follow140.12.all)"
# From the config, also into out/ (which git ignores) and dist/ (which files.ignore names), not a kind that isn't in the list; then under the folder - goes to.
echo '{ "files": { "follow": true, "followAlso": ["out", "dist"], "ignore": ["dist"] } }' > "$OUT/live.json"
live also140 140 "$V" "" "!printf '# Yes\n\nAlso this one.\n' > out/yes.md" "!printf '# Built\n\nThe built one.\n' > dist/built.md" "!echo 'plain words' > docs/words.txt" - "!sleep 4; printf '# Beside\n\nBeside the project.\n' > ../beside.md"
onscreen "$OUT/also140.1.all" "Also this one."; is follow-also-git-ignored $? "$(node "$OUT/page.mjs" screen "$OUT/also140.1.all")"
onscreen "$OUT/also140.2.all" "The built one." && [ "$(node "$OUT/page.mjs" cursor "$OUT/also140.2.all")" = "● built.md" ]; is follow-also-in-tree $? "$(node "$OUT/page.mjs" tree "$OUT/also140.2.all")"
onscreen "$OUT/also140.3.all" "The built one." && ! footer also140.3.all | grep -qF 'new:'; is follow-types $? "$(footer also140.3.all)"
onscreen "$OUT/also140.5.all" "Beside the project."; is follow-new-root $? "$(node "$OUT/page.mjs" screen "$OUT/also140.5.all")"
# The open file changes: it stays where it is read, and at its end it goes on. In a narrow pane the page comes up. A page that is
# read, not at its top, is left alone for 30 seconds.
echo '{}' > "$OUT/live.json"; { echo '# Log'; n=1; while [ $n -le 90 ]; do echo "- entry $n"; n=$((n + 1)); done; } > "$V/log.md"
live grows140 140 "$V" "--follow log.md" d "!sleep 4; printf '# Read\n\nWorth reading.\n' > docs/read.md" "!sleep 20" b "!echo '- entry 91' >> log.md" G "!echo '- entry 92' >> log.md"
top=$(node "$OUT/page.mjs" rows "$OUT/grows140.1.all" "entry" 1)
onscreen "$OUT/grows140.2.all" "$top" && footer grows140.2.all | grep -q ' new: read.md · ⏎ opens$' && onscreen "$OUT/grows140.3.all" "Worth reading."; is follow-waits-for-reader $? "$(footer grows140.2.all) / $(footer grows140.3.all)"
[ "$(node "$OUT/page.mjs" rows "$OUT/grows140.5.all" "entry" 1)" = "$top" ] && footer grows140.5.all | grep -q ' of 93$'; is follow-keeps-place $? "$top, then $(node "$OUT/page.mjs" rows "$OUT/grows140.5.all" "entry" 1), $(footer grows140.5.all)"
onscreen "$OUT/grows140.7.all" "entry 92"; is follow-end $? "$(footer grows140.7.all)"
live follow80 80 "$V" "--follow" "!printf '# Small\n\nIn a small pane.\n' > docs/small.md"
onscreen "$OUT/follow80.0.all" " FILES  following 1/2 " && onscreen "$OUT/follow80.1.all" " FILES  following 2/2 " && onscreen "$OUT/follow80.1.all" "In a small pane."; is follow-narrow $? "$(node "$OUT/page.mjs" screen "$OUT/follow80.1.all")"
# The checks up to image-resize are of a picture that is opened alone, and count its rows of half blocks: for them the pages show
# theirs as text. What the pages draw has its own checks after that, with the config as it was.
cp "$D/config.json" "$OUT/demo.config"
node -e 'const fs = require("node:fs"), f = process.argv[1], c = JSON.parse(fs.readFileSync(f, "utf8")); c.files = { ...c.files, inlineImages: false }; fs.writeFileSync(f, JSON.stringify(c, null, 2))' "$D/config.json"
# Pictures. Under script no terminal answers the question about graphics, so they are drawn in half blocks.
node test/image.ts || fail=1 # what a file is, how large it is drawn and its pixels: a line of its own for each case
mkdir -p "$OUT/pics" "$OUT/few"; rm -f "$OUT"/clip.*; P=$(cd "$OUT/pics" && pwd -P); cp test/fixtures/images/* "$P/"; NODE=$(command -v node)
printf '# Gallery\n\n![A chart](chart.png) and [the logo](logo.svg)\n\n[![Spinning](spin.gif "round")](https://example.com/)\n\n![Lost](lost.png)\n\n```\n![not one](x.png)\n```\n' > "$P/gallery.md"
shot() { # name, columns, file, keys of step 1… As page(), with the stand-in rex only $only on the view's PATH when that is set, and $during beside it. The step "curl" asks for the address opened last: its status and type go to <name>.type, what came to <name>.got
  name=$1 cols=$2 file=$3; shift 3; : > "$OUT/$name.at"; : > "$OUT/rex.log"
  { sleep 4; for k in "$@" q; do wc -c < "$OUT/$name.raw" >> "$OUT/$name.at"
      if [ "$k" = curl ]; then curl -s -m 5 -o "$OUT/$name.got" -w '%{http_code} %{content_type}' "$(grep -o 'http://[^|]*' "$OUT/rex.log" | tail -n 1)" > "$OUT/$name.type"; else printf "$k"; fi; sleep 2; done; } |
    PATH="$OUT/bin:$PATH" HOME="$D/home" REXDECK_CONFIG="$D/config.json" REX_BIN="$OUT/rex" TERM=xterm-256color COLORTERM=truecolor script -q -t 0 "$OUT/$name.raw" sh -c "stty cols $cols rows 30; ${during:-:} & ${only:+PATH='$only'} exec '$NODE' src/cli.ts files '$P/$file' --smoke-$$" >/dev/null 2>&1 &
  pid=$!; sleep $(($# * 2 + 7)); pkill -f -- "--smoke-$$" 2>/dev/null; kill $pid 2>/dev/null; wait $pid 2>/dev/null
  n=0; for to in $(cat "$OUT/$name.at"); do head -c "$to" "$OUT/$name.raw" > "$OUT/$name.$n.all"; n=$((n + 1)); done
}
blocks() { node "$OUT/page.mjs" screen "$OUT/$1" | grep -cE '▀|▄|█'; } # how many rows of the screen have half blocks (tui draws two of one colour as █)
frame() { node "$OUT/page.mjs" screen "$OUT/$1" | grep -o 'frame [0-9]*/8'; } # which one the caption says
shot png 120 chart.png o curl c e + 0 r 'rJ'
onscreen "$OUT/png.0.all" "chart.png · PNG · 32×20 · 1 KB" && [ "$(blocks png.0.all)" -ge 5 ]; is image-png $? "$(blocks png.0.all) rows of half blocks"
grep -qaF "a=q" "$OUT/png.0.all"; is image-asks-terminal $?
! grep -qaF "a=t" "$OUT/png.raw" && ! node "$OUT/page.mjs" screen "$OUT/png.0.all" | grep -qE 'AAAA|Gi=|a=q|\[[0-9;]+m'; is image-no-garbage $? "$(node "$OUT/page.mjs" screen "$OUT/png.0.all")"
grep -Eqx "open\|http://127\.0\.0\.1:[0-9]+/[A-Za-z0-9_-]{22}/.*/pics/chart\.png\|" "$OUT/rex.log" && [ "$(cat "$OUT/png.type")" = "200 image/png" ]; is image-o-preview $? "$(cat "$OUT/rex.log" "$OUT/png.type")"
same image-o-bytes "$OUT/png.got" test/fixtures/images/chart.png
printf '%s' "$P/chart.png" | cmp -s - "$OUT/clip.1"; is image-copies-path $? "$(cat "$OUT/clip.1")"
onscreen "$OUT/png.4.all" "images aren't edited here"; is image-not-edited $?
onscreen "$OUT/png.5.all" "1 KB · 150%" && ! onscreen "$OUT/png.6.all" "%"; is image-zoom $?
onscreen "$OUT/png.7.all" "pixels     32 × 20" && [ "$(blocks png.7.all)" = 0 ]; is image-details $?
onscreen "$OUT/png.8.all" "Gallery" && onscreen "$OUT/png.8.all" "[image: A chart]" && [ "$(blocks png.8.all)" = 0 ]; is image-leaves-nothing $? "$(blocks png.8.all) rows of half blocks"
# It plays, stops with Space, and goes a frame on and back.
shot gif 120 spin.gif '' ' ' '' . , ' '
a=$(frame gif.0.all) b=$(frame gif.1.all) c=$(frame gif.2.all) d=$(frame gif.3.all) e=$(frame gif.4.all) f=$(frame gif.5.all) g=$(frame gif.6.all)
[ -n "$a" ] && [ "$a" != "$b" ] && onscreen "$OUT/gif.0.all" "spin.gif · GIF · 32×20 · 1 KB · frame "; is image-gif-plays $? "$a, $b"
onscreen "$OUT/gif.2.all" "· paused" && [ "$c" = "$d" ] && ! onscreen "$OUT/gif.6.all" "· paused"; is image-gif-pauses $? "$c, $d"
[ "$d" != "$e" ] && [ "$c" = "$f" ] && [ -n "$g" ]; is image-gif-steps $? "$d, $e, $f"
# A JPEG is read by a converter; where the PATH has none, the caption is all there is.
only="$OUT/few"; shot bare 100 photo.jpg; only=""
onscreen "$OUT/bare.0.all" "photo.jpg · JPEG · 40×24 · 1 KB · o opens it" && onscreen "$OUT/bare.0.all" "showing it here takes sips, magick or" && [ "$(blocks bare.0.all)" = 0 ]; is image-no-converter $? "$(node "$OUT/page.mjs" screen "$OUT/bare.0.all")"
if command -v sips >/dev/null || command -v magick >/dev/null || command -v ffmpeg >/dev/null; then
  shot jpg 100 photo.jpg; onscreen "$OUT/jpg.0.all" "photo.jpg · JPEG · 40×24 · 1 KB" && [ "$(blocks jpg.0.all)" -ge 5 ]; is image-converter $? "$(blocks jpg.0.all) rows of half blocks"
else echo "skip  image-converter (no sips, magick or ffmpeg)"; fi
shot svg 100 logo.svg r; onscreen "$OUT/svg.0.all" "logo.svg · SVG · 48×32 · 1 KB · o opens it" && onscreen "$OUT/svg.0.all" '<circle cx="12"' && onscreen "$OUT/svg.1.all" "pixels     48 × 32"; is image-svg $?
# i on a page: its images, also one inside a link, but no link and no code; then the picture, and b back to the page.
shot list 120 gallery.md i '\r' b
onscreen "$OUT/list.1.all" "IMAGES · 3" && onscreen "$OUT/list.1.all" "Spinning" && onscreen "$OUT/list.1.all" "lost.png · not there" && ! onscreen "$OUT/list.1.all" "the logo"; is image-list $? "$(node "$OUT/page.mjs" screen "$OUT/list.1.all")"
onscreen "$OUT/list.2.all" "chart.png · PNG" && [ "$(blocks list.2.all)" -ge 5 ] && onscreen "$OUT/list.3.all" "Gallery" && [ "$(blocks list.3.all)" = 0 ]; is image-list-opens $?
node "$OUT/page.mjs" tree "$OUT/list.0.all" | grep -q '▦ chart.png' && ! node "$OUT/page.mjs" tree "$OUT/list.0.all" | grep -q '▦ gallery'; is image-tree-mark $? "$(node "$OUT/page.mjs" tree "$OUT/list.0.all")"
# In a pane that gets smaller it is drawn again, to fit: nine rows are left between the header and the footer, seven of them for it.
during="(sleep 5; stty cols 100 rows 12 </dev/tty)"; shot small 120 chart.png ''; during=""
[ "$(blocks small.0.all)" = 10 ] && [ "$(blocks small.1.all)" = 7 ] && onscreen "$OUT/small.1.all" "chart.png · PNG · 32×20"; is image-resize $? "$(blocks small.0.all) rows, then $(blocks small.1.all)"
cp "$OUT/demo.config" "$D/config.json"
# Pictures in a page: each over its text, between what stands before and after it. The fixtures are 32 by 20 pixels: 32 columns, and 10 rows of half blocks.
mkdir -p "$OUT/inline/sub"; N=$(cd "$OUT/inline" && pwd -P); cp test/fixtures/images/* "$N/"; cp test/fixtures/images/chart.png "$N/sub/in the sub.png"
{ printf '# Shots\n\nBefore it.\n![A bar chart](chart.png "title")\nAfter it.\n\n- [![Spinning](spin.gif)](https://example.com/)\n\n![[sub/in the sub.png]]\n\n'; printf '![Far away](https://example.com/far.png)\n\n![Lost](lost.png) ![Drawn](logo.svg)\n\nWords and ![a small one](chart.png) in a line.\n\n'
  n=1; while [ $n -le 40 ]; do echo "- line $n"; n=$((n + 1)); done; } > "$N/shots.md"; printf '# Plain\n\nNo picture.\n' > "$N/zplain.md"
part() { node "$OUT/page.mjs" screen "$OUT/$1" | sed 's/^[^│]*│//' | tail -n +3 | sed '$d'; } # the page side of a capture, without header and footer
outside() { node "$OUT/page.mjs" screen "$OUT/$1" | sed -n '1,2p;$p' | grep -cE '▀|▄|█'; } # how many of the header's two rows and the footer have half blocks
echo '{}' > "$OUT/live.json"; rm -f "$OUT"/clip.*
live inline120 120 "$N" "shots.md" jjjjjjjjj '' d g i '\033' '/zplain\r' b r r "!rm chart.png"
part inline120.0.all > "$OUT/inline.0"; part inline120.1.all > "$OUT/inline.1"
awk '/Before it/ { a = NR } /[▀▄█]/ && !p { p = NR } /^  A bar chart$/ { c = NR } /After it/ { b = NR } END { exit !(a && a < p && c == p + 10 && c < b) }' "$OUT/inline.0"; is inline-between $? "$(cat "$OUT/inline.0")"
grep -qE '^  • [▀▄█]{32}$' "$OUT/inline.0" && grep -qx '    Spinning' "$OUT/inline.1" && part inline120.3.all | grep -qx '  in the sub.png'; is inline-in-link-and-list $? "$(cat "$OUT/inline.1")"
# Nine rows down, the first five of the picture are gone: what is left is its last five, from the page's first row on, and nothing of it over that.
sed -n '10,14p' "$OUT/inline.0" > "$OUT/inline.want"; [ "$(grep -cE '[▀▄█]' "$OUT/inline.want")" = 5 ] && sed -n '1,5p' "$OUT/inline.1" | cmp -s - "$OUT/inline.want" && [ "$(sed -n 6p "$OUT/inline.1")" = "  A bar chart" ] && [ "$(outside inline120.0.all) $(outside inline120.1.all) $(outside inline120.3.all)" = "0 0 0" ]; is inline-cropped $? "$(node "$OUT/page.mjs" screen "$OUT/inline120.1.all")"
! grep -qE '▀|▄|█' "$OUT/inline120.2.raw"; is inline-gif-still $?
# The first frame has a box where the picture comes, and the text under it doesn't move: it is sent once.
grep -qaF 'loading…' "$OUT/inline120.0.all" && ! onscreen "$OUT/inline120.0.all" 'loading…' && [ "$(grep -aoF 'A bar chart' "$OUT/inline120.0.all" | wc -l | tr -d ' ')" = 1 ]; is inline-placeholder $?
onscreen "$OUT/inline120.3.all" "[image: Far away] (remote image, o opens the page)"; is inline-remote $? "$(part inline120.3.all)"
onscreen "$OUT/inline120.3.all" "[image: Lost] (not there) [image: Drawn] (an SVG, o opens the page)" && onscreen "$OUT/inline120.3.all" "Words and [image: a small one] in a line."; is inline-as-text $? "$(part inline120.3.all)"
[ "$(blocks inline120.5.all)" = 0 ] && onscreen "$OUT/inline120.5.all" "IMAGES · " && part inline120.6.all | cmp -s - "$OUT/inline.0"; is inline-under-list $? "$(blocks inline120.5.all) rows of half blocks"
onscreen "$OUT/inline120.7.all" "No picture." && [ "$(blocks inline120.7.all)" = 0 ] && part inline120.8.all | cmp -s - "$OUT/inline.0"; is inline-leaves-nothing $? "$(blocks inline120.7.all) rows of half blocks"
[ "$(blocks inline120.9.all)" = 0 ] && onscreen "$OUT/inline120.9.all" '![A bar chart](chart.png "title")' && part inline120.10.all | cmp -s - "$OUT/inline.0"; is inline-raw $?
onscreen "$OUT/inline120.11.all" "[image: A bar chart] (not there)"; is inline-file-gone $? "$(part inline120.11.all)"
cp test/fixtures/images/chart.png "$N/"
# A drag over a picture, and one that starts inside it: its text is what is copied, once.
G="$OUT/inline120.0.all"; under=$(at "$G" "A bar chart"); mid="$((${under%;*} + 3));$((${under#*;} - 4))"; end=$(at "$G" "After it." end)
live inline-drag 120 "$N" "shots.md" "$(drag "$(at "$G" "Before it.")" "$mid" "$end")" "$(drag "$mid" "$under" "$end")"
printf 'Before it.\n\nA bar chart\n\nAfter it.' | cmp -s - "$OUT/clip.1" && printf 'A bar chart\n\nAfter it.' | cmp -s - "$OUT/clip.2"; is inline-drag $? "$(cat "$OUT/clip.1" "$OUT/clip.2")"
[ "$(blocks inline-drag.1.all)" = "$(blocks inline120.0.all)" ]; is inline-drag-draws $? "$(blocks inline-drag.1.all) rows of half blocks"
# From the page to one of its pictures and back: that one alone, with its line of facts, and then the page as it was.
live inline-opens 120 "$N" "shots.md" i '\r' b
onscreen "$OUT/inline-opens.2.all" "chart.png · PNG · 32×20" && [ "$(blocks inline-opens.2.all)" = 10 ] && part inline-opens.3.all | cmp -s - "$OUT/inline.0"; is inline-opens-and-back $? "$(node "$OUT/page.mjs" screen "$OUT/inline-opens.3.all")"
# In a pane that gets lower and narrower, 40% of its height is left; files.inlineImages.maxRows is another limit, and false leaves the text.
during="(sleep 5; stty cols 70 rows 16 </dev/tty)"; live inline-small 120 "$N" "shots.md" ''; during=""
rows1() { node "$OUT/page.mjs" screen "$OUT/$1" | awk '/[▀▄█]/ { n++ } /A bar chart/ { print n + 0; exit }'; } # the rows of the first picture
[ "$(rows1 inline-small.0.all)" = 10 ] && [ "$(rows1 inline-small.1.all)" = 5 ]; is inline-resize $? "$(rows1 inline-small.0.all) rows, then $(rows1 inline-small.1.all)"
echo '{ "files": { "inlineImages": { "maxRows": 4 } } }' > "$OUT/live.json"; live inline-rows 120 "$N" "shots.md"
[ "$(rows1 inline-rows.0.all)" = 4 ]; is inline-max-rows $? "$(rows1 inline-rows.0.all)"
echo '{ "files": { "inlineImages": false } }' > "$OUT/live.json"; live inline-off 120 "$N" "shots.md"
[ "$(blocks inline-off.0.all)" = 0 ] && onscreen "$OUT/inline-off.0.all" "Before it. [image: A bar chart] After it." && onscreen "$OUT/inline-off.0.all" "[image: Far away]" && ! onscreen "$OUT/inline-off.0.all" "remote image"; is inline-off $? "$(part inline-off.0.all)"
# Followed from a page to a picture and back to that page, which changed meanwhile: it isn't the one from before.
echo '{}' > "$OUT/live.json"; live again120 120 "$N" "--follow" "!printf '# One\n\nThe first text.\n' > run.md" "!cp spin.gif sub/new.gif" "!printf '# Two\n\nThe second text.\n' > run.md" "!printf '# Three\n\n![Not here yet](sub/late.png)\n' > run.md" "!cp chart.png sub/late.png"
onscreen "$OUT/again120.1.all" "The first text." && onscreen "$OUT/again120.2.all" "new.gif · GIF" && onscreen "$OUT/again120.3.all" "The second text."; is follow-picture-and-back $? "$(node "$OUT/page.mjs" screen "$OUT/again120.3.all")"
# A picture of the open page that is written comes into the page, which stays.
onscreen "$OUT/again120.4.all" "[image: Not here yet] (not there)" && onscreen "$OUT/again120.5.all" "Three" && [ "$(blocks again120.5.all)" = 10 ] && ! onscreen "$OUT/again120.5.all" "late.png · PNG"; is follow-picture-in-page $? "$(node "$OUT/page.mjs" screen "$OUT/again120.5.all")"
# Finding, and what changed, in a project with a commit. Its git asks nobody's config, neither here nor in the view.
GIT_CONFIG_GLOBAL=/dev/null; export GIT_CONFIG_GLOBAL; echo '{}' > "$OUT/live.json"
mkdir -p "$OUT/git/shop/docs/deep" "$OUT/git/shop/src" "$OUT/git/shop/out" "$OUT/git/plain"; Q=$(cd "$OUT/git" && pwd -P)/shop
code() { n=$1; while [ $n -le "$2" ]; do echo "const line$n = $n"; n=$((n + 1)); done; } # from, to
printf '# Shop\n\nThe front page.\n' > "$Q/README.md"; printf '# Gone\n\nSoon removed.\n' > "$Q/gone.md"; echo 'out/' > "$Q/.gitignore"; cp "$Q/README.md" "$OUT/git/plain/"
{ printf -- '---\nowner: harbour team\n---\n# Guide\n\nThe harbour opens at six, and its **gate**house at ten.\n\n| Place | Berths |\n|---|---|\n| North | 4 |\n| Harbour east | 12 |\n\n'; n=1; while [ $n -le 40 ]; do echo "- filler $n"; n=$((n + 1)); done; printf '\nA berth further down.\n'; } > "$Q/docs/guide.md"
printf '# Plan\n\nWords first.\n\nOne harbour, three folders down.\n' > "$Q/docs/deep/plan.md"; printf '# Built\n\nA harbour in a folder that git ignores.\n' > "$Q/out/built.md"
code 1 60 > "$Q/src/cart.ts"; { code 1 30; printf '%s!\n' aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa; } > "$Q/src/slow.txt"
git init -q "$Q"; (cd "$Q" && git config user.name smoke && git config user.email smoke@example.com && git add -A && git commit -qm first)
# The marked cells of a capture, a line for each piece: its row, "now" for the current match, and its text. It is page.mjs with another end.
sed '/^checks\[check\]/,$d' "$OUT/page.mjs" > "$OUT/marks.mjs"; cat >> "$OUT/marks.mjs" <<'END'
replay(check).forEach((row, y) => {
  const how = (c) => (c?.s.includes("48;2;255;207;112") ? "now " : c?.s.includes("48;2;84;70;26") ? "" : undefined)
  for (let x = 0; x < row.length; x++) if (how(row[x]) !== undefined && how(row[x - 1]) !== how(row[x])) {
    let end = x
    while (how(row[end]) === how(row[x])) end++
    console.log(`${y + 1} ${how(row[x])}${row.slice(x, end).map((c) => c.c).join("").trimEnd()}`)
  }
})
END
marks() { node "$OUT/marks.mjs" "$OUT/$1"; }
rowof() { node "$OUT/page.mjs" screen "$OUT/$1" | grep -nF -- "$2" | head -n 1 | cut -d : -f 1; } # capture, text: which row of the screen it is on
# In a page: its matches are marked while the query is typed, Enter goes on and round, esc ends it. In a table the match's own row is marked.
live find140 140 "$Q" "docs/guide.md" '\006berth' '\r' '\r' '\033' '\006east' '\033' '\006\033r[*]{2}g' '\033' '\006harbour\t' n N '\033' '\006\033r(' '\033' g
footer find140.1.all | grep -q '^find: berth.* 1 of 2$' && [ "$(marks find140.1.all)" = "$(rowof find140.1.all "Place") now Berth" ]; is find-types $? "$(footer find140.1.all) / $(marks find140.1.all)"
footer find140.2.all | grep -q ' 2 of 2$' && [ "$(marks find140.2.all)" = "$(rowof find140.2.all "A berth further down.") now berth" ] && ! onscreen "$OUT/find140.1.all" "A berth further down."; is find-enter-scrolls $? "$(footer find140.2.all) / $(marks find140.2.all)"
footer find140.3.all | grep -q ' 1 of 2$' && [ "$(marks find140.3.all)" = "$(rowof find140.3.all "Place") now Berth" ]; is find-wraps $? "$(footer find140.3.all)"
[ -z "$(marks find140.4.all)" ] && footer find140.4.all | grep -q '^↑↓ scroll' && ! footer find140.4.all | grep -q ' of 2'; is find-esc-clears $? "$(footer find140.4.all) / $(marks find140.4.all)"
[ "$(marks find140.5.all)" = "$(rowof find140.5.all "Harbour east") now east" ] && footer find140.5.all | grep -q ' 1 of 1$'; is find-table-row $? "$(marks find140.5.all)"
marks find140.7.all | grep -q "^$(rowof find140.7.all "gatehouse") now The harbour opens at six, and its gatehouse at ten.$"; is find-not-as-written $? "$(marks find140.7.all)"
[ "$(marks find140.9.all | cut -d ' ' -f 2-)" = "now harbour
harbour
Harbour" ] && footer find140.9.all | grep -q '“harbour” 1 of 3$'; is find-frontmatter $? "$(marks find140.9.all) / $(footer find140.9.all)"
footer find140.10.all | grep -q ' 2 of 3$' && footer find140.11.all | grep -q ' 1 of 3$'; is find-n-N $? "$(footer find140.10.all) / $(footer find140.11.all)"
footer find140.13.all | grep -q 'regular expression.*bad pattern: Unterminated group$' && footer find140.14.all | grep -q '^↑↓ scroll'; is find-bad-pattern $? "$(footer find140.13.all) / $(footer find140.14.all)"
# A pattern that never ends is stopped, and the view answers meanwhile. In code, in the editor, and in a file over 2 MB.
{ printf 'first\n'; yes 'a line of plain text' | head -c 3145728; printf '\n\tthe needle\n'; } > "$OUT/git/plain/big.txt"
live find-slow 140 "$Q" "src/slow.txt" '\006\033r(a+)+$' '\033' '\006line2\t' '!sleep 1' e '\006line17' '\r' '\t' '\033'
live find-stops 140 "$Q" "src/slow.txt" '\006\033r(a+)+$' '!sleep 2' '\033' G; live find-large 140 "$OUT/git/plain" "big.txt" '\006needle' '!sleep 1' '\033' # a prompt that is open takes the q at the end
footer find-slow.1.all | grep -qE 'searching…|takes too long' && footer find-slow.2.all | grep -q '^↑↓ scroll' && footer find-stops.2.all | grep -qF 'this pattern takes too long: stopped' && footer find-stops.4.all | grep -q ' of 31$'; is find-endless-pattern $? "$(footer find-slow.1.all) / $(footer find-slow.2.all) / $(footer find-stops.2.all) / $(footer find-stops.4.all)"
[ "$(marks find-slow.3.all | sed -n '1p;$p' | cut -d ' ' -f 2- | tr '\n' ' ')" = "now line2 line2 " ] && footer find-slow.3.all | grep -q ' 1 of 11$'; is find-text $? "$(marks find-slow.3.all)"
footer find-slow.6.all | grep -q '^find: line17.* 1 of 1$' && footer find-slow.8.all | grep -q 'line 17, column 13$'; is find-editor $? "$(footer find-slow.6.all) / $(footer find-slow.8.all)"
[ "$(marks find-large.2.all | cut -d ' ' -f 2-)" = "now needle" ] && footer find-large.2.all | grep -q ' 1 of 1$'; is find-large $? "$(marks find-large.2.all) / $(footer find-large.2.all)"
live find-word 140 "$Q" "src/cart.ts" '\006line1' '\033[13;2u' '\033w' '\033'
footer find-word.1.all | grep -q ' 1 of 11$' && footer find-word.2.all | grep -q ' 11 of 11$' && footer find-word.3.all | grep -q '^find (whole word): line1.* 1 of 1$'; is find-back-and-whole-word $? "$(footer find-word.1.all) / $(footer find-word.2.all) / $(footer find-word.3.all)"
# Across the project: in the tree's place, by file. Moving onto a match shows it, with its line marked; the next query's results take their place.
live project140 140 "$Q" "" 'Sharbour' '\033[B\033[B' '\t' '\r' '\033' '\033' R S 'fur' '\033'
node "$OUT/page.mjs" tree "$OUT/project140.1.all" > "$OUT/project.1"
grep -q 'docs/deep/plan.md 1$' "$OUT/project.1" && grep -q '   5  One harbour, three' "$OUT/project.1" && ! grep -qF built "$OUT/project.1" && grep -qF '4 matches in 2 files' "$OUT/project.1"; is project-results $? "$(cat "$OUT/project.1")"
onscreen "$OUT/project140.2.all" "› docs/guide.md" && onscreen "$OUT/project140.2.all" "│▸ owner: harbour team" && [ "$(marks project140.2.all | sed -n 1p)" = "$(rowof project140.2.all "▸ owner") now harbour" ]; is project-moves $? "$(node "$OUT/page.mjs" screen "$OUT/project140.2.all")"
footer project140.4.all | grep -qF 'n p next match'; is project-enter $? "$(footer project140.4.all)"
node "$OUT/page.mjs" tree "$OUT/project140.6.all" | grep -qx ' ▾ shop' && node "$OUT/page.mjs" tree "$OUT/project140.7.all" | grep -qF '4 matches in 2 files'; is project-tree-and-back $? "$(node "$OUT/page.mjs" tree "$OUT/project140.6.all")"
node "$OUT/page.mjs" tree "$OUT/project140.9.all" > "$OUT/project.2"; grep -qF '1 match in 1 file' "$OUT/project.2" && ! grep -qiF harbour "$OUT/project.2"; is project-replaces $? "$(cat "$OUT/project.2")"
mkdir -p "$OUT/git/many"; code 1 60 > "$OUT/git/many/1.ts"; n=2; while [ $n -le 45 ]; do cp "$OUT/git/many/1.ts" "$OUT/git/many/$n.ts"; n=$((n + 1)); done
live project-many 140 "$OUT/git/many" "" 'Sconst' '\033'
onscreen "$OUT/project-many.1.all" "first 2,000 matches in 40 files"; is project-cut $? "$(node "$OUT/page.mjs" tree "$OUT/project-many.1.all" | sed -n 1,3p)"
# A narrow pane: the results are its first side, Enter goes to the page at the match, and the open file's name shows beside the list too, in all of its states.
live project60 60 "$Q" "" 'Sthree' '\r' w t t M
onscreen "$OUT/project60.1.all" "1 match in 1 file" && onscreen "$OUT/project60.2.all" "▸ One harbour, three folders down." && onscreen "$OUT/project60.2.all" " FILES  2/2 "; is project-narrow $? "$(node "$OUT/page.mjs" screen "$OUT/project60.2.all")"
named=0; for n in 3 4 5 6; do node "$OUT/page.mjs" screen "$OUT/project60.$n.all" | head -n 1 | grep -qE ' FILES  1/2 .* › plan\.md$' || named=$n; done; [ $named = 0 ]; is narrow-names-file $? "after step $named: $(node "$OUT/page.mjs" screen "$OUT/project60.$named.all" | head -n 1)"
mv "$Q/src/cart.ts" "$Q/src/a-rather-long-name-for-a-cart.ts"; live narrow40 40 "$Q" "src/a-rather-long-name-for-a-cart.ts" w; mv "$Q/src/a-rather-long-name-for-a-cart.ts" "$Q/src/cart.ts"
node "$OUT/page.mjs" screen "$OUT/narrow40.1.all" | head -n 1 | grep -qE '^  FILES  1/2 .* › ….*-cart\.ts$'; is narrow-cuts-from-left $? "$(node "$OUT/page.mjs" screen "$OUT/narrow40.1.all" | head -n 1)"
# While following, a file that is written doesn't take the place of the results, nor does Enter open it there.
live project-follow 140 "$Q" "--follow" 'Sfront\t' "!sleep 4; printf '# Late\n\nThe late one.\n' > docs/late.md" '!sleep 1' '\r'; rm "$Q/docs/late.md"
! onscreen "$OUT/project-follow.3.all" "The late one." && footer project-follow.3.all | grep -q ' new: late.md$' && onscreen "$OUT/project-follow.4.all" "The front page."; is project-follow $? "$(footer project-follow.3.all) / $(footer project-follow.4.all)"
# What changed: a mark on each file and a count on a closed folder; committed from outside, they are gone two seconds later.
{ code 1 19; echo 'const line20 = "twenty"'; code 21 50; echo 'const added = true'; code 51 60; } > "$Q/src/cart.ts"; printf 'export {}\nexport const n = 1\n' > "$Q/src/new.ts"; rm "$Q/gone.md"
rm -rf "$OUT/git/copy"; cp -R "$Q" "$OUT/git/copy"; numstat=$(cd "$OUT/git/copy" && git add -A && git diff --cached --numstat --no-renames | awk '{ a += $1; d += $2; n++ } END { printf "%d changed · +%d −%d", n, a, d }')
live marks140 140 "$Q" "" '\033[B\033[B\033[B' '\r' M '\033[B\033[B' '\033[A' D J D M '!git add -A && git commit -qm second' '!sleep 1' M
shows changes-count tree marks140.1.all <<'END'
 ▾ shop
   ▸ docs
   ▸ out
   ▸ src 2
     gone.md -                +0 −3
     README.md
END
shows changes-marks tree marks140.2.all <<'END'
 ▾ shop
   ▸ docs
   ▸ out
   ▾ src
       cart.ts ~              +2 −1
       new.ts +               +2 −0
       slow.txt
     gone.md -                +0 −3
     README.md
END
node "$OUT/page.mjs" tree "$OUT/marks140.3.all" > "$OUT/changed"; [ "$(sed -n 1p "$OUT/changed")" = " $numstat" ] && [ "$(sed 1,2d "$OUT/changed" | tr -s ' ' | sort)" = "$(printf ' gone.md - +0 −3\n src/cart.ts ~ +2 −1\n src/new.ts + +2 −0' | sort)" ]; is changes-list $? "$numstat / $(cat "$OUT/changed")"
onscreen "$OUT/marks140.4.all" "1   - # Gone" && onscreen "$OUT/marks140.4.all" "3   - Soon removed."; is changes-deleted $? "$(node "$OUT/page.mjs" screen "$OUT/marks140.4.all")"
shows changes-gone tree marks140.10.all <<'END'
 ▾ shop
   ▸ docs
   ▸ out
   ▾ src
       cart.ts
       new.ts
       slow.txt
     README.md
END
onscreen "$OUT/marks140.12.all" "0 changed"; is changes-none $? "$(node "$OUT/page.mjs" tree "$OUT/marks140.12.all")"
# A diff: the new number on an added line, the old one on a removed one; n goes to a change, e edits there, D goes back. A copy has no gutter.
{ code 1 19; echo 'const line20 = "two tens"'; code 21 50; echo 'const added = true'; echo 'const more = 2'; code 51 60; } > "$Q/src/cart.ts"; cp "$OUT/git/plain/README.md" "$Q/src/new.ts"; printf 'a\0b' > "$Q/src/data.bin"; rm -f "$OUT"/clip.*
live diff140 140 "$Q" "src/cart.ts" D n n e '\033' p a D '/data.bin\r' D
onscreen "$OUT/diff140.1.all" '20    - const line20 = "twenty"' && onscreen "$OUT/diff140.1.all" '   20 + const line20 = "two tens"' && onscreen "$OUT/diff140.1.all" '   52 + const more = 2' && onscreen "$OUT/diff140.1.all" "diff · +2 −1 · uncommitted" && grep -qa '48;2;17;36;26' "$OUT/diff140.1.raw" && grep -qa '48;2;42;21;24' "$OUT/diff140.1.raw" && grep -qaE '48;2;31;90;53m?[^m]*two tens' "$OUT/diff140.1.raw"; is diff-lines $? "$(node "$OUT/page.mjs" screen "$OUT/diff140.1.all")"
footer diff140.3.all | grep -q ' hunk 2 of 2$' && onscreen "$OUT/diff140.4.all" "editing cart.ts" && footer diff140.4.all | grep -q 'line 52, column 1$'; is diff-edits-line $? "$(footer diff140.3.all) / $(footer diff140.4.all)"
onscreen "$OUT/diff140.5.all" "▸    52 + const more = 2" && footer diff140.6.all | grep -q ' hunk 1 of 2$'; is diff-after-editing $? "$(node "$OUT/page.mjs" screen "$OUT/diff140.5.all")"
grep -qx 'const line20 = "two tens"' "$OUT/clip.1" && ! grep -qE '^ *[0-9]+ ' "$OUT/clip.1"; is diff-copies-text $? "$(cat "$OUT/clip.1")"
onscreen "$OUT/diff140.8.all" "▸ 20  const line20" && onscreen "$OUT/diff140.10.all" "data.bin is binary"; is diff-back-and-binary $? "$(node "$OUT/page.mjs" screen "$OUT/diff140.8.all") $(node "$OUT/page.mjs" screen "$OUT/diff140.10.all")"
# files.changes.since: what was committed since then too, B for only what isn't; what git ignores is new when it was written after the view opened, a committed file never is.
echo '{ "files": { "changes": { "since": "HEAD~1" } } }' > "$OUT/live.json"; (cd "$Q" && git mv docs/deep/plan.md docs/deep/plans.md)
live since140 140 "$Q" "" M B "!echo later > out/later.txt; touch README.md" '!sleep 5'
node "$OUT/page.mjs" tree "$OUT/since140.1.all" > "$OUT/since.1"; node "$OUT/page.mjs" tree "$OUT/since140.4.all" > "$OUT/since.4"
grep -q '^ since HEAD~1' "$OUT/since.1" && grep -qF 'gone.md -' "$OUT/since.1" && grep -qF 'docs/deep/plans.md →' "$OUT/since.1" && grep -q '^ uncommitted' "$OUT/since.4" && ! grep -qF 'gone.md' "$OUT/since.4"; is changes-since $? "$(cat "$OUT/since.1" "$OUT/since.4")"
onscreen "$OUT/since140.4.all" "out/later.txt +" && ! grep -qF README.md "$OUT/since.4"; is changes-written-later $? "$(cat "$OUT/since.4")"
# Outside a git project there is nothing to mark, and M says why.
echo '{}' > "$OUT/live.json"; live plain140 140 "$OUT/git/plain" "" M
! node "$OUT/page.mjs" tree "$OUT/plain140.0.all" | grep -qE ' [-+~!→]( |$)' && footer plain140.1.all | grep -q ' not a git project$' && onscreen "$OUT/plain140.1.all" "▾ plain"; is changes-no-git $? "$(footer plain140.1.all)"
unset GIT_CONFIG_GLOBAL
files image-recent "--recent test/fixtures/images" "+chart.png" "+spin.gif" "+logo.svg" "+photo.jpg"
if command -v rex >/dev/null 2>&1; then view agents "agents" agents; else echo "skip  agents (rex not installed)"; fi
# The shop project of the demo world, for pictures of the files view: one file changed, new, deleted and renamed each, two
# pictures, nothing with your home folder in it, and a way back to that after --play.
G="$D/home/code/shop"; work() { GIT_CONFIG_GLOBAL=/dev/null git -C "$G" status --short; }
four=" D docs/old-checkout.md
 M src/pricing.ts
R  src/signup_report.py -> src/weekly_signups.py
?? src/coupons.ts"
[ "$(work)" = "$four" ] && ! grep -rqF --exclude-dir=.git -- "$HOME" "$G"; is demo-shop $? "$(work)"
drawn=$(node -e 'import("./src/image.ts").then(({ imageInfo }) => { for (const f of process.argv.slice(1)) { const i = imageInfo(require("node:fs").readFileSync(f)); console.log(i.kind, i.width, i.height, i.frames) } })' "$G/reports/signups-by-channel.png" "$G/reports/onboarding.gif" 2>&1 | tr '\n' ' ')
[ "$drawn" = "png 900 500 1 gif 480 270 24 " ]; is demo-pictures $? "$drawn"
echo more >> "$G/reports/weekly-signups.md"; echo new > "$G/reports/retention.md"; rm "$G/out/digest.md"; git -C "$G" add -A
sh examples/demo.sh --play --reset >/dev/null && [ "$(work)" = "$four" ] && [ -f "$G/out/digest.md" ]; is demo-reset $? "$(work)"
# What a session on the live stage reads and uses is committed, and its chart command draws. What it wrote in a take goes with --play --reset.
[ "$(git -C "$G" ls-files CLAUDE.md site tools | tr '\n' ' ')" = "CLAUDE.md site/index.html tools/chart tools/pictures.mjs " ] && cmp -s examples/demo-landing.html "$G/site/index.html" && grep -q "sh tools/chart reports/" "$G/CLAUDE.md"; is demo-shop-session $? "$(git -C "$G" ls-files | tr '\n' ' ')"
(cd "$G" && sh tools/chart x.png "T" "A=1" "B=2") >/dev/null 2>&1; drawn=$(node -e 'import("./src/image.ts").then(({ imageInfo }) => { const i = imageInfo(require("node:fs").readFileSync(process.argv[1])); console.log(i.kind, i.width, i.height) })' "$G/x.png" 2>&1); rm -f "$G/x.png"
[ "$drawn" = "png 900 500" ]; is demo-chart $? "$drawn"
echo "<!-- a take -->" >> "$G/site/index.html"; echo "# x" > "$G/reports/x.md"
sh examples/demo.sh --play --reset >/dev/null && [ "$(work)" = "$four" ] && [ ! -e "$G/reports/x.md" ] && cmp -s examples/demo-landing.html "$G/site/index.html"; is demo-reset-take $? "$(work)"
said=$(sh examples/demo.sh --live 2>&1); [ $? = 2 ] && echo "$said" | grep -q -- "--live goes with --stage"; is demo-live-needs-stage $? "$said"
said=$(REX_BIN="$OUT/no-rex" sh examples/demo.sh --stage 2>&1); [ $? = 1 ] && [ -d "$G" ] && echo "$said" | grep -q "rex isn't on the PATH"; is demo-stage-needs-rex $? "$said"
# The stage for those pictures: a session of its own in Rex, in the background. Nothing in its panes, their names or their titles may say whose computer it is.
# Under names of its own, so a stage that is open (somebody may be recording it) stays as it is.
PS="rexdeck demo plain test $$" PA="/tmp/rexdeck-demo-plain-test-$$"
plain() { REXDECK_DEMO_STAGE="$PS" REXDECK_DEMO_AT="$PA" sh examples/demo.sh "$@"; }
stages() { rex --autostart=false ls --json 2>/dev/null | node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).sessions.filter((s) => s.label === process.argv[1]).map((s) => s.session_id).join("\n")' "$PS" 2>/dev/null; }
if ! command -v rex >/dev/null 2>&1 || ! rex --autostart=false ls >/dev/null 2>&1; then echo "skip  demo-stage (rex not installed, or its server isn't running)"
else
  plain --stage >/dev/null; one=$(stages); plain --stage >/dev/null; two=$(stages); sleep 7
  [ -n "$one" ] && [ "$(echo "$two" | wc -l | tr -d ' ')" = 1 ] && [ "$one" != "$two" ]; is demo-stage-one $? "$one, then $two"
  mkdir -p "$OUT/stage"; rex session inspect "$two" --json | node -e 'const v = JSON.parse(require("node:fs").readFileSync(0, "utf8")); for (const w of v.windows) for (const b of w.layers[0].blocks) console.log(w.label, b.label, b.block_id)' > "$OUT/panes"
  pane() { awk -v l="$1" '$2 == l { print $3 }' "$OUT/panes"; }
  look() { rex capture -s "$two" -b "$(pane "$1")" --trim > "$OUT/stage/$1"; }
  for p in shell files builders hub context; do look $p; rex block call -s "$two" -b "$(pane $p)" title >> "$OUT/stage/names"; done; rex window ls -s "$two" >> "$OUT/stage/names"
  [ "$(cut -d' ' -f1,2 "$OUT/panes" | tr '\n' ',')" = "files shell,files files,boards builders,boards hub,boards context," ] && [ "$(sed -n 1p "$OUT/stage/shell")" = 'shop $' ] &&
    grep -q "~/code/shop › reports/weekly-signups.md" "$OUT/stage/files" && grep -q "▾ reports  *│" "$OUT/stage/files" && grep -q "│ 1,221 " "$OUT/stage/files" &&
    grep -q "NOT LAUNCHED" "$OUT/stage/builders" && grep -q "NEEDS YOU" "$OUT/stage/hub" && grep -q "Fix docs site search" "$OUT/stage/context"; is demo-stage-views $? "$(cat "$OUT/panes")"
  # A new file while the view follows: it opens by itself.
  rex send -s "$two" -b "$(pane files)" F; sleep 1; rex send -s "$two" -b "$(pane shell)" play; rex send-key -s "$two" -b "$(pane shell)" enter; sleep 8; cp "$OUT/stage/files" "$OUT/stage/before"; look files; look shell
  grep -q "following ~/code/shop › reports/retention.md" "$OUT/stage/files" && grep -q "Who comes back" "$OUT/stage/files" && grep -q "writing the retention report" "$OUT/stage/shell"; is demo-play $? "$(cat "$OUT/stage/files")"
  leaks=$(cd "$OUT/stage" && { grep -lwiF -e "$(id -un)" -e "$(hostname -s)" -- *; grep -lF -- "$HOME" *; }); [ -z "$leaks" ]; is demo-stage-no-names $? "in the pane: $leaks"
  ids=$(cat "$D/pids"); plain --stage --stop >/dev/null; sleep 1; left=""; for p in $ids; do kill -0 "$p" 2>/dev/null && left="$left $p"; done
  [ -n "$ids" ] && [ -z "$(stages)" ] && [ -z "$left" ] && [ ! -L "$PA" ]; is demo-stage-stop $? "still there: $(stages)$left"
fi
# The live stage: one more tab, with the person's own Claude Code and the files view. Here `claude` is a script that says how it was
# started and waits, so this needs no account and costs nothing. Under names of its own, so a stage that is open stays as it is.
LS="rexdeck demo test $$" LA="/tmp/rexdeck-demo-test-$$"
live() { REXDECK_DEMO_STAGE="$LS" REXDECK_DEMO_AT="$LA" sh examples/demo.sh "$@"; }
liveid() { rex --autostart=false ls --json 2>/dev/null | node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).sessions.filter((s) => s.label === process.argv[1]).map((s) => s.session_id).join("\n")' "$LS" 2>/dev/null; }
livepanes() { rex session inspect "$(liveid)" --json | node -e 'const v = JSON.parse(require("node:fs").readFileSync(0, "utf8")); for (const w of v.windows) for (const b of w.layers[0].blocks) console.log(w.label, b.label, b.block_id)' > "$OUT/livepanes"; }
if ! command -v rex >/dev/null 2>&1 || ! rex --autostart=false ls >/dev/null 2>&1; then echo "skip  demo-live (rex not installed, or its server isn't running)"
else
  mkdir -p "$OUT/bin" "$OUT/noclaude" "$OUT/livestage"
  # Without claude: a message and the plain stage.
  for p in node git rex; do ln -s "$(command -v $p)" "$OUT/noclaude/$p"; done
  said=$(PATH="$OUT/noclaude:/usr/bin:/bin:/usr/sbin:/sbin"; live --stage --live 2>&1); code=$?; livepanes
  [ $code = 0 ] && echo "$said" | grep -q "claude isn't on the PATH" && [ "$(cut -d' ' -f1,2 "$OUT/livepanes" | tr '\n' ',')" = "files shell,files files,boards builders,boards hub,boards context," ]; is demo-live-no-claude $? "$said"
  printf '#!/bin/sh\necho "claude $* in $PWD, home $HOME, config $REXDECK_CONFIG."\nexec sleep 600\n' > "$OUT/bin/claude"; chmod +x "$OUT/bin/claude"
  (export REXDECK_DEMO_MODEL=some-model PATH="$OUT/bin:$PATH"; live --stage --live >/dev/null); sleep 3; livepanes
  said=$(rex capture -s "$(liveid)" -b "$(awk '$2 == "atlas" { print $3 }' "$OUT/livepanes")" --trim | tr -d '\n'); echo "$said" | grep -q "claude -n atlas --permission-mode acceptEdits --model some-model in "; is demo-live-model $? "$said"
  (unset REXDECK_DEMO_MODEL; export PATH="$OUT/bin:$PATH"; live --stage --live >/dev/null); lv=$(liveid); sleep 7; livepanes
  # Its own pane apart: what it draws is the person's own Claude Code, with their paths and account, and no check here can speak for it.
  livelook() { : > "$OUT/livestage/names"; while read -r w l b; do [ "$l" = atlas ] && continue; rex capture -s "$lv" -b "$b" --trim > "$OUT/livestage/$w-$l"; rex block call -s "$lv" -b "$b" title >> "$OUT/livestage/names"; done < "$OUT/livepanes"; rex window ls -s "$lv" >> "$OUT/livestage/names"; }
  livelook; said=$(rex capture -s "$lv" -b "$(awk '$2 == "atlas" { print $3 }' "$OUT/livepanes")" --trim | tr -d '\n')
  [ "$(cut -d' ' -f1,2 "$OUT/livepanes" | tr '\n' ',')" = "work atlas,work files,files shell,files files,boards builders,boards hub,boards context," ] &&
    grep -q "following ~/code/shop › reports/weekly-signups.md" "$OUT/livestage/work-files" && echo "$said" | grep -qF "claude -n atlas --permission-mode acceptEdits in $LA/code/shop, home $HOME, config $REXDECK_CONFIG."; is demo-live-tabs $? "$(cat "$OUT/livepanes"; echo "$said")"
  # The view beside it has the stage's config and rex, and follows that pane.
  view=$(pgrep -f "src/cli.ts files $LA/code/shop --follow" | head -1); said=$(ps -E -ww -o command= -p "${view:-0}")
  for w in "HOME=$LA" "REXDECK_CONFIG=$D/stage/config.json" "REX_BIN=$D/stage/bin/rex" "REXDECK_FROM=$(awk '$2 == "atlas" { print $3 }' "$OUT/livepanes")"; do echo "$said " | grep -qF " $w " || { said="no $w"; break; }; done
  [ -n "$view" ] && [ "${said#no }" = "$said" ]; is demo-live-config $? "$(echo "$said" | cut -c1-200)"
  # What the session writes opens in the view beside it; --play --reset takes it away again.
  (cd "$LA/code/shop" && sh tools/chart reports/carts.png "Carts saved, of 1,000" "One try=910" "One retry=982" && printf '# Fewer lost carts\n\n![Carts](carts.png)\n' > reports/carts.md); sleep 4; livelook
  grep -q "following ~/code/shop › reports/carts.md" "$OUT/livestage/work-files" && grep -q "Fewer lost carts" "$OUT/livestage/work-files"; is demo-live-follows $? "$(cat "$OUT/livestage/work-files")"
  leaks=$(cd "$OUT/livestage" && { grep -lwiF -e "$(id -un)" -e "$(hostname -s)" -- *; grep -lF -- "$HOME" *; }); [ -z "$leaks" ]; is demo-live-views-no-names $? "in the pane: $leaks"
  live --play --reset >/dev/null && [ "$(work)" = "$four" ] && [ ! -e "$G/reports/carts.md" ]; is demo-live-reset $? "$(work)"
  live --stage --stop >/dev/null; [ -z "$(liveid)" ] && [ ! -e "$LA" ] && [ ! -L "$LA" ]; is demo-live-stop $? "$(liveid)"
fi
sh examples/demo.sh --stop >/dev/null
rm -rf "$OUT"
exit $fail
