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
if command -v rex >/dev/null 2>&1; then view agents "agents" agents; else echo "skip  agents (rex not installed)"; fi
sh examples/demo.sh --stop >/dev/null
rm -rf "$OUT"
exit $fail
