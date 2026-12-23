#!/bin/sh
# Smoke test: start each view against the demo world in a pseudo-terminal and check its first screen.
# No Rex panes are needed except for the agents view, which is skipped when rex isn't installed.
cd "$(dirname "$0")/.." || exit 1
sh examples/demo.sh >/dev/null || { echo "FAIL demo.sh"; exit 1; }
D="$PWD/examples/demo"; OUT="$(mktemp -d)"; fail=0
view() { # name, text that must appear, args…
  name=$1 want=$2; shift 2
  HOME="$D/home" REXDECK_CONFIG="$D/config.json" script -q "$OUT/$name.raw" sh -c "stty cols 160 rows 45; exec node src/cli.ts $* --smoke-$$" </dev/null >/dev/null 2>&1 &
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
# The files view on the fixtures: every "+text" must be on its screen and no "-text" may be. $during runs beside it.
files() { # name, path, +text or -text…
  name=$1 path=$2; shift 2
  HOME="$D/home" REXDECK_CONFIG="$D/config.json" script -q "$OUT/$name.raw" sh -c "stty cols 160 rows 45; ${during:-:} & exec node src/cli.ts files $path --smoke-$$" </dev/null >/dev/null 2>&1 &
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
  "s": { "label": "hand over", "send": "Read {file} and " },
  "q": { "label": "never", "run": "echo q >> '$OUT/stamp.log'" }
} } }
END
# In a folder with a space in its name. more.md links to a line of code, to nothing, and to the second of two
# headings with one name, which is far enough down that only the jump can show it.
mkdir -p "$OUT/my docs/notes"
cp test/fixtures/docs/plan.md test/fixtures/docs/sample.ts "$OUT/my docs/"; cp test/fixtures/docs/notes/second.md "$OUT/my docs/notes/"
{ printf '# More\n\n[code](sample.ts:5) [lost](lost.md) [again](#part-1)\n\n## Part\n\n'; yes '- filler' | head -n 90; printf '\n## Part\n\nThe second part.\n\n'; yes '- filler' | head -n 90; } > "$OUT/my docs/more.md"

steps keys-plan "$OUT/my docs/plan.md" h '\033' l '\r' '\177' m j f s 'j\r'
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
if command -v rex >/dev/null 2>&1; then view agents "agents" agents; else echo "skip  agents (rex not installed)"; fi
sh examples/demo.sh --stop >/dev/null
rm -rf "$OUT"
exit $fail
