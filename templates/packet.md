---
status: open
packet: r1-01
run: r1
branch: r1/01-example-task
worktree: ../myrepo-wt/r1-01-example-task
chief: My Chief
launch: git worktree add ../myrepo-wt/r1-01-example-task -b r1/01-example-task && cd ../myrepo-wt/r1-01-example-task && claude -n 'myrepo r1-01 builder' -- 'Do the packet at packets/r1/01-example-task.md (read it first). When done, write a return file as CLAUDE.md says.'
---
<!--
  A packet: one task for one builder session, on one branch. Save it inside the repo it builds in, one folder
  per run: packets/r1/01-example-task.md. Then add that repo's packets folder to "builders.packets" in
  ~/.config/rexdeck/config.json so the builders board shows one card per packet.

  Frontmatter (keep it plain `key: value`, no comments on those lines; they would become part of the value):
    status    open while it runs; `merged` or `closed` marks it done by hand
    packet    the id; a return file's `packet:` must match it (default: the file name)
    run       the run it belongs to (default: the folder name)
    branch    the builder's branch; required, a packet without one is skipped
    worktree  where the worktree goes, relative to the repo
    chief     the Claude session name of the session that wrote the packet (its status shows on the card)
    launch    the shell line the board runs on `l`: make the worktree, cd in, start Claude with the task.
              Optional: if you use /goal, start the task with `/goal ` so the session runs until it is done.

  The first heading below becomes the card's title. The board reads the four sections by name.
-->
# Example: one line that says what this packet builds

## Why
One or two sentences: the problem, and who has it. The board shows the first sentence on the card.

## What to build
1. The first change, concrete enough that a fresh session can do it without asking.
2. The second change.

## Files
src/example.ts (new), README.md (one section only). Name what the builder must not touch, too.

## Done when
- `npm test` passes.
- A check anyone can run, with the output the builder should show.
