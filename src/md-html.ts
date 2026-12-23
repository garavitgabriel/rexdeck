// Markdown to a whole HTML page, for the preview the files view opens in a browser. No screen, no dependency.
//
// Nothing in the source reaches the page as HTML: every piece of it is escaped, a tag in it is shown as text, and
// a link that would run something (javascript:, data:) is left out. The page itself loads nothing and has no script.
//
// cleanHtml() makes what is copied out of the page fit for another document: its structure without its look.
//
// The last part reads a page into blocks. The files view uses it too, so the terminal and the browser agree on
// what is a list, a table or a comment.
import { anchorOf, headings } from "./md-outline.ts"

/** Characters in one text. A longer one is shown as it is written: reading its marks takes too long, here and in tui. */
export const LONG = 20_000

/** Frontmatter starts with a `key:` line (after any comments): a page may also open with a --- rule. */
export const FRONTMATTER = /^---[ \t]*\n(?=(?:#[^\n]*\n)*[\w"'.-]+:(?:[ \t]|\n))([\s\S]*?)\n---[ \t]*(?:\n|$)/

const LIGHT = "color-scheme: light; --bg: #fff; --text: #1f2328; --sub: #59636e; --rule: #d8dee4; --card: #f5f7f9; --link: #0860c4"
const DARK = "color-scheme: dark; --bg: #0f1216; --text: #e4e8ed; --sub: #9aa3ae; --rule: #2b323b; --card: #181d23; --link: #7cc4ff"
/** The system's scheme, unless the root says which one. On paper a dark page would be light text on white. */
const STYLE = `
:root { ${LIGHT} }
@media (prefers-color-scheme: dark) { :root { ${DARK} } }
:root[data-theme="light"] { ${LIGHT} } @media screen { :root[data-theme="dark"] { ${DARK} } }
body { margin: 0; background: var(--bg); color: var(--text); font: 1.0625rem/1.6 system-ui, sans-serif; overflow-wrap: break-word }
main { max-width: 72ch; margin: 0 auto; padding: 1.5rem 1.125rem 4rem }
h1, h2, h3, h4, h5, h6 { line-height: 1.25; margin: 2em 0 .6em } h1 { font-size: 1.8rem; margin-top: .8em } h2 { font-size: 1.35rem } h3 { font-size: 1.12rem } h4, h5, h6 { font-size: 1rem }
h1, h2 { border-bottom: 1px solid var(--rule); padding-bottom: .3em } a { color: var(--link) } img { max-width: 100% } hr { border: 0; border-top: 1px solid var(--rule); margin: 2em 0 }
code, pre { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: .875em; background: var(--card); border-radius: 4px } code { padding: .15em .35em }
pre { padding: .9em 1em; overflow-x: auto; line-height: 1.5 } pre code { padding: 0; font-size: 1em; background: none }
blockquote { margin: 1em 0; padding: 0 1em; border-left: 3px solid var(--rule); color: var(--sub) } li { margin: .25em 0 } li.task { list-style: none } li.task > input { margin: 0 .5em 0 -1.4em } li.task > input + p { display: inline }
.scroll { overflow-x: auto; margin: 1em 0 } table { border-collapse: collapse; font-size: .94em; overflow-wrap: normal } th, td { border: 1px solid var(--rule); padding: .4em .7em; text-align: left; vertical-align: top } th { background: var(--card) }
.front { color: var(--sub); font-size: .85em } .front table { font-size: 1em } .front th { font-weight: 600 } .front td { overflow-wrap: anywhere }
`

/** A whole HTML document for a markdown file. Its title is `opts.title`, else the first heading; `opts.theme` is the
 *  colour scheme, by default the system's. */
export function markdownToHtml(source: string, opts: { title?: string; theme?: "light" | "dark" } = {}): string {
  // Three private characters mark what is already HTML (see inline), so the source can't have them.
  const all = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replace(/[\0\uE000-\uE002]/g, "")
  const front = all.match(FRONTMATTER), blocks = blocksOf(pageLines(front ? all.slice(front[0].length) : all, true))
  const first = blocks.find((b) => b.k === "head")
  return `<!doctype html>
<html${opts.theme ? ` data-theme="${opts.theme}"` : ""}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(opts.title ?? (first ? wordsOf(first.text) : ""))}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${front ? frontTable(front[1]!) : ""}${render(blocks, new Map())}</main>
</body>
</html>
`
}

const ENTITY: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }
const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ENTITY[c]!)
/** A heading's text as a reader sees it, the way md-outline.ts reads it: links from there lead to the same id. */
const wordsOf = (heading: string) => headings(`# ${heading} #`)[0]?.text ?? ""

