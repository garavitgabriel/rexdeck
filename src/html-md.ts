// HTML to markdown, for showing an HTML report as text in a terminal pane.
//
// One pass over the source: a small tokenizer finds the tags, and the converter keeps a stack of the open
// containers (quote, list, item, table, cell). A container is written out when it closes, so nothing recurses
// into the page and bad nesting can't throw. The markdown it writes is what tui's createMarkdown reads.
//
// Text that would read as markdown or as a tag is escaped with a backslash, so a page that shows "&lt;div&gt;"
// gives "\<div>" (drawn as <div>). Inside code nothing is escaped: there it is <div>, as the page shows it.

/** Text inside one open inline tag. `kind`: "" is plain text (escaped when written), "`" is code,
 *  "=" is markdown already, and "**", "*", "~~" are text inside that marker. */
type Part = { kind: string; text: string }
type Inline = { tag: string; mark: string; href: string; parts: Part[] }
/** A "pair" is a dt and its dd on one line. */
type Block = { text: string; kind: "text" | "list" | "item" | "pair" }
/** `own`: the item starts with an element that holds only a number, as one the page draws itself does. */
type Item = { blocks: Block[]; own: boolean }
type Cell = { text: string; th: boolean; cols: number; rows: number }
type Row = { cells: Cell[]; head: boolean }
type Frame = {
  kind: "root" | "quote" | "list" | "item" | "table" | "cell"
  blocks: Block[]
  /** Open inline tags; the first entry is the frame's own text. */
  inline: Inline[]
  /** Open block tags, with how many inline tags were open before each. */
  open: { tag: string; inline: number }[]
  /** Whether any inline text is waiting to be written. */
  dirty: boolean
  heading: number
  /** A dt's text, waiting for its dd; and while the dt is open, how many blocks came before it (else -1). */
  label: string; term: number
  /** list */ ordered: boolean; start: number; items: Item[]
  /** item */ lead: "" | "own" | "text"
  /** table */ rows: Row[]; row: Row | undefined; inHead: boolean; caption: string
  /** cell */ cell: Cell | undefined; nested: number
}

const MAX_FRAMES = 24 // deeper lists and quotes are written as plain blocks; tui stops at 16 levels too
const MAX_INLINE = 32
const MAX_SPAN_COLS = 200

const MARKS = new Map([["strong", "**"], ["b", "**"], ["em", "*"], ["i", "*"], ["del", "~~"], ["s", "~~"], ["strike", "~~"], ["code", "`"]])
const BLOCKS = new Set(("p div section article main header footer nav aside details summary figure figcaption address form fieldset legend " +
  "dl dt dd option body html center hgroup search dialog").split(" "))
const HEADING = /^h[1-6]$/

/** What an inline element is to the one beside it. With nothing between them, two of the text's own marks (<b>a</b><i>b</i>)
 *  are one word and so are two images; any other two are drawn apart by the page's styles, so they get a space. */
