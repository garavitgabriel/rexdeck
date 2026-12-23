// markdownToHtml(): the two fixture pages as a whole, what may never get through, and one case per rule.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { headings } from "../src/md-outline.ts"
import { cleanHtml, markdownToHtml } from "../src/md-html.ts"

let bad = 0
const ok = (name: string, pass: boolean, got: unknown = "") => {
  if (!pass) bad++
  console.log(pass ? `ok    ${name}` : `FAIL  ${name}\n      got ${JSON.stringify(got)}`)
}
/** What a page has between <main> and </main>. */
const main = (source: string) => markdownToHtml(source).split("<main>\n")[1]!.split("</main>")[0]!
/** The body of `source` is exactly `want`. */
const is = (name: string, source: string, want: string) => { const got = main(source).trimEnd(); ok(name, got === want, got) }
const p = (name: string, source: string, want: string) => is(name, source, `<p>${want}</p>`)
const count = (s: string, what: RegExp) => s.match(what)?.length ?? 0

// ── the fixtures ──
for (const [file, cell, code] of [["brief.md", "<td>Search index rebuild</td><td>Priya</td>", 'class="language-ts">export const limits'], ["plan.md", "<td>Checkout rework</td><td>Mateo</td>", 'class="language-sh">npm run typecheck &amp;&amp; npm test']] as const) {
  const source = readFileSync(join(import.meta.dirname, "fixtures/docs", file), "utf8"), page = markdownToHtml(source)
  ok(`${file}: one whole document`, page.startsWith("<!doctype html>\n<html>") && page.endsWith("</html>\n") && ["<html", "<head>", "<body>", "<main>", "</main>", "</body>", "</html>"].every((t) => page.split(t).length === 2))
  ok(`${file}: its table is a <table>`, /<table>\n<tr><th>(?:Packet|Item)<\/th>/.test(page) && page.includes(cell))
  ok(`${file}: its code is a <pre><code with its language`, page.includes("<pre><code") && page.includes(code))
  const heads = headings(source.replace(/<!--[\s\S]*?-->/g, "")), ids = [...page.matchAll(/<h\d id="([^"]+)">/g)].map((m) => m[1])
  ok(`${file}: every heading has its id`, ids.length === heads.length && heads.length >= 3 && ids[0] === heads[0]!.text.toLowerCase().replaceAll(" ", "-"), ids)
  const text = page.split("</style>")[1]!.replace(/<pre>[\s\S]*?<\/pre>|<code>.*?<\/code>/g, "").replace(/<[^>]*>/g, "")
  const marks = text.match(/\*|__|~~|`|^\s*#|\|\s*:?-|^\s*(?:[-+]|\d+\.) |\[[ xX]?\]|\]\(|\[\[|^\s*>|^---|<!--|-->/m)
  ok(`${file}: no markdown markers in the text`, !marks && text.length > 300, marks?.[0])
  ok(`${file}: frontmatter is a table above the page`, page.indexOf("<tr><th>owner</th><td>sam</td></tr>") > 0 && page.indexOf("<tr><th>owner</th>") < page.indexOf("<h1"))
  ok(`${file}: no script, and nothing to load`, !/<script|<link|@import|url\(|src=/i.test(page))
}
ok("brief.md: its comments are left out, as in the terminal", !/nightly job, do not edit|nobody should see/.test(markdownToHtml(readFileSync(join(import.meta.dirname, "fixtures/docs/brief.md"), "utf8"))))

// ── safety ──
/** The tags a page may have, with their attributes; anything else came through from the source. */
const TAG = /<(?:\/?(?:p|h[1-6]|ul|ol|li|blockquote|pre|code|table|tr|th|td|strong|em|del|a|div)|br|hr|(?:h[1-6]) id="[^"<>]*"|a href="[^"<>]*"|img src="[^"<>]*" alt="[^"<>]*"(?: title="[^"<>]*")?|li class="task"|input type="checkbox" disabled(?: checked)?|code class="language-[^"<>]*"|div class="scroll(?: front)?"|ol start="\d+"|t[hd] style="text-align:(?:left|center|right)")>/g
const stray = (html: string) => html.replace(TAG, "").match(/<[\s\S]{0,40}/)?.[0]
const evil = markdownToHtml("# t\n\n<script>alert(1)</script>\n\n[x](javascript:alert(1))\n")
ok("a <script> in the source is text, not a tag", !/<script/i.test(evil) && evil.includes("&lt;script&gt;alert(1)&lt;/script&gt;"))
ok("[x](javascript:…) is no link: its text stays", !/javascript:/i.test(evil) && evil.includes("<p>x</p>"))
p("raw HTML is shown as text", '<b onclick="x()">hi</b> <img src=x onerror=alert(1)>', "&lt;b onclick=&quot;x()&quot;&gt;hi&lt;/b&gt; &lt;img src=x onerror=alert(1)&gt;")
for (const to of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "<java\tscript:alert(1)>", "< javascript:alert(1)>", "<\u0001javascript:alert(1)>", "javascript\\:alert(1)", "data:text/html,x", "<DATA:text/html;base64,PHM+>", "vbscript:x"])
  ok(`no link and no image to ${JSON.stringify(to)}`, main(`[x](${to})`) === "<p>x</p>\n" && main(`![x](${to})`) === "<p>x</p>\n", main(`[x](${to}) ![x](${to})`))
p("no link to <javascript://…>", "<javascript://%0aalert(1)>", "javascript://%0aalert(1)")
p("a wiki link named like a scheme is a file", "[[javascript:alert(1)]]", '<a href="javascript%3Aalert(1).md">javascript:alert(1)</a>')
p("an entity in a target stays one", "[x](javascript&#58;alert(1))", '<a href="javascript&amp;#58;alert(1)">x</a>')
const quote = '"><script>x</script>'
for (const [where, source] of Object.entries({
  "a link's target": `[a](<x${quote.replace(/[<>]/g, "")}onclick=y>) [a](x"onclick="y)`, "an image": `![${quote}](a"b "t'<i>")`, "a code block's language": "```" + quote + "\n" + quote + "\n```", "a heading": `# ${quote} "a"`,
  "a table": `| ${quote} |\n|---|\n| ${quote} |`, "frontmatter": `---\nkey: ${quote}\n${quote}: x\n---\n`, "a code span": `\`${quote}\``, "an address": `<https://x.io/"onclick="y> https://x.io/"onclick="y`, "a wiki link": `[[a"b|${quote}]] [[${quote}.png]] ![[a"b.png]]`,
  "a list, a quote": `- ${quote}\n\n> ${quote}`, "a text too long to read marks in": quote + " word".repeat(5000),
})) ok(`nothing gets out of ${where}`, !stray(main(source)), stray(main(source)))
ok("nothing gets out of the title", markdownToHtml("x", { title: "</title><script>" }).includes("<title>&lt;/title&gt;&lt;script&gt;</title>"))
p("the marks inline() uses itself can't be forged", "a \uE0000\uE001 `<b>` \uE002", "a 0 <code>&lt;b&gt;</code>")

