#!/bin/sh
# demo.sh — builds a fake rexdeck world under examples/demo/ (gitignored) so every view can be shown
# without anyone's real sessions, tasks or paths. Nothing outside examples/demo/ is touched.
#   sh examples/demo.sh          → fresh demo world, prints the commands to view it
#   sh examples/demo.sh --stop   → stops the background `sleep` processes that stand in for live sessions
#
# What it makes (all under examples/demo/home, a fake $HOME):
#   .claude/sessions/<pid>.json   five "live" Claude sessions (pids of sleep processes started here)
#   .claude/.ctx/<id>             context % per session, as a status line would write it
#   .claude/projects/<slug>/*.jsonl  transcripts, incl. the hub "atlas" with three background agents:
#                                 one running, one finished and reported, one finished and never reported
#   notes/                        atlas's state file, task list, relay file, builder returns and a notes packet
#   code/shop/                    a git repo with two packets (one launched with a worktree, one not)
#   config.json                   a rexdeck config pointing at all of the above
set -e
cd "$(dirname "$0")"
EX="$PWD"
DEMO="$EX/demo"
H="$DEMO/home"
PIDS="$DEMO/pids"
CLI="$(cd "$EX/.." && pwd)/src/cli.ts"

stop() {
  if [ -f "$PIDS" ]; then
    while read -r p; do kill "$p" 2>/dev/null || true; done < "$PIDS"
    rm -f "$PIDS"
  fi
}

if [ "$1" = "--stop" ]; then
  stop
  echo "demo sessions stopped (the files under examples/demo stay; delete the folder any time)"
  exit 0
fi

stop
rm -rf "$DEMO"
mkdir -p "$H/.claude/sessions" "$H/.claude/.ctx" "$H/.claude/projects" "$H/notes/returns" "$H/notes/hub" "$H/code"

# ── live sessions: each is a sleep process whose pid goes in a session file ─────────────────
live() { nohup sleep 86400 >/dev/null 2>&1 & echo $! >> "$PIDS"; echo $!; }
P_ATLAS=$(live); P_API=$(live); P_DOCS=$(live); P_SEARCH=$(live); P_LINT=$(live)