/** `key: value` lines as rows. Other lines, such as a list under its key, go on in the value above them. */
function frontTable(lines: string): string {
  const rows: string[][] = []
  for (const l of lines.split("\n")) {
    if (!l.trim() || l.startsWith("#")) continue
    const m = l.match(/^(?!- )([^\s:][^:]*):(?:[ \t]+(.*))?$/)
    if (m) rows.push([m[1]!, ...(m[2] ? [m[2]] : [])])
    else rows.at(-1)?.push(l.trim())
  }
  return `<div class="scroll front"><table>\n${rows.map(([key, ...value]) => `<tr><th>${escape(key!)}</th><td>${value.map(escape).join("<br>")}</td></tr>\n`).join("")}</table></div>\n`
}

/** `used` counts the headings of each name, for ids that differ. */
function render(blocks: Block[], used: Map<string, number>, tight = false): string {
  return blocks.map((b) => {
    if (b.k === "text") { const t = inline(b.parts.join("\uE002")); return tight ? t + "\n" : `<p>${t}</p>\n` }
    if (b.k === "head") {
      const slug = anchorOf(wordsOf(b.text)), n = used.get(slug) ?? 0, id = n ? `${slug}-${n}` : slug
      used.set(slug, n + 1)
      return `<h${b.level}${id ? ` id="${escape(id)}"` : ""}>${inline(b.text)}</h${b.level}>\n`
    }
    if (b.k === "code") return `<pre><code${b.lang ? ` class="language-${escape(b.lang)}"` : ""}>${escape(b.lines.join("\n"))}\n</code></pre>\n`
    if (b.k === "rule") return "<hr>\n"
    if (b.k === "quote") return `<blockquote>\n${render(b.kids, used)}</blockquote>\n`
    if (b.k === "table") {
      const row = (cells: string[], tag: string) => `<tr>${cells.map((c, x) => `<${tag}${b.align[x] ? ` style="text-align:${b.align[x]}"` : ""}>${inline(c)}</${tag}>`).join("")}</tr>\n`
      return `<div class="scroll"><table>\n${b.rows.map((r, y) => row(r, y ? "td" : "th")).join("")}</table></div>\n`
    }
    // An empty line inside an item makes its texts paragraphs.
    const close = !b.items.some((i) => i.kids.some((k, at) => at > 0 && k.gap)), number = b.items[0]!.mark.match(/^\d+/)?.[0]
    const items = b.items.map((i) => {
      const box = i.mark === "☐" || i.mark === "☑" ? `<input type="checkbox" disabled${i.mark === "☑" ? " checked" : ""}>` : ""
      return `<li${box ? ' class="task"' : ""}>${box}${render(i.kids, used, close).trimEnd()}</li>\n`
    }).join("")
    return number ? `<ol${Number(number) === 1 ? "" : ` start="${Number(number)}"`}>\n${items}</ol>\n` : `<ul>\n${items}</ul>\n`
  }).join("")
}