// ── one by one ──
is("headings have the ids of md-outline.ts, a second one of a name -1", "# What's *new*?\n## A `b` [c](d)\n## Part\n### Part", '<h1 id="whats-new">What&#39;s <em>new</em>?</h1>\n<h2 id="a-b-c">A <code>b</code> <a href="d">c</a></h2>\n<h2 id="part">Part</h2>\n<h3 id="part-1">Part</h3>')
p("bold, italic, both, strikethrough", "**a** __b__ *c* _d_ ***e*** ~~f~~", "<strong>a</strong> <strong>b</strong> <em>c</em> <em>d</em> <em><strong>e</strong></em> <del>f</del>")
p("one inside the other", "**a *b* c** *a **b***", "<strong>a <em>b</em> c</strong> <em>a <strong>b</strong></em>")
p("marks that are text", "2 * 3 * 4, snake_case_name, \\*no\\*, **open", "2 * 3 * 4, snake_case_name, *no*, **open")
p("bold around code and a link", "**see `a*b` and [c](d.md)**", '<strong>see <code>a*b</code> and <a href="d.md">c</a></strong>')
p("inline code", "`` a`b `` and `<i>`", "<code>a`b</code> and <code>&lt;i&gt;</code>")
is("fenced code", "~~~\n**a**\n\n<b>\n~~~", "<pre><code>**a**\n\n&lt;b&gt;\n</code></pre>")
p("links: a title, spaces, ( ) in the address, an anchor", '[a](b.md "T") [c](<my notes.md>) [d](https://x.io/y_(z)) [e](#top)', '<a href="b.md">a</a> <a href="my notes.md">c</a> <a href="https://x.io/y_(z)">d</a> <a href="#top">e</a>')
p("addresses in the text", "see https://x.io/a_b_c, <https://y.io> or **https://z.io**.", 'see <a href="https://x.io/a_b_c">https://x.io/a_b_c</a>, <a href="https://y.io">https://y.io</a> or <strong><a href="https://z.io">https://z.io</a></strong>.')
p("a file at a line is a link to the file", "[a](cli.ts:42) [b](../src/x.ts:4:2) [c](v1.2:notes.md)", '<a href="cli.ts">a</a> <a href="../src/x.ts">b</a> <a href="./v1.2:notes.md">c</a>')
p("images, also as a link", '![a "b"](c.png "T") [![d](e.png)](f.md)', '<img src="c.png" alt="a &quot;b&quot;" title="T"> <a href="f.md"><img src="e.png" alt="d"></a>')
p("wiki links", "[[Second note]] [[plans/q3#The goals|goals]] [[a.md]] [[#Part One]] ![[x y.png]]", '<a href="Second%20note.md">Second note</a> <a href="plans/q3.md#the-goals">goals</a> <a href="a.md">a.md</a> <a href="#part-one">#Part One</a> <img src="x%20y.png" alt="x y.png">')
is("lists in lists", "- a\n  - b\n    1. c\n- d", "<ul>\n<li>a\n<ul>\n<li>b\n<ol>\n<li>c</li>\n</ol></li>\n</ul></li>\n<li>d</li>\n</ul>")
is("a list from 3 on, with paragraphs", "3. a\n\n   b\n4. c", '<ol start="3">\n<li><p>a</p>\n<p>b</p></li>\n<li><p>c</p></li>\n</ol>')
is("a task list", "- [ ] a\n- [x] b", '<ul>\n<li class="task"><input type="checkbox" disabled>a</li>\n<li class="task"><input type="checkbox" disabled checked>b</li>\n</ul>')
is("a quote with a list in it", "> a\n>\n> - b", "<blockquote>\n<p>a</p>\n<ul>\n<li>b</li>\n</ul>\n</blockquote>")
is("a table: columns to the side they say, a | in a cell", "| a | b | c |\n|:--|:-:|--:|\n| 1 | x \\| y | **3** |", '<div class="scroll"><table>\n<tr><th style="text-align:left">a</th><th style="text-align:center">b</th><th style="text-align:right">c</th></tr>\n<tr><td style="text-align:left">1</td><td style="text-align:center">x | y</td><td style="text-align:right"><strong>3</strong></td></tr>\n</table></div>')
is("a rule", "a\n\n---\n\nb", "<p>a</p>\n<hr>\n<p>b</p>")
p("hard line breaks, bold going on over one", "a  \nb\\\n**c  \nd** e\nf", "a<br>\nb<br>\n<strong>c<br>\nd</strong> e f")
is("frontmatter: a list under its key, a comment, an empty value", "---\n# no\ntags:\n  - a\n  - b\nurl: https://x.io\nend:\n---\nx", '<div class="scroll front"><table>\n<tr><th>tags</th><td>- a<br>- b</td></tr>\n<tr><th>url</th><td>https://x.io</td></tr>\n<tr><th>end</th><td></td></tr>\n</table></div>\n<p>x</p>')
is("a page that opens with a rule has no frontmatter", "---\n\na\n\n---", "<hr>\n<p>a</p>\n<hr>")
is("Windows line ends and a byte order mark", "\uFEFF# a\r\n\r\nb\r\n", '<h1 id="a">a</h1>\n<p>b</p>')
is("an empty file", "", "")
ok("the title: the one given, else the first heading", markdownToHtml("# A *b*", { title: "T" }).includes("<title>T</title>") && markdownToHtml("x\n# A *b*").includes("<title>A b</title>"))
ok("light and dark, a column of 72 characters, tables that scroll", ["prefers-color-scheme: dark", "max-width: 72ch", ".scroll { overflow-x: auto", 'name="viewport"'].every((t) => markdownToHtml("").includes(t)))

