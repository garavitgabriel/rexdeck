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
if command -v rex >/dev/null 2>&1; then view agents "agents" agents; else echo "skip  agents (rex not installed)"; fi
sh examples/demo.sh --stop >/dev/null
rm -rf "$OUT"
exit $fail