# ── sandbox repo with two packets, one launched (worktree + commits + return), one not ──────
R="$H/code/shop"
git init -q -b main "$R"
(
  cd "$R"
  git config user.email demo@example.com && git config user.name demo
  mkdir -p src packets/r1
  echo "# shop" > README.md && echo "export const cart = []" > src/cart.ts
  cat > packets/r1/01-checkout-retry.md <<EOF
---
packet: r1-01
run: r1
branch: r1/01-checkout-retry
worktree: ../shop-wt/r1-01-checkout-retry
chief: atlas
launch: git worktree add ../shop-wt/r1-01-checkout-retry -b r1/01-checkout-retry && cd ../shop-wt/r1-01-checkout-retry && claude -n 'shop r1-01 builder' -- '/goal Do the packet at packets/r1/01-checkout-retry.md'
---
# Checkout: retry failed card payments once

## Why
A declined-then-approved card is the most common support ticket.

## Done when
- \`npm test\` passes, including a new retry test.
EOF
  cat > packets/r1/02-search-index.md <<EOF
---
packet: r1-02
run: r1
branch: r1/02-search-index
worktree: ../shop-wt/r1-02-search-index
chief: atlas
launch: git worktree add ../shop-wt/r1-02-search-index -b r1/02-search-index && cd ../shop-wt/r1-02-search-index && claude -n 'shop r1-02 builder' -- '/goal Do the packet at packets/r1/02-search-index.md'
---
# Search: nightly product index rebuild

## Why
Search results lag new products by a day.

## Done when
- A rebuild job exists and \`npm test\` passes.
EOF
  cat > packets/r1/03-receipts.md <<EOF
---
packet: r1-03
run: r1
branch: r1/03-receipts
worktree: ../shop-wt/r1-03-receipts
chief: atlas
launch: git worktree add ../shop-wt/r1-03-receipts -b r1/03-receipts && cd ../shop-wt/r1-03-receipts && claude -n 'shop r1-03 builder' -- '/goal Do the packet at packets/r1/03-receipts.md'
---
# Receipts: email a PDF receipt after checkout

## Done when
- A receipt email is sent in the checkout test.
EOF
  git add . && git commit -qm "init shop + r1 packets"
  # r1-01: launched, committed, returned with questions.
  git worktree add -q -b r1/01-checkout-retry "$H/code/shop-wt/r1-01-checkout-retry" main
  cd "$H/code/shop-wt/r1-01-checkout-retry"
  echo "export const retry = (n = 1) => n" >> src/cart.ts && git add . && git commit -qm "checkout: retry a declined card once"
  echo "// test" > src/cart.test.ts && git add . && git commit -qm "checkout: retry test"
  # r1-02: launched, a builder is working in it right now (a live session sits in this worktree).
  cd "$R"
  git worktree add -q -b r1/02-search-index "$H/code/shop-wt/r1-02-search-index" main
  cd "$H/code/shop-wt/r1-02-search-index"
  echo "export const rebuild = () => {}" > src/search.ts && git add . && git commit -qm "search: rebuild job skeleton"
  echo "// wip" >> src/search.ts
)
# r1-03 stays NOT LAUNCHED: no branch, no worktree.

NOW=$(date '+%Y-%m-%d %H:%M:%S')
cat > "$H/notes/returns/$(date +%F)-r1-01-checkout-retry-builder-return.md" <<EOF
---
title: Builder return — r1-01 checkout retry
type: builder-return
returned_at: $NOW
repo: shop
branch: r1/01-checkout-retry
packet: r1-01
---
## Shipped
- One retry on a declined card, behind the existing payment client.
## Deviations from the plan
- Retry waits 2s instead of 5s; 5s tripped the checkout timeout in tests.
## Unilateral decisions
- Only soft declines are retried; hard declines fail at once.
## Checks

| Case | Result | Retries |
|---|---|---|
| soft decline | approved | 1 |
| hard decline | rejected | 0 |

\`\`\`ts
const outcome = await retry(charge, { times: 1, waitMs: 2000 })
\`\`\`

## Open questions
- Should a retried payment send a second receipt email?
EOF

# A notes packet: written in the notes folder beside the returns (one flat folder for every repo), naming its repo.
# Free-form frontmatter, as a person writes it; the board reads repo, branch and worktree out of it.
cat > "$H/notes/returns/$(date +%F)-140000-shop-docs-search-builder.md" <<EOF
---
date: $(date +%F)
from: atlas (the daily hub)
repo: ~/code/shop (worktree ../shop-wt/r2-docs-search, the launch line makes it)
branch: r2/docs-search (new from main)
---
# Docs: multi-word search finds pages again

## Why
The docs search box returns nothing for queries with more than one word.
EOF

# ── hub "atlas": state file, task list, relay ───────────────────────────────────────────────
cat > "$H/notes/hub/state.txt" <<EOF
day: $(date +%F)
tick_job: 0,30 8-19 * * 1-5
last_rollup: $(date '+%H:00')
quiet: off
relay_file: none
pending_for_rollup: Pricing page copy is ready for a look ;; Two vendor invoices to approve
EOF
cat > "$H/notes/backlog.md" <<EOF
# Backlog
- t-101 | waiting | you | billing | due $(date +%F) | added $(date +%F) | Approve the refund policy wording Done when: wording merged
- t-102 | waiting | you | infra | due - | added $(date +%F) | Pick a region for the staging database
- t-103 | doing | atlas | shop | due - | added $(date +%F) | Run the r1 packets (checkout retry, search index, receipts)
- t-104 | handed-off | builder | shop | due - | added $(date +%F) | Search index rebuild (r1-02)
- t-105 | open | you | team | due $(date -v+2d +%F 2>/dev/null || date +%F) | added $(date +%F) | Write the release notes for 0.4
EOF
echo "status: drafted" > "$H/notes/hub/relay-$(date +%F)-0900.md"

# ── Claude session files, context files and transcripts (JSON, so Node writes them) ─────────
H="$H" R="$R" P_ATLAS=$P_ATLAS P_API=$P_API P_DOCS=$P_DOCS P_SEARCH=$P_SEARCH P_LINT=$P_LINT node --input-type=module <<'JS'
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
const { H, R } = process.env
const now = Date.now()
const iso = (minAgo) => new Date(now - minAgo * 60e3).toISOString()
const slug = (p) => p.replace(/[^a-zA-Z0-9]/g, "-")
const sessions = [
  { pid: +process.env.P_ATLAS, id: "a7f3c2e1-0000-4000-8000-000000000001", name: "atlas", cwd: join(H, "notes"), status: "idle", pct: 41 },
  { pid: +process.env.P_API, id: "b2d4e6f8-0000-4000-8000-000000000002", name: "api rate limits", cwd: join(H, "code/api"), status: "waiting", waitingFor: "permission to run npm publish", pct: 63 },
  { pid: +process.env.P_DOCS, id: "c3e5a7b9-0000-4000-8000-000000000003", name: "docs site", cwd: join(H, "code/docs"), status: "busy", pct: 47 },
  { pid: +process.env.P_SEARCH, id: "d4f6b8c0-0000-4000-8000-000000000004", name: "shop r1-02 builder", cwd: join(H, "code/shop-wt/r1-02-search-index"), status: "busy", pct: 35 },
  { pid: +process.env.P_LINT, id: "e5a7c9d1-0000-4000-8000-000000000005", name: "lint cleanup", cwd: join(H, "code/shop"), status: "idle", pct: 12 },
]
const w = (p, s) => { mkdirSync(join(p, ".."), { recursive: true }); writeFileSync(p, s) }
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n"
for (const s of sessions) {
  w(join(H, ".claude/sessions", `${s.pid}.json`), JSON.stringify({ pid: s.pid, sessionId: s.id, name: s.name, cwd: s.cwd, status: s.status, waitingFor: s.waitingFor, startedAt: now - 3 * 3600e3, statusUpdatedAt: now - 4 * 60e3 }))
  w(join(H, ".claude/.ctx", s.id), `${s.pct} ${s.pct} ${Math.floor(now / 1000)}\n`)
}

// A transcript builder: assistant calls with real-looking usage, tool calls and their results.
function transcript(sessionId, title, steps) {
  const rows = [{ type: "custom-title", customTitle: title, sessionId }]
  let n = 0, ctx = 0, t = steps.length + 5
  const tick = () => iso(t--)
  for (const st of steps) {
    if (st.user) { rows.push({ type: "user", timestamp: tick(), message: { role: "user", content: st.user } }); continue }
    if (st.compact) { rows.push({ type: "system", subtype: "compact_boundary", timestamp: tick() }); ctx = st.compact; continue }
    ctx += st.grow ?? 1500
    const id = `msg_${String(++n).padStart(4, "0")}`
    const content = []
    if (st.say) content.push({ type: "text", text: st.say })
    if (st.tool) content.push({ type: "tool_use", id: `toolu_${n}`, name: st.tool, input: st.input ?? {} })
    rows.push({ type: "assistant", timestamp: tick(), message: { id, role: "assistant", model: "claude-opus-4-1", content, usage: { input_tokens: 6, cache_read_input_tokens: Math.round(ctx * 0.9), cache_creation_input_tokens: Math.round(ctx * 0.1), output_tokens: st.out ?? 400 } } })
    if (st.tool) rows.push({ type: "user", timestamp: tick(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_${n}`, content: "x".repeat((st.result ?? 1) * 4000) }] } })
  }
  return rows
}