// ── the text in a block ──────────────────────────────────────────────────────────────────
// Link text may hold one level of [ ], a target one level of ( ). The first match from the left wins, so an escape or
// a code span hides a link inside it.
const TICK = "`"
const TOKEN = new RegExp([
  String.raw`\\(?<escaped>[!-\/:-@\[-${TICK}{-~])`,
  String.raw`(?<!${TICK})(?<ticks>${TICK}+)(?!${TICK})(?<code>[\s\S]*?)(?<!${TICK})\k<ticks>(?!${TICK})`,
  String.raw`(?<image>!?)(?:\[(?<label>(?:[^\[\]\\]|\\[\s\S]|\[[^\[\]]*\])*)\]\(\s*(?:<(?<angled>[^<>]*)>|(?<target>(?:[^\s()\\]|\\.|\([^\s()]*\))*))(?:\s+(?:"(?<title>[^"]*)"|'[^']*'|\([^()]*\)))?\s*\)|\[\[(?<wiki>[^\[\]|]+?)(?:\\?\|(?<alias>[^\[\]]*))?\]\])`,
  String.raw`<(?<auto>(?:[a-z][a-z\d+.-]*:\/\/|mailto:)[^\s<>]+)>`,
  String.raw`(?<br><br\s*\/?>)`,
  String.raw`(?<![\w\/])(?<bare>https?:\/\/(?:[^\s<>()\uE002]|\([^\s<>()]*\))+(?<![.,;:!?'"*_~\]]))`,
].join("|"), "gi")
const PICTURE = /\.(?:png|jpe?g|gif|svg|webp|avif)$/i

/** A block's text as HTML. What a token becomes is kept aside, with \uE000 its number \uE001 in its place, while the
 *  rest is escaped and read for emphasis. \uE002 is a line break. */
