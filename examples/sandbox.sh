#!/bin/sh
# fixture.sh — builds a throwaway "chief + builders" sandbox to exercise builders.ts.
# Everything lives in ./fixture (delete it any time). No GitHub, no network.
#   sh fixture.sh            → fresh sandbox
#   node builders.ts --repo fixture/demo-app --returns fixture/returns --days 30
set -e
cd "$(dirname "$0")"; mkdir -p sandbox; cd sandbox
rm -rf fixture && mkdir -p fixture/returns
R="$PWD/fixture/demo-app"
git init -q -b main "$R" && cd "$R"
git config user.email demo@example.com && git config user.name demo
echo "# demo app" > README.md && git add . && git commit -qm "init"

wt() { git worktree add -q -b "$1" "$R-wt/$2" main; }
commit() { (cd "$R-wt/$1" && echo "$2" >> "$1.txt" && git add . && git commit -qm "$2"); }
now() { date '+%Y-%m-%d %H:%M:%S'; }

# 1. Returned with open questions + a unilateral decision  → NEEDS YOU
wt batch-1-auth b1 && commit b1 "auth: add session refresh"
cat > "$PWD/../returns/$(date +%F)-batch-1-auth-builder-return.md" <<EOF
---
title: Builder return — batch 1, auth refresh
type: builder-return
returned_at: $(now)
repo: demo-app
branch: batch-1-auth
delta: yes
---
## Shipped
- Session refresh endpoint + tests.
## Deviations from the plan
- Used a 15-minute token instead of 30 (the plan's number broke the existing test).
## Unilateral decisions
- Kept the old cookie name so mobile clients don't log out.
## Open questions
- Should refresh rotate the token every time, or only after 50% of its life?
- Is it OK that logout no longer clears other devices?
EOF

# 2. Returned clean, nothing open                         → IN FLIGHT (no flags)
wt batch-2-copy b2 && commit b2 "copy: tighten onboarding text"
cat > "$PWD/../returns/$(date +%F)-batch-2-copy-builder-return.md" <<EOF
---
title: Builder return — batch 2, onboarding copy
type: builder-return
returned_at: $(now)
repo: demo-app
branch: batch-2-copy
---
## Shipped
- Onboarding copy, 3 screens.
## Open questions
- none
EOF

# 3. Work in the worktree, no return, no session, old     → SILENT
wt batch-3-billing b3 && commit b3 "billing: wip"
(cd "$R-wt/b3" && echo "half done" > notes.txt)
touch -t "$(date -v-6H +%Y%m%d%H%M)" "$R-wt/b3/notes.txt" 2>/dev/null || true
(cd "$R-wt/b3" && GIT_COMMITTER_DATE="$(date -v-6H)" git commit -q --amend --no-edit --date="$(date -v-6H)")

# 4. Nothing ahead, clean                                  → CLEAN UP
wt batch-4-abandoned b4

# 5. Returned with blockers only as an orphan (no worktree) → ✉ RETURN
cat > "$PWD/../returns/$(date +%F)-batch-5-search-builder-return.md" <<EOF
---
title: Builder return — batch 5, search index (never got a worktree)
type: builder-return
returned_at: $(now)
repo: demo-app
branch: batch-5-search
---
## Unilateral decisions
- Skipped the reindex job; it needs prod credentials.
## Open questions
- Who owns the search credentials?
EOF

echo "sandbox ready: $R (+ worktrees in $R-wt, returns in fixture/returns)"