// The docs-site session: the one the context screenshot shows. A big file read twice, a fat MCP result.
const docs = [{ grow: 41000, say: "Reading the docs site layout." }, { user: "The search box on the docs site returns nothing for multi-word queries. Find out why and fix it." }]
for (let i = 0; i < 30; i++) {
  const pick = [
    { tool: "Read", input: { file_path: join(H, "code/docs/src/search/index.ts") }, result: 3 },
    { tool: "Grep", input: { pattern: "tokenize" }, result: 1 },
    { tool: "Bash", input: { command: "npm test -- search" }, result: 2 },
    { tool: "Read", input: { file_path: join(H, "code/docs/content/reference.md") }, result: 5 },
    { tool: "mcp__browser__get_page_text", input: { url: "http://localhost:4321/search?q=rate+limits" }, result: 4 },
    { tool: "Edit", input: { file_path: join(H, "code/docs/src/search/tokenize.ts") }, result: 0.2 },
  ][i % 6]
  docs.push({ ...pick, grow: 600 + (pick.result ?? 1) * 400 })
  if (i % 6 === 5) docs.push({ user: ["Also keep quoted phrases together.", "Run the search tests again.", "Check the reference page too.", "Looks right. Ship it when tests pass."][(i / 6 | 0) % 4] })
}
docs.push({ tool: "Bash", input: { command: "npm run build && npm run check-links" }, result: 14, grow: 6000 })
docs.push({ say: "Multi-word queries now match all terms; quoted phrases stay together. Tests pass.", grow: 900 })
for (const s of sessions.filter((s) => s.name !== "atlas")) {
  const rows = s.name === "docs site" ? transcript(s.id, "Fix docs site search", docs)
    : transcript(s.id, s.name, [{ grow: 30000, say: "Starting." }, { user: "Go." }, { tool: "Read", input: { file_path: "src/index.ts" }, result: 2 }, { tool: "Bash", input: { command: "npm test" }, result: 1 }])
  w(join(H, ".claude/projects", slug(s.cwd), `${s.id}.jsonl`), jsonl(rows))
}