function inline(source: string, inLink = false): string {
  if (source.length > LONG) return escape(source).replaceAll("\uE002", "<br>\n")
  const kept: string[] = []
  const text = source.replace(TOKEN, (all: string, ...rest) => {
    const { escaped, code, image, label, angled, target, title, wiki, alias, auto, br, bare } = rest.at(-1) as Record<string, string | undefined>
    const link = (to: string | undefined, html: string) => (to === undefined || inLink ? html : `<a href="${escape(to)}">${html}</a>`)
    const picture = (src: string | undefined, alt: string) => (src === undefined ? escape(alt) : `<img src="${escape(src)}" alt="${escape(alt)}"${title ? ` title="${escape(title)}"` : ""}>`)
    let html: string
    if (escaped) html = escape(escaped)
    else if (code !== undefined) html = `<code>${escape(code.replaceAll("\uE002", " ").replace(/^ (.*\S.*) $/, "$1"))}</code>`
    else if (br) html = "<br>"
    else if (auto ?? bare) html = link(address((auto ?? bare)!), escape((auto ?? bare)!))
    else if (wiki) html = image && PICTURE.test(wiki.trim()) ? picture(encode(wiki.trim()), wiki.trim()) : link(wikiPage(wiki.trim()), escape((alias || wiki).trim()))
    else {
      const to = address(angled ?? target!.replace(/\\([!-/:-@[-`{-~])/g, "$1"))
      html = image ? picture(to, wordsOf(label!.replaceAll("\uE002", " "))) : link(to, inline(label!, true))
    }
    return `\uE000${kept.push(html) - 1}\uE001`
  })
  return emphasis(escape(text)).replaceAll("\uE002", "<br>\n").replace(/\uE000(\d+)\uE001/g, (_, i) => kept[Number(i)]!)
}

/** Where a link goes; undefined for one that would run something. */
function address(target: string): string | undefined {
  // A browser skips white space and control characters in a scheme, so they are skipped here too.
  const scheme = target.replace(/[\s\p{C}]+/gu, "").match(/^([a-z][a-z\d+.-]*):/i)?.[1]!.toLowerCase()
  if (scheme && /^(?:javascript|data|vbscript)$/.test(scheme)) return undefined
  // A scheme has no dot, so `cli.ts:42` is a file, at a line that a browser has no place for.
  if ((scheme && !scheme.includes(".")) || target.startsWith("//")) return target
  const file = target.replace(/^([^?#]+?):\d+(?::\d+)?$/, "$1")
  return /^[^/?#]*:/.test(file) ? `./${file}` : file
}

const encode = (path: string) => path.toWellFormed().split("/").map(encodeURIComponent).join("/")
/** `[[name]]` is name.md beside the page, `[[name#A heading]]` a heading in it, `[[#A heading]]` one in this page. */
function wikiPage(name: string): string {
  const [, file = "", anchor] = name.match(/^([^#]*)(?:#(.*))?$/s)!
  const page = file.trim()
  return (page && encode(/\.md$/i.test(page) ? page : page + ".md")) + (anchor === undefined ? "" : "#" + encodeURIComponent(anchorOf(anchor.toWellFormed())))
}

/** `*`, `_` and `~~` in escaped text as tags, by the rules of CommonMark: a run of marks opens before a word and
 *  closes after one, a closer takes the nearest opener, and marks without a partner stay text. */
function emphasis(s: string): string {
  type Run = { at: number; mark: string; size: number; left: number; both: boolean; ends: string; starts: string }
  const runs: Run[] = [], open: Run[] = [], tried = new Map<string, number>()
  const isSpace = (c: string | undefined) => !c || /[\s\uE002]/.test(c), isPunct = (c: string | undefined) => !!c && /[\p{P}\p{S}\uE000\uE001]/u.test(c)
  for (const m of s.matchAll(/\*+|_+|(?<!~)~~(?!~)/g)) {
    const mark = m[0][0]!, size = m[0].length, before = s[m.index - 1], after = s[m.index + size]
    const left = !isSpace(after) && (!isPunct(after) || isSpace(before) || isPunct(before))
    const right = !isSpace(before) && (!isPunct(before) || isSpace(after) || isPunct(after))
    const opens = left && (mark !== "_" || !right || isPunct(before)), closes = right && (mark !== "_" || !left || isPunct(after))
    const run: Run = { at: m.index, mark, size, left: size, both: opens && closes, ends: "", starts: "" }
    runs.push(run)
    // Openers before the last failed look for this kind of closer needn't be looked at again.
    const kind = `${mark}${run.both}${size % 3}`
    for (let i = open.length - 1; closes && run.left && i >= 0 && open[i]!.at > (tried.get(kind) ?? -1); i--) {
      const o = open[i]!
      if (o.mark !== mark || ((o.both || run.both) && (o.size + size) % 3 === 0 && (o.size % 3 || size % 3))) continue
      open.length = i + 1
      while (o.left && run.left) {
        const n = Math.min(2, o.left, run.left), tag = mark === "~" ? "del" : n === 2 ? "strong" : "em"
        o.starts = `<${tag}>${o.starts}`; run.ends += `</${tag}>`
        o.left -= n; run.left -= n
      }
      if (!o.left) open.pop()
    }
    if (closes && run.left) tried.set(kind, open.at(-1)?.at ?? -1)
    if (opens && run.left) open.push(run)
  }
  let out = "", from = 0
  for (const r of runs) { out += s.slice(from, r.at) + r.ends + r.mark.repeat(r.left) + r.starts; from = r.at + r.size }
  return out + s.slice(from)
}

// ── copying out of the page ──────────────────────────────────────────────────────────────
/** A piece of a page as HTML that takes on the look of the document it is pasted into: headings, paragraphs, lists,
 *  tables, code, links and emphasis, with no class, no id and no colours. It also reads HTML that isn't ours, as a
 *  browser writes it out (innerHTML). Text goes through as it is written, so what was escaped stays escaped.
 *
 *  The page runs this function's own source (see preview.ts). So it uses nothing from outside itself, and has only
 *  ASCII in it: a page it is added to may be in another charset. */
export function cleanHtml(html: string): string {
  type Tag = { tag: string; attrs: Map<string, string>; kids: (Tag | string)[] }
  const TOKEN = /<!-{2}[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1\s*>|<(\/?)([a-z][^\s\/>]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|<[!?][^>]*>|[^<]+|</gi
  const ATTR = /([^\s"'=<>\/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g
  const SAME = new Map([["b", "strong"], ["i", "em"], ["del", "s"], ["strike", "s"], ["kbd", "code"], ["samp", "code"], ["tt", "code"]])
  const KEPT = /^(?:p|h[1-6]|[uo]l|li|blockquote|pre|strong|em|s|a|code)$/
  const BOX = /^(?:div|main|section|article|header|footer|aside|nav|figure|figcaption|address|details|summary|form|fieldset|dialog|center|dl|dt|dd|body)$/
  const GONE = /^(?:head|title|button|select|textarea|template|noscript|svg|math|canvas|audio|video|iframe|object)$/
  const EMPTY = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/
  const BLOCK = /<(?:p|h[1-6]|[uo]l|li|blockquote|pre|table|hr)\b/
  const MONO = ' style="font-family: monospace"', CELL = ' style="border: 1px solid #999; padding: 4px 8px"'
  const quoted = (s: string) => s.replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

  // The tags as a tree. A closing tag closes all that is open in it; one that closes nothing is skipped.
  const root: Tag = { tag: "", attrs: new Map(), kids: [] }, open = [root]
  for (const [all, , end, name, rest] of html.matchAll(TOKEN)) {
    const into = open[open.length - 1]!
    if (name === undefined) { if (all === "<") into.kids.push("&lt;"); else if (all[0] !== "<") into.kids.push(all); continue }
    const tag = SAME.get(name.toLowerCase()) ?? name.toLowerCase()
    if (end) { const at = open.findLastIndex((o) => o.tag === tag); if (at > 0) open.length = at; continue }
    const node: Tag = { tag, attrs: new Map(), kids: [] }
    for (const [, key, double, single, bare] of rest!.matchAll(ATTR)) if (!node.attrs.has(key!.toLowerCase())) node.attrs.set(key!.toLowerCase(), double ?? single ?? bare ?? "")
    into.kids.push(node)
    if (!EMPTY.test(tag)) open.push(node)
  }

  /** A link's address as it is written: made whole, one to another page would have the preview's own address in it. None if it would run something. */
  const address = (n: Tag) => {
    const to = n.attrs.get("href") ?? ""
    const read = to.replace(/&(?:#x([\da-f]+)|#(\d+)|(colon|tab|newline));?/gi, (_, hex, dec, name) => (name ? (/^colon$/i.test(name) ? ":" : "") : String.fromCodePoint(Math.min(hex ? parseInt(hex, 16) : Number(dec), 0x10ffff))))
    return /^(?:javascript|data|vbscript):/i.test(read.replace(/[\s\p{C}]+/gu, "")) ? "" : quoted(to)
  }
  /** Rows of headings on top are the head. Elsewhere a heading beside other cells is a plain one, as in frontmatter. */
  const table = (n: Tag): string => {
    const rows: { head: boolean; cells: Tag[] }[] = []
    let above = "", heads = 0
    const look = (part: Tag, head: boolean) => {
      for (const k of part.kids) {
        if (typeof k === "string") continue
        if (k.tag === "tr") rows.push({ head, cells: k.kids.filter((c) => typeof c !== "string" && /^t[dh]$/.test(c.tag)) as Tag[] })
        else if (/^t(?:head|body|foot)$/.test(k.tag)) look(k, k.tag === "thead")
        else if (k.tag === "caption") above += `<p>${inside(k).trim()}</p>\n`
      }
    }
    look(n, false)
    const isHead = (r: { head: boolean; cells: Tag[] }) => r.head || r.cells.every((c) => c.tag === "th")
    while (heads < rows.length && isHead(rows[heads]!)) heads++
    const span = (c: Tag) => ["colspan", "rowspan"].map((k) => (/^\d+$/.test(c.attrs.get(k) ?? "") ? ` ${k}="${c.attrs.get(k)}"` : "")).join("")
    const lines = rows.map((r) => { const tag = isHead(r) ? "th" : "td"; return `<tr>${r.cells.map((c) => `<${tag}${span(c)}${CELL}>${inside(c).trim()}</${tag}>`).join("")}</tr>\n` })
    if (!lines.some((l) => />[^<]/.test(l.trim()))) return above
    const part = (tag: string, of: string[]) => (of.length ? `<${tag}>\n${of.join("")}</${tag}>\n` : "")
    return `${above}<table>\n${part("thead", lines.slice(0, heads))}${part("tbody", lines.slice(heads))}</table>`
  }
  const inside = (n: Tag, pre = false) => n.kids.map((k) => write(k, pre)).join("")
  const write = (n: Tag | string, pre: boolean): string => {
    if (typeof n === "string") return n
    const { tag, attrs } = n
    if (GONE.test(tag) || attrs.has("hidden")) return ""
    if (tag === "br" || tag === "hr") return `<${tag}>`
    if (tag === "img") return quoted(attrs.get("alt") ?? "")
    if (tag === "input") return /^checkbox$/i.test(attrs.get("type") ?? "") ? (attrs.has("checked") ? "\u2611 " : "\u2610 ") : ""
    if (tag === "table") return table(n)
    if (BOX.test(tag)) {
      if (pre) return inside(n, pre) + "\n"
      // Text right in a box is a paragraph: without the box it would run on into the next one.
      let out = "", text = ""
      const flush = () => { out += text.trim() ? `<p>${text.trim()}</p>\n` : text; text = "" }
      for (const k of n.kids) { const h = write(k, pre); if (BLOCK.test(h)) { flush(); out += h } else text += h }
      flush()
      return out
    }
    const body = inside(n, pre || tag === "pre")
    // A selection that ends at the start of a paragraph or an item has an empty one at its end.
    if (!KEPT.test(tag) || !body.trim()) return body
    if (tag === "a") { const to = address(n); return to ? `<a href="${to}">${body}</a>` : body }
    if (tag === "li") return `<li>${body.replace(/^\s*([\u2610\u2611] )\s*<p>/, "<p>$1")}</li>`
    if (tag === "ol") return `<ol${/^\d+$/.test(attrs.get("start") ?? "") ? ` start="${attrs.get("start")}"` : ""}>${body}</ol>`
    if (tag === "pre") return `<pre${MONO}>${body.replace(/\n(<\/code>)?$/, "$1")}</pre>`
    return `<${tag}${tag === "code" ? MONO : ""}>${body}</${tag}>`
  }
  return inside(root)
}

// ── a page's blocks ──────────────────────────────────────────────────────────────────────
/** A line of the page and its number in d.body. */
export type Src = { t: string; n: number }
/** `n` is the line it starts on, `gap` whether an empty line stands before it. */
export type Block = { n: number; gap: boolean } & (
  | { k: "text"; parts: string[] } // one for each hard line break, and one more
  | { k: "head"; level: number; text: string }
  | { k: "code"; lang: string; lines: string[] }
  | { k: "table"; rows: string[][]; align: ("" | "left" | "center" | "right")[] }
  | { k: "quote"; kids: Block[] }
  | { k: "list"; items: { mark: string; kids: Block[] }[] }
  | { k: "rule" })

const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/
const FENCE = /^( {0,3})(`{3,}(?=[^`]*$)|~{3,})(.*)$/
const ANY_FENCE = /^[\s>]*(?:(?:[-*+]|\d{1,9}[.)])\s+)*(`{3,}(?=[^`]*$)|~{3,})(.*)$/ // in a quote or an item too
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/
const QUOTE = /^ {0,3}> ?(.*)$/
const ITEM = /^( {0,12})([-*+]|\d{1,9}[.)])(?:\s+(.*))?$/
const NESTED = 16 // deeper quotes and lists are laid out as text

/** The lines of a page without its comments. One that isn't closed is text: it would hide the rest of the page. */
export function pageLines(body: string, comments: boolean): Src[] {
  const out: Src[] = [], lastEnd = comments ? body.lastIndexOf("-->") : -1
  let fence = "", hidden = false, at = 0
  body.split("\n").forEach((l, n) => {
    const from = at
    at += l.length + 1
    let cut = 0 // how much of the line is behind us
    if (hidden) {
      const end = l.indexOf("-->")
      if (end < 0) return
      hidden = false
      cut = end + 3
      if (!l.slice(cut).trim()) return
    }
    const m = cut ? null : l.match(ANY_FENCE)
    if (fence) {
      if (m && m[1]!.startsWith(fence) && !m[2]!.trim()) fence = ""
      out.push({ t: l, n })
      return
    }
    if (m) fence = m[1]!
    let t = ""
    while (!m && from + cut < lastEnd && l.includes("<!--", cut)) {
      // Not in a code span, and not escaped.
      const open = l.length > LONG ? l.indexOf("<!--", cut) : [...l.slice(cut).matchAll(/\\.|(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)|<!--/g)].find((x) => x[0] === "<!--")?.index
      if (open === undefined) break
      const start = l.length > LONG ? open : cut + open
      if (from + start > lastEnd) break
      t += l.slice(cut, start)
      const end = l.indexOf("-->", start + 4)
      cut = end < 0 ? l.length : end + 3
      if (end < 0) { hidden = true; break }
    }
    t += l.slice(cut)
    if (cut) t = t.trimEnd()
    out.push({ t: t.replace(/^[ \t]+/, (s) => " ".repeat(columns(s))), n })
  })
  return out
}
/** Columns of leading white space, a tab going on to the next fourth one. */
function columns(space: string) {
  let n = 0
  for (const c of space) n += c === "\t" ? 4 - (n % 4) : 1
  return n
}
const indentOf = (t: string) => columns(t.match(/^[ \t]*/)![0])
/** A line without its first `by` columns of white space. */
function dedent(t: string, by: number) {
  let n = 0, i = 0
  while (n < by && (t[i] === " " || t[i] === "\t")) n += t[i++] === "\t" ? 4 - (n % 4) : 1
  return " ".repeat(Math.max(0, n - by)) + t.slice(i)
}

/** A table row's cells, cut at the pipes that aren't escaped. */
function cellsOf(line: string): string[] {
  const row = line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "")
  return row.split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, "|").trim())
}
const isTable = (src: Src[], i: number) => {
  const line = src[i]!.t, under = src[i + 1]?.t ?? ""
  if (!line.includes("|") || !under.includes("-") || !/^[\s|:-]+$/.test(under)) return false
  const marks = cellsOf(under)
  return marks.every((c) => /^:?-+:?$/.test(c)) && marks.length === cellsOf(line).length
}
/** Whether a line ends the paragraph above it. A number does only as 1., so a sentence may wrap before "1986.". */
const interrupts = (src: Src[], i: number) => {
  const t = src[i]!.t
  return HEADING.test(t) || FENCE.test(t) || QUOTE.test(t) || RULE.test(t) || /^ *(?:[-*+]|1[.)])\s+\S/.test(t) || isTable(src, i)
}

export function blocksOf(src: Src[], nesting = 0): Block[] {
  const out: Block[] = []
  let gap = false
  const add = (n: number, b: Omit<Extract<Block, { k: "text" }>, "n" | "gap"> | Record<string, unknown>) => { out.push({ n, gap, ...b } as Block); gap = false }
  for (let i = 0; i < src.length;) {
    const { t, n } = src[i]!
    if (!t.trim()) { gap = true; i++; continue }
    if (nesting >= NESTED) {
      const from = i
      while (i < src.length && src[i]!.t.trim()) i++
      add(n, { k: "text", parts: hardLines(src.slice(from, i)) })
      continue
    }
    const fence = t.match(FENCE)
    if (fence) {
      const lines: string[] = [], close = fence[2]!
      for (i++; i < src.length; i++) {
        const end = src[i]!.t.trim()
        if (end.startsWith(close) && !end.replaceAll(close[0]!, "") && indentOf(src[i]!.t) < 4) break
        lines.push(dedent(src[i]!.t, fence[1]!.length))
      }
      i++
      add(n, { k: "code", lang: fence[3]!.trim().split(/\s/)[0]!, lines })
      continue
    }
    const head = t.match(HEADING)
    if (head) { add(n, { k: "head", level: head[1]!.length, text: (head[2] ?? "").trimEnd().replace(/(?:^|[ \t]+)#+$/, "") }); i++; continue }
    if (RULE.test(t)) { add(n, { k: "rule" }); i++; continue }
    if (QUOTE.test(t)) {
      const inner: Src[] = []
      for (; i < src.length && src[i]!.t.trim(); i++) {
        const q = src[i]!.t.match(QUOTE)
        if (!q && interrupts(src, i)) break
        inner.push({ t: q ? q[1]! : src[i]!.t, n: src[i]!.n })
      }
      add(n, { k: "quote", kids: blocksOf(inner, nesting + 1) })
      continue
    }
    const first = t.match(ITEM)
    if (first) {
      const kind = (mark: string) => mark.slice(-1), items: { mark: string; kids: Block[] }[] = []
      for (let item: RegExpMatchArray | null = first; item && kind(item[2]!) === kind(first[2]!);) {
        const indent = item[1]!.length, under = indent + item[2]!.length + 1
        const task = item[3]?.match(/^\[([ xX])\]\s+/), content = (item[3] ?? "").slice(task?.[0].length ?? 0)
        const inner: Src[] = [{ t: content, n: src[i]!.n }]
        let open = content.trim() ? content : "", inFence = content.match(FENCE)?.[2] ?? "" // the text a line may go on from
        let next = i + 1
        for (; next < src.length; next++) {
          const l = src[next]!.t, cols = indentOf(l)
          if (!l.trim()) {
            // An empty line ends the item, unless the next text is indented under it.
            let after = next + 1
            while (after < src.length && !src[after]!.t.trim()) after++
            if (after >= src.length || indentOf(src[after]!.t) < under) break
            open = ""
          } else if (cols < under) {
            // A list two columns in is meant to be under the item, also under "1. ". Other text goes on from the line before.
            const sub = !inFence && cols >= indent + 2 && ITEM.test(l)
            if (!sub && (inFence || !open || HEADING.test(open) || ITEM.test(l) || interrupts(src, next))) break
          }
          const d = dedent(l, under), f = d.match(FENCE)
          if (inFence) { if (d.trim().startsWith(inFence)) inFence = "" } else if (f) inFence = f[2]!
          inner.push({ t: d, n: src[next]!.n })
          open = inFence || f ? "" : d.trim() ? d : open
        }
        items.push({ mark: task ? (task[1] === " " ? "☐" : "☑") : /\d/.test(item[2]!) ? item[2]! : "", kids: blocksOf(inner, nesting + 1) })
        i = next
        while (next < src.length && !src[next]!.t.trim()) next++
        item = src[next]?.t.match(ITEM) ?? null
        if (item && RULE.test(src[next]!.t)) item = null
        if (item && kind(item[2]!) === kind(first[2]!)) i = next
      }
      add(n, { k: "list", items })
      continue
    }
    if (isTable(src, i)) {
      const rows = [cellsOf(t)], align = cellsOf(src[i + 1]!.t).map((c) => (/^:.*:$/.test(c) ? "center" : c.endsWith(":") ? "right" : c.startsWith(":") ? "left" : ""))
      for (i += 2; i < src.length && src[i]!.t.includes("|"); i++) rows.push(cellsOf(src[i]!.t))
      add(n, { k: "table", rows, align })
      continue
    }
    const from = i
    for (i++; i < src.length && src[i]!.t.trim() && !interrupts(src, i);) i++
    add(n, { k: "text", parts: hardLines(src.slice(from, i)) })
  }
  return out
}
/** A paragraph's lines as one text for each hard break: a line that ends in two spaces or a backslash. */
function hardLines(src: Src[]): string[] {
  const parts: string[][] = [[]]
  src.forEach(({ t }, i) => {
    const hard = / {2}$|\\$/.test(t) && i < src.length - 1
    parts.at(-1)!.push(hard ? t.trim().replace(/\\$/, "") : t.trim())
    if (hard) parts.push([])
  })
  return parts.map((p) => p.join(" "))
}