// ── copied out of the page: cleanHtml() ──
/** All it may write: no class, no id, no colours, and a style only on code and cells. */
const CLEAN = /<(?:\/?(?:p|h[1-6]|ul|ol|li|blockquote|strong|em|s|table|thead|tbody|tr)|\/(?:pre|code|t[hd]|a)|br|hr|(?:pre|code) style="font-family: monospace"|t[hd](?: (?:col|row)span="\d+")* style="border: 1px solid #999; padding: 4px 8px"|a href="[^"<>]*"|ol start="\d+")>/g
const strayCopy = (html: string) => html.replace(CLEAN, "").match(/<[\s\S]{0,40}/)?.[0]
const copy = (name: string, html: string, want: string) => { const got = cleanHtml(html).trim(); ok(`copied: ${name}`, got === want && !strayCopy(got), got) }
/** Without the styles, which are the same everywhere. */
const plain = (html: string) => cleanHtml(html).replace(/ style="[^"]*"/g, "").trim()
{
  const brief = cleanHtml(main(readFileSync(join(import.meta.dirname, "fixtures/docs/brief.md"), "utf8")))
  ok("copied brief.md: no color, background, class= or var(", !/color|background|class=|var\(/i.test(brief), brief.match(/.{20}(?:color|background|class=|var\().{20}/i)?.[0])
  ok("copied brief.md: headings, bold, tables, code and links are kept", ["<h1>", "<h2", "<h3", "<strong", "<em", "<table", "<thead>", "<pre", "<ol>", "<blockquote>", "<hr>", '<a href="https://status.example.com/'].every((t) => brief.includes(t)), brief.slice(0, 200))
  ok("copied brief.md: a nested list is a <ul> in an <li>", /<li>(?:(?!<\/li>)[\s\S])*<ul>\s*<li>raise it for one night first<\/li>/.test(brief))
  ok("copied brief.md: only the tags a document needs", !strayCopy(brief), strayCopy(brief))
  ok("copied brief.md: its frontmatter is a plain table of two columns", plain(main(readFileSync(join(import.meta.dirname, "fixtures/docs/brief.md"), "utf8"))).startsWith("<table>\n<tbody>\n<tr><td>owner</td><td>sam</td></tr>\n<tr><td>status</td><td>draft</td></tr>\n"))
}
copy("a task list has \u2610 and \u2611 as text", main("- [ ] a\n- [x] b"), "<ul>\n<li>\u2610 a</li>\n<li>\u2611 b</li>\n</ul>")
copy("also in a list with paragraphs, as a browser writes it", '<li class="task"><input type="checkbox" disabled="" checked=""><p>b</p>\n<p>c</p></li>', "<li><p>\u2611 b</p>\n<p>c</p></li>")
copy("a <script> in the source is still text", main("<script>alert(1)</script>"), "<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>")
copy("lists in lists, a list from 3 on", main("3. a\n   - b\n     - c\n4. d"), '<ol start="3">\n<li>a\n<ul>\n<li>b\n<ul>\n<li>c</li>\n</ul></li>\n</ul></li>\n<li>d</li>\n</ol>')
copy("emphasis, a link as it is written, an image as its text", main("**a** *b* ~~c~~ [d](e.md#f) ![g](h.png)"), '<p><strong>a</strong> <em>b</em> <s>c</s> <a href="e.md#f">d</a> g</p>')
copy("a code block without the line after it", main("```ts\na < b\n\n  c\n```"), '<pre style="font-family: monospace"><code style="font-family: monospace">a &lt; b\n\n  c</code></pre>')
{
  const want = "<table>\n<thead>\n<tr><th>a</th><th>b</th></tr>\n</thead>\n<tbody>\n<tr><td>1</td><td></td></tr>\n</tbody>\n</table>"
  const ours = plain(main("| a | b |\n|:-:|--:|\n| 1 | |")), browser = plain('<div class="scroll"><table>\n<tbody><tr><th style="text-align:center">a</th><th style="text-align:right">b</th></tr>\n<tr><td style="text-align:center">1</td><td></td></tr>\n</tbody></table></div>')
  ok("copied: a table has a head and a body, also with the <tbody> a browser adds", ours === want && browser === want, [ours, browser])
}
copy("what a selection leaves empty at its end is dropped", '<h2 id="a">A</h2>\n<p></p><ul><li></li></ul><div class="scroll"><table><tbody><tr><th></th></tr></tbody></table></div>', "<h2>A</h2>")
copy("buttons, scripts, styles and comments are dropped with what is in them", '<p>a</p><!-- b --><button type="button">Copy page</button><script nonce="x">if (a < b) "</p>"</script><style>p { color: red }</style>', "<p>a</p>")
copy("a page that isn't ours: b, i, colours, handlers, text in a <div>", '<div class="x" style="color:red" onclick="x()">one <b style="background:#000">two</b><div>three</div></div><font color="red"><i id="y">four</i></font>', "<p>one <strong>two</strong></p>\n<p>three</p>\n<em>four</em>")
copy("a > in an attribute, a tag that isn't closed, one that closes nothing, a lone <", '<p title="a > b" data-x=\'"\'>1 < 2</b> <em>3', "<p>1 &lt; 2 <em>3</em></p>")
for (const to of ["javascript:alert(1)", " JaVa\tScript:alert(1)", "javascript&#58;alert(1)", "java&#x0a;script&colon;alert(1)", "data:text/html,x", "vbscript:x"]) copy(`no link to ${JSON.stringify(to)}`, `<a href="${to}">x</a>`, "x")
for (const [where, source] of Object.entries({ "a link": `[a](<x"onclick=y>) [a](x"onclick="y)`, "an image": `![${quote}](a"b "t'<i>")`, "a code block": "```" + quote + "\n" + quote + "\n```", "a heading": `# ${quote}`, "a table": `| ${quote} |\n|---|\n| ${quote} |`, "frontmatter": `---\nkey: ${quote}\n${quote}: x\n---\n`, "a list, a quote": `- ${quote}\n\n> ${quote}` })) {
  const got = cleanHtml(main(source))
  ok(`copied: nothing gets out of ${where}`, !strayCopy(got) && !/<script/i.test(got) && got.length > 10, strayCopy(got))
}
ok("a scheme that is asked for is on the root, by default there is none", markdownToHtml("", { theme: "light" }).includes('\n<html data-theme="light">\n') && markdownToHtml("", { theme: "dark" }).includes('\n<html data-theme="dark">\n') && markdownToHtml("").includes("\n<html>\n"))

// ── slow ones: 2 MB of marks that never close ──
const start = Date.now()
for (const s of ["word *a [b ".repeat(180_000), ("**a _b [c `d ~~e ".repeat(1100) + "\n\n").repeat(100), ("*a_ _b* ".repeat(2400) + "\n\n").repeat(100), "> ".repeat(900_000), "- ".repeat(900_000)]) markdownToHtml(s)
ok("2 MB of marks that never close take no more than a few seconds", Date.now() - start < 10_000, Date.now() - start)

console.log(bad ? `${bad} failed` : "all ok"); process.exit(bad ? 1 : 0)