// The hub "atlas": launched three background agents.
const atlas = sessions[0]
const tdir = join(H, ".claude/projects", slug(atlas.cwd))
const tpath = join(tdir, `${atlas.id}.jsonl`)
const sub = join(tdir, atlas.id, "subagents")
const agents = [
  { id: "ag1running0000000001", desc: "Audit shop checkout for double charges", done: false },
  { id: "ag2reported000000002", desc: "Summarize this week's support tickets", done: true, result: "Top issues: declined cards (41), slow search (17), missing receipts (9). Draft replies are in notes/support.md." },
  { id: "ag3unreported0000003", desc: "Compare staging database regions", done: true, result: [
    "eu-west is 30% cheaper than us-east for staging with similar latency from the CI runners. Recommend eu-west.",
    "", "## Regions compared", "", "The **monthly cost** is for one small instance with daily backups.",
    "", "| Region | Monthly | Latency |", "|---|---|---|", "| eu-west | $84 | 38ms |", "| us-east | $120 | 35ms |",
    "", "```sh", "createdb --region eu-west staging", "```",
  ].join("\n") },
]
const rows = transcript(atlas.id, "atlas — daily hub", [{ grow: 38000, say: "Morning tick: 2 items waiting on you, r1 packets running." }, { user: "Run today's checks." }])
let k = 0
const at = (m) => iso(m)
for (const a of agents) {
  k++
  rows.push({ type: "assistant", timestamp: at(90 - k * 10), message: { id: `msg_ag_${k}`, role: "assistant", model: "claude-opus-4-1", content: [{ type: "tool_use", id: `toolu_ag_${k}`, name: "Agent", input: { description: a.desc, prompt: a.desc, run_in_background: true } }], usage: { input_tokens: 6, cache_read_input_tokens: 70000 + k * 2000, cache_creation_input_tokens: 1000, output_tokens: 200 } } })
  rows.push({ type: "user", timestamp: at(89 - k * 10), message: { role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_ag_${k}`, content: "Async agent launched." }] }, toolUseResult: { agentId: a.id, description: a.desc, status: "async_launched" } })
  mkdirSync(sub, { recursive: true })
  writeFileSync(join(sub, `agent-${a.id}.meta.json`), JSON.stringify({ agentType: "general-purpose", description: a.desc, finished: a.done }))
  writeFileSync(join(sub, `agent-${a.id}.jsonl`), jsonl([
    { type: "user", message: { role: "user", content: a.desc } },
    ...(a.done ? [{ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: a.result }] } }] : []),
  ]))
}
// Agent 2 finished, the hub got the notification and reported it to you.
rows.push({ type: "user", timestamp: at(30), message: { role: "user", content: `<task-notification><task-id>${agents[1].id}</task-id><status>completed</status></task-notification>` } })
rows.push({ type: "assistant", timestamp: at(29), message: { id: "msg_rep_1", role: "assistant", model: "claude-opus-4-1", content: [{ type: "text", text: "Support summary is in: declined cards lead, then slow search." }], usage: { input_tokens: 6, cache_read_input_tokens: 80000, cache_creation_input_tokens: 500, output_tokens: 150 } } })
// The hub wrote the docs-search packet and printed its launch line in chat; the packet itself has no launch: line,
// so the builders board's y key finds the line here.
const d = new Date(), day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
const docsPacket = join(H, "notes/returns", `${day}-140000-shop-docs-search-builder.md`)
rows.push({ type: "assistant", timestamp: at(4), message: { id: "msg_launch_1", role: "assistant", model: "claude-opus-4-1", content: [{ type: "text", text: `Packet written. Paste this in a new tab:\n\n\`\`\`\ncd ${join(H, "code/shop")} && git worktree add -b r2/docs-search ../shop-wt/r2-docs-search main && cd ../shop-wt/r2-docs-search && claude "/goal ${docsPacket}"\n\`\`\`` }], usage: { input_tokens: 6, cache_read_input_tokens: 81000, cache_creation_input_tokens: 400, output_tokens: 120 } } })
// Agent 3 finished after that (and after the launch line below); its notification arrived and the hub never said anything about it.
rows.push({ type: "user", timestamp: at(3), message: { role: "user", content: `<task-notification><task-id>${agents[2].id}</task-id><status>completed</status></task-notification>` } })
writeFileSync(tpath, jsonl(rows))
JS

