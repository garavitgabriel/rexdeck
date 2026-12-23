// HTML to markdown: the report and broken fixtures, one case per rule, and pages built to be awkward or slow.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { htmlToMarkdown as md } from "../src/html-md.ts"

const fixture = (f: string) => readFileSync(join(import.meta.dirname, "fixtures/html", f), "utf8")
let bad = 0
function ok(name: string, pass: () => boolean, got?: () => unknown) {
  let good = false, why = ""
  try { good = pass(); if (!good && got) why = "\n      got " + JSON.stringify(got()) } catch (e) { why = `\n      threw ${e}` }
  if (!good) bad++
  console.log((good ? "ok    " : "FAIL  ") + name + why)
}
/** The conversion of `html` is exactly `want` (without the newline at the end). */
const is = (name: string, html: string, want: string) => ok(name, () => md(html).replace(/\n$/, "") === want, () => md(html))
const returns = (name: string, html: () => string) => ok(name, () => typeof md(html()) === "string")

const source = fixture("report.html"), report = md(source)
ok("report: the title is a heading", () => report.startsWith("# Checkout latency: week 32\n"), () => report.slice(0, 80))
ok("report: a link is [text](href)", () => report.includes("[pull request 118](https://example.com/pulls/118?tab=files&w=1)"))
ok("report: the table has its header and separator lines", () => report.includes("\n| Step | Before | After |\n| --- | --- | --- |\n| Load cart | 120 ms | 95 ms |\n"))
ok("report: pre keeps its lines, indent and blank line", () => report.includes("```sh\nfor run in 1 2 3; do\n  k6 run --vus 50 checkout.js\n\n  sleep 30\ndone\n```"))
ok("report: &amp; is &", () => source.includes("cart &amp; pricing") && report.includes("*cart & pricing*") && !report.includes("&amp;"))
ok("report: nested list", () => report.includes("- One pricing call per cart\n  1. Prices are read in a batch\n  2. Discounts are applied **once**\n- The tax"))
ok("report: no < anywhere", () => !report.includes("<"))
ok("report: nothing from script, style, svg or comments", () =>
  ["SCRIPT", "STYLE", "SVG", "COMMENT"].every((m) => source.includes(m + "-MARKER") && !report.includes(m + "-MARKER")) && !/document\.write|system-ui|from a script/.test(report))
ok("report: at most one blank line in a row", () => !report.includes("\n\n\n"))

returns("broken.html returns", () => fixture("broken.html"))
ok("broken.html: the text is all there, without tags", () => {
  const out = md(fixture("broken.html"))
  return ["# Half a report", "## Not closed", "[a link](https://example.com/a?b=1&c=2)", "3 < 4 and a <- arrow", "  - two a\n- three", "| a | b |", "[image: chart]", "[button: Send]", "Last words"]
    .every((t) => out.includes(t)) && !/<\/?[a-z]/i.test(out)
}, () => md(fixture("broken.html")))
is("empty string", "", "")
is("the string <", "<", "<")

is("title is left out when there is an h1", "<title>T</title><h1>Real</h1><p>x", "# Real\n\nx")
is("head without </head>", "<head><title>T</title><meta charset=utf-8><body><p>x", "# T\n\nx")
is("h1 to h6", "<h1>a</h1><h3>b</h3><h6>c</h6>", "# a\n\n### b\n\n###### c")
is("a heading ends with the block around it", "<div><h2>a</div>b", "## a\n\nb")
is("br is a hard break, two are a new paragraph", "<p>a<br>b<br><br>c", "a\\\nb\n\nc")
is("containers break blocks and add nothing", "<div>a<section>b</section><nav>c</nav>d</div>", "a\n\nb\n\nc\n\nd")
is("spaces go outside the marker", "a<b> b </b>c<i></i> <s>d</s>", "a **b** c ~~d~~")
is("neighbours of one kind are one", "<b>a</b><strong>b</strong>", "**ab**")
is("emphasis beside and inside strong", "<b>a</b><i>b</i> <b><i>c</i> d</b>", "**a**_b_ **_c_ d**")
is("inline tags around blocks", "<b><p>a</p><p>b</p></b>", "**a**\n\n**b**")
is("code is not escaped, and holds backticks", "<code>a*b &lt;i&gt;</code> <code>x`y</code>", "`a*b <i>` `` x`y ``")
is("link without text, link without href, link target with spaces", '<a href="#x"></a><a>a</a> <a href="/b (1)">b</a>', "a [b](/b%20%281%29)")
is("link around an image", '<a href="/"><img alt="Logo" src="l.png"></a>', "[image: Logo](/)")
is("images and buttons", '<p><img alt="a &amp; b"><button><svg><title>no</title></svg> <b>Go</b></button><input type="submit"><input type="text" value="no">', "[image: a & b][button: Go][button: Submit]")
is("ordered list with a start, item text in p", '<ol start="9"><li><p>a</p><p>b</p><li>c</ol>', "9. a\n\n   b\n10. c")
is("list straight inside a list", "<ul><li>a</li><ul><li>b</li></ul><li>c</li></ul>", "- a\n  - b\n- c")
is("pre in a list and with backticks", "<ul><li>a<pre>```\nb</pre></ul>", "- a\n\n  ````\n  ```\n  b\n  ````")
is("quote with a list", "<blockquote>a<ul><li>b</ul></blockquote>c", "> a\n> - b\n\nc")
is("table without a header: the first row", "<table><tr><td>a<td>b<tr><td>c|d<td>e<br>f</table>", "| a | b |\n| --- | --- |\n| c\\|d | e f |")
is("table with th and spans", "<table><tr><th>a<th>b<th>c</tr><tr><td rowspan=2>1<td colspan=2>2<tr><td>3<td>4</table>", "| a | b | c |\n| --- | --- | --- |\n| 1 | 2 |  |\n|  | 3 | 4 |")
is("table: caption, text outside cells, a table in a cell", "<table><caption>Cap</caption>x<tr><td>a<table><tr><td>b<td>c</table>d<td>e</table>", "x\n\nCap\n\n| a b c d | e |\n| --- | --- |")
is("details and summary", "<details><summary>More</summary>text</details>", "**More**\n\ntext")

