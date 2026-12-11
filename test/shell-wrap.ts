// Round-trip: the wrapped lines, run by bash with cd/git/claude stubbed to print their words, give the same words.
import { execFileSync } from "node:child_process"
import { shellWrap } from "../src/launch-line.ts"
const cmds = [
  `cd ~/code/"Shop Docs" && git fetch -q origin && git worktree add --no-track -b r3-receipts-export ../shop-docs-r3 origin/main && cd ../shop-docs-r3 && claude "/goal [R3] /home/me/Notes Vault/handoffs/2026-01-01-r3-receipts-export.md"`,
  `cd /tmp/shop && git worktree add ../shop-wt/r1-03-receipts -b r1/03-receipts && cd ../shop-wt/r1-03-receipts && claude -n 'shop r1-03 builder' -- '/goal Do the packet at packets/r1/03-receipts.md and keep going until every check named in it passes, then write the return'`,
  `cd x && claude "/goal say \\"hi\\" and \\$HOME stays literal with a long tail aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"`,
  `cd averyveryveryveryveryveryveryveryveryveryveryveryveryveryveryverylongunquotedpathwithoutspaces && claude -- 'x'`,
]
const stub = `p(){ printf '[%s]' "$@"; echo; }; cd(){ p cd "$@"; }; git(){ p git "$@"; }; claude(){ p claude "$@"; };`
const run = (src: string) => execFileSync("bash", ["-c", stub + "\n" + src], { encoding: "utf8" })
let bad = 0, n = 0
for (const c of cmds) for (let w = 16; w <= 120; w += 7) {
  n++
  const lines = shellWrap(c, w)
  const tooWide = lines.find((l) => l.length > Math.max(16, w))
  const a = run(c), b = run(lines.join("\n"))
  if (a !== b || tooWide) { bad++; if (bad < 4) console.log("BAD w=" + w, tooWide ? "too wide: " + tooWide : "", "\n" + lines.join("\n") + "\n" + a + b) }
}
console.log(`${n - bad}/${n} round-trips ok`); process.exit(bad ? 1 : 0)
