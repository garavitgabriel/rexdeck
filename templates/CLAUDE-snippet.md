<!--
  Paste the section below into the CLAUDE.md of a repo your builders work in (or into a skill they load).
  It tells a builder session to report back in the format the rexdeck builders board reads.
  Change the returns folder if your config's "builders.returns" names another one.
-->
## When you finish a packet

When your task came from a packet (a file under `packets/`), finish by writing a return file before you stop,
even if the work is incomplete:

- Write it to `~/.local/share/rexdeck/returns/`, named `<YYYY-MM-DD>-<packet id>-return.md`.
- Start it with this frontmatter, filled in: `title: Builder return — <packet id> <short title>`,
  `type: builder-return`, `returned_at: <YYYY-MM-DD HH:MM:SS>`, `repo: <repo folder name>`,
  `branch: <your branch>`, `packet: <the packet's packet: value>`.
- Then four sections, one bullet per item, `- none` when empty: `## Shipped` (what landed, with commits),
  `## Deviations from the plan`, `## Unilateral decisions` (calls you made without asking), and
  `## Open questions` (only what needs a person to decide; each one marks the packet as needing them).
- Commit your work on your branch first. Do not push or merge unless the packet says so.

If you run packets with `/goal` (optional), writing this file is part of the goal: the goal is not done until it exists.