# ── rexdeck config for the demo world ───────────────────────────────────────────────────────
cat > "$DEMO/config.json" <<EOF
{
  "defaultHub": "atlas",
  "builders": {
    "returns": ["$H/notes/returns"],
    "repos": ["$R"],
    "packets": ["$R/packets", "$H/notes/returns"],
    "scanRoot": "$H/code",
    "days": 14,
    "silentHours": 3,
    "every": 30
  },
  "hubs": {
    "atlas": {
      "label": "Atlas",
      "sessionMatch": "^atlas$",
      "state": { "kind": "kv", "path": "$H/notes/hub/state.txt" },
      "tasks": { "kind": "pipe", "path": "$H/notes/backlog.md", "waitingStatuses": ["waiting"], "activeStatuses": ["doing", "handed-off"], "yourOwner": "you", "yourStatuses": ["open"] },
      "relays": { "dir": "$H/notes/hub", "glob": "relay-*.md" },
      "returns": ["$H/notes/returns"],
      "relayAt": [60, 90],
      "commands": { "s": { "label": "status", "send": "/hub status" }, "r": { "label": "relay", "send": "/hub relay" } }
    }
  }
}
EOF

RUN="HOME=\"$H\" REXDECK_CONFIG=\"$DEMO/config.json\" node \"$CLI\""
echo "demo world ready in examples/demo (5 fake sessions running as sleep processes)"
echo
echo "view it:"
echo "  $RUN builders"
echo "  $RUN hub atlas"
echo "  $RUN context c3e5a7b9-0000-4000-8000-000000000003"
echo
echo "stop the fake sessions:  sh examples/demo.sh --stop"