type Side = "mark" | "atom" | "other"
const JOINED = new Set("b strong i em del s strike u ins font".split(" "))
/** Part of the word they touch (H<sub>2</sub>O), or nothing to see. */
const NO_SIDE = new Set("sub sup wbr col colgroup source track link meta param area base rt rp".split(" "))
const sideOf = (tag: string): Side => (JOINED.has(tag) ? "mark" : "other")
/** No space goes before the one, nor after the other: "one, two", "$9/mo", "(a)". */
const CLOSES = /^[\s,.;:!?)\]}%»”’…/]/, OPENS = /[\s([{«“‘$€£¥#@/]$/

// Entities: the 96 names of Latin-1 in code order, the Greek small letters in code order, and common others.
const LATIN1 = ("nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para " +
  "middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml " +
  "Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave " +
  "aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde " +
  "ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml").split(" ")
const GREEK = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigmaf sigma tau upsilon phi chi psi omega".split(" ")
const ENTITIES = new Map<string, string>([
  ...LATIN1.map((n, i): [string, string] => [n, String.fromCharCode(160 + i)]),
  ...GREEK.map((n, i): [string, string] => [n, String.fromCharCode(0x3b1 + i)]),
  ...Object.entries({
    amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", shy: "", ensp: " ", emsp: " ", thinsp: " ", zwnj: "", zwj: "\u200d",
    ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", sbquo: "‚", ldquo: "“", rdquo: "”", bdquo: "„", lsaquo: "‹", rsaquo: "›",
    hellip: "…", bull: "•", dagger: "†", Dagger: "‡", permil: "‰", prime: "′", Prime: "″", euro: "€", trade: "™", numero: "№",
    larr: "←", uarr: "↑", rarr: "→", darr: "↓", harr: "↔", lArr: "⇐", rArr: "⇒", hArr: "⇔", crarr: "↵",
    minus: "−", ne: "≠", le: "≤", ge: "≥", asymp: "≈", equiv: "≡", infin: "∞", radic: "√", sum: "∑", prod: "∏", part: "∂", int: "∫",
    forall: "∀", exist: "∃", empty: "∅", isin: "∈", notin: "∉", cap: "∩", cup: "∪", sub: "⊂", sup: "⊃", and: "∧", or: "∨", there4: "∴",
    Delta: "Δ", Sigma: "Σ", Omega: "Ω", Pi: "Π", Phi: "Φ", Theta: "Θ", Lambda: "Λ", Gamma: "Γ", Psi: "Ψ",
    check: "✓", checkmark: "✓", cross: "✗", star: "☆", starf: "★", loz: "◊", OElig: "Œ", oelig: "œ", Scaron: "Š", scaron: "š", Yuml: "Ÿ",
    lbrace: "{", rbrace: "}", lbrack: "[", rbrack: "]", lpar: "(", rpar: ")", num: "#", ast: "*", lowbar: "_", grave: "`", vert: "|",
    colon: ":", semi: ";", comma: ",", period: ".", excl: "!", quest: "?", sol: "/", bsol: "\\", equals: "=", plus: "+", dollar: "$",
    percnt: "%", commat: "@", Tab: "\t", NewLine: "\n",
  }),
])
/** What browsers show for &#128;–&#159;: the Windows-1252 characters. */
const WIN1252 = "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ"
/** Control characters: an escape code in a page must not reach the terminal. */
const CONTROL = /[\x00-\x08\x0b\x0e-\x1f\x7f-\x9f]/g

function fromCode(n: number): string {
  if (n >= 128 && n < 160) n = WIN1252.charCodeAt(n - 128)
  if (n === 160) return " "
  if (!(n > 0 && n <= 0x10ffff) || (n >= 0xd800 && n < 0xe000)) return "\ufffd"
  return String.fromCodePoint(n).replace(CONTROL, "")
}

/** Decodes entities once: "&amp;lt;" is "&lt;". Unknown names stay as they are. */
function decode(s: string): string {
  if (!s.includes("&")) return s
  return s.replace(/&(?:#(\d+);?|#[xX]([0-9a-fA-F]+);?|([a-zA-Z][a-zA-Z0-9]*);|(amp|lt|gt|quot|nbsp)(?![a-zA-Z0-9=]))/g,
    (m, dec, hex, name, bare) => dec ? fromCode(parseInt(dec, 10)) : hex ? fromCode(parseInt(hex, 16)) : ENTITIES.get(name ?? bare) ?? m)
}

const collapse = (s: string) => s.replace(/[ \t\n\f\r]+/g, " ")

/** Escapes what markdown (or a reader of HTML) would take for markup in plain text. */
function escapeText(s: string): string {
  if (!/[\\`*_~<&[]/.test(s)) return s
  const gap = (c: string | undefined) => c === " "
  const word = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c)
  s = s.replace(/\\(?=[!-/:-@[-`{-~]|$)|[`*_]|~(?=~)|<(?=[a-zA-Z/!?])|&(?=#?[a-zA-Z0-9]+;)/g, (m, at: number) => {
    const before = s[at - 1], after = s[at + 1]
    if ((m === "*" || m === "_") && gap(before) && gap(after)) return m
    if (m === "_" && word(before) && word(after)) return m // snake_case
    return "\\" + m
  })
  return s.includes("](") ? s.replace(/\[/g, "\\[") : s
}

/** Escapes a line start that would make a paragraph's line a heading, list item, quote, rule or definition. */
function escapeLine(s: string): string {
  if (/^(?:#{1,6}(?:\s|$)|>|[-+*](?:\s|$)|=+\s*$|-(?:\s*-){2,}\s*$|\[[^\]]*\]:)/.test(s)) return "\\" + s
  return s.replace(/^(\d{1,9})([.)])(?=\s|$)/, "$1\\$2")
}

/** Puts a marker around each line of `s`, with the spaces at its ends left outside. */
function wrap(s: string, mark: string): string {
  return s.split("\n").map((line) => {
    const body = line.trim()
    if (!body) return line
    const lead = line.length - line.trimStart().length, tail = line.trimEnd().length
    let open = mark, close = mark
    if (mark === "`") {
      const run = longestRun(body)
      open = close = "`".repeat(run ? run + 1 : 1)
      if (run) { open += " "; close = " " + close }
    }
    return line.slice(0, lead) + open + body + close + line.slice(tail)
  }).join("\n")
}

/** The length of the longest run of backticks. */
function longestRun(s: string): number {
  let n = 0
  for (const m of s.matchAll(/`+/g)) n = Math.max(n, m[0].length)
  return n
}

/** Writes the parts of one inline level. Neighbours of one kind are joined first: "**a****b**" is not bold.
 *  Emphasis that touches strong text is written with "_", because tui can't tell the stars of "***a* b**" apart. */
function render(parts: Part[], strong = false): string {
  const out: string[] = []
  for (let i = 0; i < parts.length;) {
    const kind = parts[i]!.kind
    const run: string[] = []
    for (; i < parts.length && parts[i]!.kind === kind; i++) run.push(parts[i]!.text)
    const s = run.join("")
    if (kind === "") out.push(escapeText(collapse(s)))
    else if (kind === "=") out.push(s)
    else if (kind === "`") out.push(wrap(collapse(s), kind))
    else {
      const touches = strong || parts[i]?.kind === "**" || parts[i - run.length - 1]?.kind === "**" || s.startsWith("**") || s.endsWith("**")
      out.push(wrap(s, kind === "*" && touches ? "_" : kind))
    }
  }
  return out.join("")
}

/** The value of each attribute in a tag's source. */
function attributes(tag: string): Map<string, string> {
  const out = new Map<string, string>()
  const body = tag.replace(/^<[^\s/>]*/, "").replace(/>$/, "")
  for (const m of body.matchAll(/([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    const name = m[1]!.toLowerCase()
    if (!out.has(name)) out.set(name, decode(m[2] ?? m[3] ?? m[4]?.replace(/^["']/, "") ?? ""))
  }
  return out
}

const URL_ESCAPES: Record<string, string> = { " ": "%20", "(": "%28", ")": "%29", "<": "%3C", ">": "%3E", "|": "%7C" }
/** A link's address, "" for one that goes nowhere: such a link is written as its text. */
const linkTarget = (href: string) => href.replace(/[\t\n\r]/g, "").trim().replace(/^#$/, "").replace(/[ ()<>|]/g, (c) => URL_ESCAPES[c]!)

function joinBlocks(blocks: Block[]): string {
  let out = ""
  blocks.forEach((b, i) => {
    const before = blocks[i - 1]
    // An item's nested list follows its text directly; so do items that have no list around them.
    if (b.kind === "pair" && before?.kind === "pair") { out += "\\\n" + b.text; return }
    const tight = before && ((b.kind === "item" && before.kind === "item") || (b.kind === "list" && before.kind === "text" && i === 1 && !before.text.includes("\n\n")))
    out += (i ? (tight ? "\n" : "\n\n") : "") + b.text
  })
  return out
}

/** Puts `first` before the first line and `rest` before the others; blank lines get no trailing space. */
function indent(s: string, first: string, rest: string): string {
  return s.split("\n").map((l, i) => (l || !i ? (i ? rest : first) + l : rest.trimEnd())).join("\n")
}

/** An item of an ordered list without the number the page draws itself, when that is the number the list gives it.
 *  "1 cup of flour" keeps its 1: only a number in its own element, against a capital or written "1." is one of those. */
function dropNumber({ blocks, own }: Item, n: number): Block[] {
  const first = blocks[0], m = first?.kind === "text" && first.text.match(/^(\*\*|[*_`]?)0*(\d+)(\\?[.):])?(\1)(\s*)/)
  if (!m || Number(m[2]) !== n) return blocks
  const rest = first.text.slice(m[0].length)
  if (!rest) return own && blocks.length > 1 ? blocks.slice(1) : blocks
  if (own ? !/^[\p{Lu}\p{Lo}*_`[\\"“'‘(]/u.test(rest) : m[5] ? !m[3] : !/^\p{Lu}/u.test(rest)) return blocks
  return [{ ...first, text: (m[1] && !m[4] ? m[1] : "") + rest }, ...blocks.slice(1)]
}

function tableText(f: Frame): string {
  const rows = f.rows.filter((r) => r.cells.some((c) => c.text))
  if (!rows.length) return ""
  const head = rows.find((r) => r.head) ?? rows.find((r) => r.cells.every((c) => c.th)) ?? rows[0]!
  // Cells that span rows or columns leave empty cells, so the columns stay under their headings.
  const carry: number[] = []
  const grid = rows.map((r) => {
    const out: string[] = []
    const skip = () => { while (carry[out.length]) { carry[out.length]!--; out.push("") } }
    for (const c of r.cells) {
      skip()
      const spans = out.length < MAX_SPAN_COLS
      for (let k = 0; k < (spans ? c.cols : 1); k++) {
        if (spans && c.rows > 1) carry[out.length] = c.rows - 1
        out.push(k ? "" : c.text)
      }
    }
    for (let k = out.length; k < carry.length; k++) if (carry[k]) carry[k]!--
    return out
  })
  const width = grid.reduce((n, r) => Math.max(n, r.length), 0)
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`
  const pad = (cells: string[]) => (width > MAX_SPAN_COLS ? cells : [...cells, ...Array<string>(width - cells.length).fill("")])
  const at = rows.indexOf(head)
  const top = [...grid[at]!, ...Array<string>(width - grid[at]!.length).fill("")]
  return [line(top), line(top.map(() => "---")), ...grid.filter((_, i) => i !== at).map((r) => line(pad(r)))].join("\n")
}

/** Turns an HTML page (or a piece of one) into markdown. Never throws on bad HTML, and never writes a tag. */
export function htmlToMarkdown(html: string): string {
  const src = html.replace(/\r\n?/g, "\n").replace(CONTROL, "")
  const n = src.length

  const inlineOf = (tag = "", mark = "", href = ""): Inline => ({ tag, mark, href, parts: [] })
  const frame = (kind: Frame["kind"]): Frame => ({
    kind, blocks: [], inline: [inlineOf()], open: [], dirty: false, heading: 0, label: "", term: -1, lead: "", ordered: false, start: 1, items: [],
    rows: [], row: undefined, inHead: false, caption: "", cell: undefined, nested: 0,
  })
  const stack: Frame[] = [frame("root")]
  const top = () => stack[stack.length - 1]!
  // Lists and quotes past MAX_FRAMES: counted, so their closing tags don't close an outer one.
  let deepLists = 0, deepQuotes = 0
  let title = "", sawH1 = false
  let pre: { text: string[]; lang: string } | undefined

  /** The frame text goes to. Text straight inside a list opens an item; inside a table it goes before the table. */
  function sink(): Frame {
    const f = top()
    if (f.kind === "list") { stack.push(frame("item")); return top() }
    return f.kind === "table" ? stack[stack.length - 2]! : f
  }

  // Inline elements side by side: the last tag or text, the text since the last tag that opened, the last character of
  // all text, what the last element with text was (undefined once text came after it), the level the space before the
  // next one goes in, and whether that last element was a number by itself.
  let last: "" | "open" | "close" | "text" = "", run = "", tail = "", closed: Side | undefined, gap: Inline | undefined, badge = false
  const apart = () => { last = ""; run = ""; closed = gap = undefined; badge = false }
  const inCode = (f: Frame) => f.inline.some((x) => x.mark === "`")

  function opened(side: Side) {
    const f = sinkIfText()
    if (closed && (closed === "other" || side !== closed) && !(gap && f.inline.includes(gap))) gap = f.inline[f.inline.length - 1]
    last = "open"; run = ""; badge = false
  }
  function ended(tag: string, side: Side) {
    if (last === "open") { last = "close"; return } // nothing in it
    badge = tag === "span" && last === "text" && /^\s*\d{1,3}[.)]?\s*$/.test(run)
    if (inCode(sinkIfText())) closed = undefined
    else if (closed !== "other") closed = side
    last = "close"
  }
  /** An image or a button: it opens, holds its text and ends in one go. */
  function atom(text: string) { opened("atom"); add("=", text); closed = "atom"; last = "close" }

  function add(kind: string, text: string) {
    const f = sink()
    const level = f.inline[f.inline.length - 1]!
    // "01" in a badge and then "How it works", or two elements with nothing between them.
    const before = gap && f.inline.includes(gap) ? gap : badge && last === "close" && /^\p{Lu}[\p{Ll}\s]/u.test(text) ? level : undefined
    if (before && f.dirty && !CLOSES.test(text) && !OPENS.test(tail)) before.parts.push({ kind: "", text: " " })
    if (f.kind === "item" && /\S/.test(text)) f.lead ||= last === "open" && /^\s*\d+[.):]?\s*$/.test(text) ? "own" : "text"
    gap = closed = undefined; badge = false
    run = last === "open" ? text : run.length < 9 ? run + text : run
    tail = text.slice(-1)
    last = "text"
    // Nothing is emphasised inside code, and code keeps its characters.
    level.parts.push({ kind: f.inline.some((x) => x.mark === "`") ? "" : kind, text })
    f.dirty = true
  }

  /** Writes the innermost open inline tag into the one around it. */
  function fold(f: Frame, at: number) {
    const x = f.inline[at]!, into = f.inline[at - 1]!.parts
    if (!x.parts.length) return
    if (x.mark === "`") into.push({ kind: "`", text: x.parts.map((p) => p.text).join("") })
    else if (x.href) {
      const s = render(x.parts).replace(/\n/g, " ")
      const label = s.trim()
      // tui reads no brackets in a link's text: "[[1]](u)" is written "[1](u)".
      if (!label) into.push({ kind: "=", text: s ? " " : "" })
      else into.push({ kind: "=", text: `${/^\s/.test(s) ? " " : ""}[${label.replace(/^\[([^[\]]*)\]$/, "$1")}](${x.href})${/\s$/.test(s) ? " " : ""}` })
    } else if (x.mark) into.push({ kind: x.mark, text: render(x.parts, x.mark === "**") })
    else for (const p of x.parts) into.push(p)
    x.parts = []
  }

  /** Ends the paragraph (or heading, or run of cell text) being collected. Open inline tags stay open. */
  function flush(f: Frame) {
    apart()
    if (!f.dirty) return
    f.dirty = false
    for (let i = f.inline.length - 1; i > 0; i--) fold(f, i)
    const s = render(f.inline[0]!.parts).replace(/ {2,}/g, " ")
    f.inline[0]!.parts = []
    if (!s.trim()) return
    if (f.heading === 1) sawH1 = true
    if (f.kind === "cell") { put(f, s.replace(/\s+/g, " ").trim()); return }
    if (f.heading) {
      const text = s.replace(/\s+/g, " ").trim()
      // A "#" at the end would be read as the heading's closing marker; an extra one is.
      endLabel(f)
      f.blocks.push({ text: `${"#".repeat(f.heading)} ${text}${text.endsWith("#") ? " #" : ""}`, kind: "text" })
      return
    }
    for (const p of s.split(/\n(?: *\n)+/)) {
      const lines = p.split("\n").map((l) => l.trim()).filter(Boolean)
      if (lines.length) put(f, lines.map(escapeLine).join("\\\n"))
    }
  }

  /** Writes a paragraph, after the label that waits for it. */
  function put(f: Frame, text: string) {
    const label = f.label
    f.label = ""
    f.blocks.push(label ? { text: `**${label}${/[:?!.…]$/.test(label) ? "" : ":"}** ${text}`, kind: "pair" } : { text, kind: "text" })
  }
  /** Writes a label by itself: `list` when what it stands for comes under it, else nothing did. */
  function endLabel(f: Frame, list = true) {
    if (f.label) f.blocks.push({ text: `**${f.label}${list && !/[:?!.…]$/.test(f.label) ? ":" : ""}**`, kind: "text" })
    f.label = ""
  }
  /** The dt that is open ends: a line of text is the label of the dd after it. */
  function endTerm(f: Frame) {
    if (f.term < 0) return
    flush(f)
    const own = f.blocks.slice(f.term), text = own[0]?.text ?? ""
    f.term = -1
    if (own.length !== 1 || own[0]!.kind !== "text" || /^(?:#{1,6} |```|[>|] )/.test(text)) return
    f.blocks.pop()
    f.label = text.replaceAll("**", "").replace(/\\?\n/g, " ")
  }

  function closeInlineTo(f: Frame, length: number) {
    while (f.inline.length > Math.max(1, length)) { fold(f, f.inline.length - 1); f.inline.pop() }
  }

  /** A block starts: the text before it ends, and so do an open paragraph and a heading that has its text. */
  function startBlock(tag: string, keepHeading = false) {
    const f = top()
    if (f.kind === "table" || f.kind === "list") return
    const had = f.dirty
    flush(f)
    if (had && !keepHeading) f.heading = 0
    const p = f.open[f.open.length - 1]
    if (p?.tag === "p") { f.open.pop(); closeInlineTo(f, p.inline) }
    if (tag) f.open.push({ tag, inline: f.inline.length })
    apart()
    last = "open"
  }

  /** A block ends: inline tags left open inside it end with it. Looks back a little way, so bad pages stay fast. */
  function endBlock(tag: string) {
    for (let s = stack.length - 1; s >= 0; s--) {
      const f = stack[s]!
      for (let i = f.open.length - 1; i >= Math.max(0, f.open.length - 64); i--) {
        if (f.open[i]!.tag !== tag) continue
        while (stack.length - 1 > s) pop()
        flush(f)
        if (tag === "dt") endTerm(f)
        if (tag === "dd" || tag === "dl") { endTerm(f); endLabel(f, false) }
        if (f.open.slice(i).some((o) => o.tag === "h")) f.heading = 0
        closeInlineTo(f, f.open[i]!.inline)
        f.open.length = i
        return
      }
      if (f.kind === "cell" || f.kind === "table") break
    }
    flush(sinkIfText())
  }
  const sinkIfText = () => (top().kind === "table" ? stack[stack.length - 2]! : top())

  /** Closes the innermost container and writes it into the one around it. */
  function pop() {
    const f = top()
    if (stack.length === 1) return
    flush(f)
    endTerm(f); endLabel(f, false)
    stack.pop()
    if (f.kind !== "cell" && f.kind !== "table") deepLists = deepQuotes = 0
    const parent = top()
    if (f.kind === "cell") {
      const text = f.blocks.map((b) => b.text).join(" ").replace(/\|/g, "\\|")
      if (f.cell) { f.cell.text = text; parent.row?.cells.push(f.cell) } else parent.caption = f.blocks.map((b) => b.text).join(" ")
      return
    }
    if (f.kind === "item") {
      if (!f.blocks.length) return
      if (parent.kind === "list") parent.items.push({ blocks: f.blocks, own: f.lead === "own" })
      else { flush(parent); endLabel(parent); parent.blocks.push({ text: indent(joinBlocks(f.blocks), "- ", "  "), kind: "item" }) }
      return
    }
    flush(parent)
    if (f.blocks.length || f.items.length || f.rows.length) endLabel(parent)
    if (f.kind === "quote" && f.blocks.length) parent.blocks.push({ text: indent(joinBlocks(f.blocks), "> ", "> "), kind: "text" })
    if (f.kind === "list" && f.items.length) {
      const text = f.items.map((item, i) => {
        const blocks = f.ordered ? dropNumber(item, f.start + i) : item.blocks
        const mark = f.ordered ? `${f.start + i}. ` : "- "
        return indent(joinBlocks(blocks), mark, " ".repeat(mark.length))
      }).join("\n")
      parent.blocks.push({ text, kind: "list" })
    }
    if (f.kind === "table") {
      if (f.caption) parent.blocks.push({ text: escapeLine(f.caption), kind: "text" })
      const text = tableText(f)
      if (text) parent.blocks.push({ text, kind: "text" })
    }
  }

  /** Closes up to the nearest open container of a kind, without leaving the table cell it is in. */
  function popTo(kind: Frame["kind"], stop: Frame["kind"][] = []) {
    for (let s = stack.length - 1; s > 0; s--) {
      const k = stack[s]!.kind
      if (k === kind) { while (stack.length > s) pop(); return }
      if (k === "cell" || k === "table" || stop.includes(k)) break
    }
    flush(sinkIfText())
  }

  /** Opens a container. A list straight inside a list belongs to the item before it. */
  function push(kind: Frame["kind"]): Frame {
    const f = top()
    if (f.kind === "list") {
      const item = frame("item")
      if (kind === "list") item.blocks = f.items.pop()?.blocks ?? []
      stack.push(item)
    }
    startBlock("")
    stack.push(frame(kind))
    return top()
  }

  function endPre() {
    if (!pre) return
    const { text, lang } = pre
    pre = undefined
    const body = text.join("").replace(/^\n/, "").trimEnd()
    if (!body) return
    if (top().kind === "cell") { add("`", body); flush(top()); return }
    const f = sink()
    flush(f)
    endLabel(f)
    const fence = "`".repeat(Math.max(3, longestRun(body) + 1))
    f.blocks.push({ text: `${fence}${lang}\n${body}\n${fence}`, kind: "text" })
  }

  function closeCell() { if (top().kind === "cell") pop() }

  function openTag(tag: string, raw: string) {
    if (pre) {
      if (tag === "code" && !pre.lang) pre.lang = language(raw)
      else if (tag === "br") pre.text.push("\n")
      else if (BLOCKS.has(tag) && pre.text.length && !pre.text[pre.text.length - 1]!.endsWith("\n")) pre.text.push("\n")
      return
    }
    const f = top()
    if (tag === "a" || MARKS.has(tag)) {
      const to = sink()
      opened(sideOf(tag))
      const link = tag === "a" ? to.inline.findIndex((x) => x.tag === "a") : -1
      if (link > 0) closeInlineTo(to, link) // a link can't hold another
      if (to.inline.length > MAX_INLINE) return
      const mark = MARKS.get(tag) ?? ""
      const open = to.inline.some((x) => x.mark === "`" || (mark && x.mark === mark))
      to.inline.push(inlineOf(tag, open ? "" : mark, tag === "a" && !to.inline.some((x) => x.mark === "`") ? linkTarget(attributes(raw).get("href") ?? "") : ""))
    } else if (tag === "br") { if (sinkIfText().dirty) add("=", "\n") }
    else if (tag === "img") {
      const at = attributes(raw)
      const file = /^data:/i.test(at.get("src") ?? "") ? "" : (at.get("src") ?? "").replace(/[?#].*$/, "").split("/").pop() ?? ""
      const alt = collapse(at.get("alt") ?? file).trim()
      if (alt) atom(`[image: ${escapeText(alt)}]`)
      else if (!at.has("alt")) atom("[image]")
    } else if (tag === "input") {
      const at = attributes(raw)
      if (at.get("type")?.toLowerCase() === "submit") atom(`[button: ${escapeText(collapse(at.get("value") ?? "Submit").trim())}]`)
    } else if (tag === "hr") {
      startBlock("")
      if (top().kind !== "cell") { const to = sink(); endLabel(to); to.blocks.push({ text: "---", kind: "text" }) }
    } else if (tag === "pre") {
      startBlock("")
      pre = { text: [], lang: language(raw) }
    } else if (HEADING.test(tag)) {
      startBlock("")
      const to = sink()
      to.heading = Number(tag[1])
      to.open.push({ tag: "h", inline: to.inline.length })
    } else if (f.kind === "table" && /^(?:blockquote|ul|ol|menu|li)$/.test(tag)) {
      return // straight inside a table, outside its cells: only the text counts
    } else if (tag === "blockquote") {
      if (f.kind === "cell" || stack.length >= MAX_FRAMES) { if (f.kind !== "cell") deepQuotes++; startBlock("") } else push("quote")
    } else if (tag === "ul" || tag === "ol" || tag === "menu") {
      if (f.kind === "cell" || stack.length >= MAX_FRAMES) { if (f.kind !== "cell") deepLists++; startBlock(""); return }
      const start = tag === "ol" ? parseInt(attributes(raw).get("start") ?? "1", 10) : 1
      const list = push("list")
      list.ordered = tag === "ol"
      list.start = start >= 0 && start < 1e8 ? start : 1
    } else if (tag === "li") {
      if (f.kind === "cell") { startBlock(""); add("=", "• ") }
      else if (deepLists) startBlock("")
      else {
        if (f.kind === "item") pop()
        if (top().kind !== "list") startBlock("")
        stack.push(frame("item"))
        apart()
      }
    } else if (tag === "table") {
      if (f.kind === "cell") { f.nested++; startBlock(""); return } // a table in a cell is written as its text
      if (f.kind === "table") pop()
      push("table")
    } else if (/^(?:tr|td|th|thead|tbody|tfoot|caption)$/.test(tag)) {
      if (f.kind === "cell" && f.nested) { startBlock(""); return }
      closeCell()
      const table = top()
      if (table.kind !== "table") { startBlock(""); return }
      if (tag === "td" || tag === "th") {
        if (!table.row) table.rows.push(table.row = { cells: [], head: table.inHead })
        const at = attributes(raw)
        const span = (k: string) => Math.min(100, Math.max(1, parseInt(at.get(k) ?? "1", 10) || 1))
        stack.push(frame("cell"))
        top().cell = { text: "", th: tag === "th", cols: span("colspan"), rows: span("rowspan") }
      } else if (tag === "tr") table.rows.push(table.row = { cells: [], head: table.inHead })
      else if (tag === "caption") stack.push(frame("cell"))
      else { table.inHead = tag === "thead"; table.row = undefined }
    } else if (BLOCKS.has(tag)) {
      if (tag === "dt" || tag === "dd") endTerm(f)
      startBlock(tag, tag !== "p")
      if (tag === "dt" && f.kind !== "list" && f.kind !== "table") { endLabel(f, false); f.term = f.blocks.length }
      if (tag === "summary" && top().kind !== "list" && top().kind !== "table" && top().inline.length <= MAX_INLINE) top().inline.push(inlineOf(tag, "**"))
    } else if (NO_SIDE.has(tag)) apart()
    else opened(sideOf(tag))
  }

  function closeTag(tag: string) {
    if (pre) {
      if (tag === "pre") { endPre(); return }
      if (BLOCKS.has(tag)) { if (pre.text.length && !pre.text[pre.text.length - 1]!.endsWith("\n")) pre.text.push("\n"); return }
      if (!/^(?:ul|ol|li|blockquote|table|tr|td|th)$/.test(tag)) return
      endPre() // the container the unclosed <pre> is in ends
    }
    const f = top()
    if (tag === "a" || MARKS.has(tag)) {
      const to = sinkIfText()
      for (let i = to.inline.length - 1; i > 0; i--) if (to.inline[i]!.tag === tag) { closeInlineTo(to, i); ended(tag, sideOf(tag)); return }
    } else if (HEADING.test(tag)) {
      endBlock("h")
    } else if (tag === "blockquote") {
      if (deepQuotes && f.kind !== "cell") { deepQuotes--; flush(sinkIfText()) } else popTo("quote")
    } else if (tag === "ul" || tag === "ol" || tag === "menu") {
      if (deepLists && f.kind !== "cell") { deepLists--; flush(sinkIfText()) } else popTo("list")
    } else if (tag === "li") {
      if (deepLists && f.kind !== "cell") flush(sinkIfText())
      else popTo("item", ["list", "quote"])
    } else if (tag === "table") {
      if (f.kind === "cell" && f.nested) { f.nested--; flush(f); return }
      closeCell()
      if (top().kind === "table") pop()
    } else if (/^(?:tr|td|th|thead|tbody|tfoot|caption)$/.test(tag)) {
      if (f.kind === "cell" && f.nested) { flush(f); return }
      closeCell()
      if (top().kind !== "table" || tag === "td" || tag === "th") return
      top().row = undefined
      if (tag === "thead") top().inHead = false
    } else if (BLOCKS.has(tag)) endBlock(tag)
    else if (NO_SIDE.has(tag)) apart()
    else ended(tag, sideOf(tag))
  }

  function text(s: string) {
    if (!s) return
    if (pre) { pre.text.push(decode(s)); return }
    if (!/[^ \t\n\f\r]/.test(s)) { if (sinkIfText().dirty) add("", " "); else if (last === "text") last = ""; return }
    add("", decode(s))
  }

  // Closing tags are searched for forwards only: one that wasn't found once is not searched for again.
  const missing = new Set<string>()
  const search = (re: RegExp, from: number) => {
    if (missing.has(re.source)) return null
    re.lastIndex = from
    const m = re.exec(src)
    if (!m) missing.add(re.source)
    return m
  }
  const flat = new Set<string>()
  /** Where a dropped element that can hold itself (svg, template, noscript) ends, or -1 if it isn't closed. */
  function skipTo(tag: string, from: number): number {
    const re = SKIP.get(tag)!
    let depth = 1, first = -1
    for (let m = search(re, from); m; m = re.exec(src)) {
      if (m[0][1] !== "/") { depth++; continue }
      const end = tagEnd(m.index + 2) + 1
      if (first < 0) first = end
      if (--depth === 0 || flat.has(tag)) return end
    }
    if (first >= 0) flat.add(tag) // badly nested: from here on the first closing tag ends it
    return first
  }

  /** The index of the ">" that ends the tag (a quoted value may hold one), or of the last character before
   *  another tag starts or the page ends. */
  function tagEnd(i: number): number {
    let value = false
    for (; i < n; i++) {
      const c = src.charCodeAt(i)
      if (c === 62) return i
      if (c === 60 && /[a-zA-Z/!]/.test(src[i + 1] ?? "")) return i - 1
      if (value && (c === 34 || c === 39)) {
        const q = src.indexOf(src[i]!, i + 1)
        if (q > 0) i = q
        value = false
      } else if (c === 61) value = true
      else if (c > 32) value = false
    }
    return n - 1
  }

  let at = 0
  let inHead = false
  while (at < n) {
    const lt = src.indexOf("<", at)
    if (lt < 0) { if (!inHead) text(src.slice(at)); break }
    const next = src[lt + 1] ?? ""
    if (!/[a-zA-Z/!?]/.test(next) || (next === "/" && !/[a-zA-Z>]/.test(src[lt + 2] ?? ""))) {
      if (!inHead) text(src.slice(at, lt + 1)) // a "<" that starts no tag is text
      at = lt + 1
      continue
    }
    if (!inHead) text(src.slice(at, lt))
    if (next === "!" || next === "?") {
      const comment = src.startsWith("<!--", lt)
      const end = comment ? src.indexOf("-->", lt + 2) : src.indexOf(">", lt)
      at = end < 0 ? n : end + (comment ? 3 : 1)
      continue
    }
    const close = next === "/"
    NAME.lastIndex = lt + (close ? 2 : 1)
    const tag = (NAME.exec(src)?.[0] ?? "").toLowerCase()
    const end = tagEnd(lt + (close ? 2 : 1) + tag.length)
    at = end + 1
    if (close) {
      if (tag === "head") inHead = false
      else if (!inHead) closeTag(tag)
      continue
    }
    if (tag === "head") { inHead = !!search(HEAD_END, at); continue }
    if (tag === "script" || tag === "style") {
      const m = search(tag === "script" ? SCRIPT_END : STYLE_END, at)
      at = m ? tagEnd(m.index + m[0].length) + 1 : n
      continue
    }
    if (tag === "title" || tag === "textarea") {
      const m = search(tag === "title" ? TITLE_END : TEXTAREA_END, at)
      if (!m) continue
      if (tag === "textarea") { if (!inHead) text(src.slice(at, m.index)) }
      else title ||= collapse(decode(src.slice(at, m.index))).trim()
      at = tagEnd(m.index + m[0].length) + 1
      continue
    }
    if (SKIP.has(tag)) {
      if (tag === "svg" && src[end - 1] === "/") continue
      const to = skipTo(tag, at)
      if (to >= 0) at = to
      continue
    }
    if (inHead) { if (/^(?:meta|link|base)$/.test(tag)) continue; inHead = false }
    if (tag === "button") {
      const m = search(BUTTON, at)
      if (m?.[0][1] === "/") {
        // The label is the button's text, without the tags in it.
        const label = collapse(decode(src.slice(at, Math.min(m.index, at + 10_000)).replace(/<!--[\s\S]*?-->|<(svg|style)\b[\s\S]*?<\/\1\s*>|<\/?[a-zA-Z][^<>]*>?/gi, " "))).trim()
        if (label) { if (pre) pre.text.push(`[button: ${label}]`); else atom(`[button: ${escapeText(label)}]`) }
        at = tagEnd(m.index + m[0].length) + 1
      }
      continue
    }
    openTag(tag, src.slice(lt, at))
  }

  endPre()
  while (stack.length > 1) pop()
  const root = stack[0]!
  flush(root)
  endTerm(root); endLabel(root, false)
  if (title && !sawH1) root.blocks.unshift({ text: `# ${escapeText(title)}${title.endsWith("#") ? " #" : ""}`, kind: "text" })
  const out = joinBlocks(root.blocks)
  return out && out + "\n"
}

const NAME = /[a-zA-Z0-9:-]*/y
const HEAD_END = /<\/head\b/gi, SCRIPT_END = /<\/script\b/gi, STYLE_END = /<\/style\b/gi
const TITLE_END = /<\/title\b/gi, TEXTAREA_END = /<\/textarea\b/gi, BUTTON = /<\/?button\b/gi
const SKIP = new Map([["svg", /<\/?svg\b/gi], ["template", /<\/?template\b/gi], ["noscript", /<\/?noscript\b/gi]])

/** The language in a class such as "language-ts". */
function language(raw: string): string {
  return attributes(raw).get("class")?.match(/(?:^|\s)lang(?:uage)?-([\w+#.-]+)/)?.[1] ?? ""
}
