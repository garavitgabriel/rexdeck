// headings(), links() and anchorOf() on one page that has a bit of everything, and on the odd cases one by one.
import { anchorOf, headings, links } from "../src/md-outline.ts"

let bad = 0
const check = (name: string, got: unknown, want: unknown) => {
  const a = JSON.stringify(got), b = JSON.stringify(want), ok = a === b
  if (!ok) bad++
  console.log(ok ? `ok    ${name}` : `FAIL  ${name}\n      got  ${a}\n      want ${b}`)
}

const page = `---
title: "[no](front.md)"
# no: a comment
---
# Quarterly plan

See [a](../x/y.md#part) and <https://example.com/a?b=c>.

\`\`\`sh
# not a heading
[no](code.md) [[no]]
\`\`\`

## Next **steps** ##
- [b](#top), [site](https://example.com/x_(y) "A title")
- [[Second note]] and [[plans/q3#Goals|the goals]]

~~~~md
~~~
# still not a heading
~~~~
### \`run\` it
[c](my%20notes/day%201.md)
`
const from = "/home/me/docs/plan.md"

check("headings have their level and line; # lines in fences and frontmatter are left out", headings(page), [
  { level: 1, text: "Quarterly plan", line: 4 },
  { level: 2, text: "Next steps", line: 13 },
  { level: 3, text: "run it", line: 21 },
])
const all = links(page, from), by = (text: string) => all.find((l) => l.text === text)
check("a file link: resolved path, anchor split off", by("a"), { text: "a", target: "../x/y.md#part", kind: "file", path: "/home/me/x/y.md", anchor: "part", line: 6 })
check("an <https://…> autolink is a url", by("https://example.com/a?b=c"), { text: "https://example.com/a?b=c", target: "https://example.com/a?b=c", kind: "url", line: 6 })
check("a url, with ( ) in it and a title after it", by("site"), { text: "site", target: "https://example.com/x_(y)", kind: "url", line: 14 })
check("[b](#top) is an anchor", by("b"), { text: "b", target: "#top", kind: "anchor", anchor: "top", line: 14 })
check("a wiki link is the .md file beside the page", by("Second note"), { text: "Second note", target: "Second note", kind: "file", path: "/home/me/docs/Second note.md", line: 15 })
check("a wiki link with a heading and its own text", by("the goals"), { text: "the goals", target: "plans/q3#Goals", kind: "file", path: "/home/me/docs/plans/q3.md", anchor: "Goals", line: 15 })
check("%20 is decoded", by("c"), { text: "c", target: "my%20notes/day%201.md", kind: "file", path: "/home/me/docs/my notes/day 1.md", line: 22 })
check("links in fences and frontmatter are left out", all.map((l) => l.text), ["a", "https://example.com/a?b=c", "b", "site", "Second note", "the goals", "c"])

const targets = (s: string) => links(s, from).map((l) => [l.kind, l.path ?? l.target])
const one = (s: string) => links(s, from).map((l) => [l.text, l.target, l.line])
check("nothing in an empty file", [headings(""), links("", from)], [[], []])
check("#tag is no heading, seven # are none, an empty one is", headings("#tag\n####### x\n##\n  ## in\n    ## code"), [{ level: 2, text: "", line: 2 }, { level: 2, text: "in", line: 3 }])
check("a heading shows its link's text", headings("# See [the *plan*](p.md) and [[a|b]], snake_case_name").map((h) => h.text), ["See the plan and b, snake_case_name"])
check("--- without an end is no frontmatter", headings("---\n# a\n").length, 1)
check("a fence that never closes runs to the end", [headings("```\n# a\n"), links("```\n[a](b)\n", from)], [[], []])
check("a fence in a list item", links("- x\n    ```\n    [a](b)\n    ```\n  [c](d)", from).map((l) => l.text), ["c"])
check("Windows line ends", [headings("# a\r\n\r\n## b\r\n"), one("x\r\n[a](b.md)\r\n")], [[{ level: 1, text: "a", line: 0 }, { level: 2, text: "b", line: 2 }], [["a", "b.md", 1]]])
check("links in code spans, escaped links and images are not links", links("`[a](b)` ``[[c]]`` \\[d](e) ![f](g.png) ![[h.png]]", from), [])
check("a stray backtick hides no link in the next item", one("- it`s [a](b)\n- it`s [c](d)"), [["a", "b", 0], ["c", "d", 1]])
check("link text that wraps, with code in it", one("see\nthe [long\n`text`](a.md) and [b](c)"), [["long text", "a.md", 1], ["b", "c", 2]])
check("an image that is a link", one("[![logo](l.png)](https://x.io)"), [["logo", "https://x.io", 0]])
check("a wiki link in a table", one("| [[a\\|b]] | [c](d) |"), [["b", "a", 0], ["c", "d", 0]])
check("[[name.md]] gets no second .md, [[#part]] is an anchor", targets("[[a.md]] [[#part]]"), [["file", "/home/me/docs/a.md"], ["anchor", "#part"]])
check("a file with a line number is a file, mailto: is a url", targets("[a](cli.ts:42) [b](mailto:x@y.z)"), [["file", "/home/me/docs/cli.ts:42"], ["url", "mailto:x@y.z"]])
check("an absolute path, <a path with spaces>, a bad % code", targets("[a](/etc/hosts) [b](<my notes.md>) [c](100%.md)"), [["file", "/etc/hosts"], ["file", "/home/me/docs/my notes.md"], ["file", "/home/me/docs/100%.md"]])

const anchors = (...names: string[]) => names.map(anchorOf)
check("an anchor: lower case, spaces to -, punctuation dropped", anchors("Next steps", "What's left?", "r4-06: links & headings", "`src/a_b.ts`"), ["next-steps", "whats-left", "r4-06-links--headings", "srca_bts"])
check("an anchor keeps other scripts and accents", anchors("Año 2026", "日本語 の 見出し", "🚀 Launch"), ["año-2026", "日本語-の-見出し", "-launch"])
check("an anchor of an anchor is itself", anchors("next-steps", ""), ["next-steps", ""])

console.log(bad ? `${bad} failed` : "all ok"); process.exit(bad ? 1 : 0)
