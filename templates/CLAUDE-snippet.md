<!--
  Paste the section below into the CLAUDE.md of a repo your builders work in (or into a skill they load).
  It tells a builder session to report back in the format the rexdeck builders board reads.
  Change the returns folder if your config's "builders.returns" names another one.
-->
## When you finish a packet

When your task came from a packet (a file under `packets/`), finish by writing a return file before you stop,
even if the work is incomplete:

- Write it to `~/.local/share/rexdeck/returns/`, named `<YYYY-MM-DD>-<packet id>-return.md`.
- Fill in this shape. Keep the `---` lines: they mark the frontmatter, and without them nothing is read.

  ```md
  ---
  title: Builder return — <packet id> <short title>
  type: builder-return
  returned_at: <YYYY-MM-DD HH:MM:SS>
  repo: <repo folder name>
  branch: <your branch>
  packet: <the packet's packet: value>
  ---
  ## Shipped
  - <what landed, with commits>

  ## Deviations from the plan
  - none

  ## Unilateral decisions
  - <calls you made without asking, or none>

  ## What is left
  - <only if the goal was not met: what is still to do; this marks the packet as needing a person, or none>

  ## Open questions
  - <what a person should decide before merging; shown on the finished card, or none>
  ```
- One bullet per item, `- none` when a section is empty.
- Commit your work on your branch first. Do not push or merge unless the packet says so.

If you run packets with `/goal` (optional), writing this file is part of the goal: the goal is not done until it exists.