is("entities are decoded once", "&eacute;&#233;&#xE9; &mdash; &amp;lt; &#146; &nope; AT&T", "ééé — \\&lt; ’ \\&nope; AT&T")
is("entities that are not characters", "a&#0;b&#xD800;c&#99999999;d&#27;[31m", "a\ufffdb\ufffdc\ufffdd[31m")
is("a tag spelled in text is escaped", "<p>use &lt;div&gt; and 1 &lt; 2</p>", "use \\<div> and 1 < 2")
is("text that looks like markdown", "<p># a</p><p>- b</p><p>1. c</p><p>*d* snake_case 2 * 3</p><p>---</p>", "\\# a\n\n\\- b\n\n1\\. c\n\n\\*d\\* snake_case 2 * 3\n\n\\---")
is("> and tags in quoted attributes", `<p title="a > b" data-x='<b>'>x</p>`, "x")
is("doctype, instructions, comments", "<!DOCTYPE html><?xml version='1'?>a<!-- <p>no</p> -->b<!-- open <p>no", "ab")
is("unclosed script", "a<script>if (1 < 2) no()", "a")
is("noscript, nested template, unclosed svg", "a<noscript><p>no</noscript><template>no<template>no</template>no</template><svg>b", "ab")
is("tag names that are object keys", "<constructor>a</constructor><p>b", "a\n\nb")

is("siblings with nothing between them: mark and span", "<div><b>0–4s · TRUST</b><span>Palm resting</span></div>", "**0–4s · TRUST** Palm resting")
is("siblings with nothing between them: two spans", "<p><span>dark</span><span>keynote</span></p>", "dark keynote")
is("siblings with nothing between them: a number badge and its label", '<h3><span class="n">01</span><span>How it works</span></h3><h3><span class="n">02</span>Plans</h3>', "### 01 How it works\n\n### 02 Plans")
is("siblings with nothing between them: links", '<nav><a href="#a">A</a><a href="#b"><span>B</span></a></nav>', "[A](#a) [B](#b)")
is("siblings with nothing between them: code", "<p><code>a</code><code>b</code><kbd>c</kbd>", "`a` `b` c")
is("text against a tag stays joined", '<p><b>un</b>believable, the <span>3</span>rd, <a href="/x">one</a><span>, two</span> (<span>$</span><span>9</span><span>/mo</span>) H<sub>2</sub><sup>+</sup>', "**un**believable, the 3rd, [one](/x), two ($9/mo) H2+")
is("coloured parts of one code span stay joined", "<p><code><span>a</span><span>.b</span></code>", "`a.b`")
is("dt and dd on one line", "<dl><dt>Feels like</dt><dd>A product reveal.</dd></dl>", "**Feels like:** A product reveal.")
is("dt and dd: a colon or question of its own, marks, two values, a list, no value", "<dl><dt><b>Size:</b></dt><dd><p>Small</p></dd><dt>Why?</dt><dd>So</dd><dd>And so</dd><dt>Parts</dt><dd><ul><li>a</ul></dd><dt>Alone</dt></dl><p>x", "**Size:** Small\\\n**Why?** So\n\nAnd so\n\n**Parts:**\n\n- a\n\n**Alone**\n\nx")
is("a link to nowhere is its text", '<p><a href="#">Archive</a> <a href="">Old</a> <a href=" # "><b>New</b></a> <a href="#a">A</a>', "Archive Old **New** [A](#a)")
is("a list number written twice", '<ol><li><span class="n">1</span>Build the route</li><li><div>02</div><div>Pick</div></li><li><b>3.</b> <a href="/c">Sail</a></li></ol>', "1. Build the route\n2. Pick\n3. [Sail](/c)")
is("a number that isn't the item's own stays", "<ol><li>1 cup of flour</li><li><b>2</b> eggs</li><li><span>4</span>Four</li></ol><ul><li><span>1</span><span>One</span></ul>", "1. 1 cup of flour\n2. **2** eggs\n3. 4 Four\n\n- 1 One")

for (const t of ["<div>", "<ul>", "<ul><li>", "<blockquote>", "<b>", "<b><div>x", "<table><tr><td>", "<a href='", "<svg><svg></svg>", "<button>", "<!", "</div>", "<summary>x", "<pre>", "&", "<"]) {
  const s = t.repeat(50_000)
  const t0 = performance.now()
  returns(`50,000 × ${t}`, () => s)
  const ms = performance.now() - t0
  if (ms > 2000) { bad++; console.log(`FAIL  50,000 × ${t} took ${Math.round(ms)} ms`) }
}
process.exit(bad ? 1 : 0)
