---
title: Builder return — r1-01 example task
type: builder-return
returned_at: 2026-01-31 17:05:00
repo: myrepo
branch: r1/01-example-task
packet: r1-01
---
<!--
  A return file: what a builder writes when it finishes, into the returns folder named in
  "builders.returns" of ~/.config/rexdeck/config.json (rexdeck init makes ~/.local/share/rexdeck/returns).
  The file name must contain "return" and end in .md, for example 2026-01-31-r1-01-example-task-return.md.

  Frontmatter (plain `key: value` lines):
    title        shown on the card ("Builder return — " is dropped)
    type         builder-return
    returned_at  YYYY-MM-DD HH:MM:SS, local time
    repo         the repo's folder name
    branch       the branch the work is on; joins the return to its worktree
    packet       the packet's id; joins the return to its packet card

  Sections: one bullet per item. A bullet that is just `none` counts as empty.
  A bullet under What is left (the goal was not met) turns the card to NEEDS YOU. Open questions keep a finished
  card at GOAL DONE and show in its YOUR MOVE line; the other sections are notes to read.
-->
## Shipped
- One line per thing that landed, with the commit or file.

## Deviations from the plan
- none

## Unilateral decisions
- none

## What is left
- none (only when the goal was not met: what is still to do)

## Open questions
- none
