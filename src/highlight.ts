// Syntax colours for the files view: source text in, coloured tokens per line out. No screen, no dependency.
//
// One tokenizer walks the source and reads what it needs from a table per language: how strings and comments
// open and close, the keywords, and a few whole-token patterns. It colours, it does not parse: valid code comes
// out right, odd code comes out readable. Whatever the input, a line's tokens joined are that line.
import { extname } from "node:path"

export type Kind = "plain" | "keyword" | "string" | "comment" | "number" | "key" | "punct"
export type Token = { text: string; kind: Kind }

/** A string or comment: how it opens, and where it ends. Every pattern in this file is sticky (`y`). */
type Span = {
  open: RegExp
  /** The closing text, which may depend on the opening. Without one (and without `end`) it runs to the line's end. */
  close?: string | ((open: RegExpExecArray) => string)
  /** Finds the end itself, given the place after the opening; -1 when this is no such span after all. */
  end?: (s: string, from: number) => number
  /** How the closing text is written inside: after a backslash, or doubled. */
  esc?: "backslash" | "double"
  /** Ends with its line even when it is not closed, so a stray quote spoils one line and not the rest of the file. */
  line?: boolean
  /** Default "string". */
  kind?: Kind
  /** Only where a value may start: tells a regex literal from a division. */
  operand?: boolean
}

type Lang = {
  spans: Span[]
  words: Set<string>
  /** Words that are keywords only in front of a name, a string or a bracket (`type X`, but not `type = 1`). */
  soft?: Set<string>
  anyCase?: boolean
  /** What a word is, when not letters, digits, `_` and `$`. */
  word?: RegExp
  /** Characters right after which a word is never a keyword (`x.default`). Default ".". */
  glue?: string
  /** Whole tokens, tried before anything else. */
  rules?: [RegExp, Kind][]
  /** What follows a string (or a YAML scalar) that is a property name. */
  keyAfter?: RegExp
  /** A string whose text starts on the line after its opening: shell heredocs, YAML `|` blocks. */
  body?: { open: RegExp; end: (s: string, from: number, open: RegExpExecArray) => number }
  /** Backtick strings with `${code}` in them. */
  template?: boolean
  /** Unquoted text is one value up to the line's end, not separate words. */
  yaml?: boolean
}

const set = (s: string) => new Set(s.split(" "))
const comment = (open: RegExp): Span => ({ open, kind: "comment" })
const SLASHES = comment(/\/\//y)
const BLOCK: Span = { open: /\/\*/y, close: "*/", kind: "comment" }
const DOUBLE: Span = { open: /"/y, close: '"', esc: "backslash", line: true }
const SINGLE: Span = { open: /'/y, close: "'", esc: "backslash", line: true }

const SCRIPT: Lang = {
  spans: [SLASHES, BLOCK, DOUBLE, SINGLE, { open: /(?<!<)\//y, end: regexEnd, operand: true }],
  template: true,
  words: set("await break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof let new null return super switch this throw true try typeof undefined var void while with yield"),
  soft: set("abstract as asserts async declare from get implements infer interface is keyof module namespace of override private protected public readonly satisfies set static type unique using"),
}

const LANGS = new Map<string, Lang>([
  ["typescript", SCRIPT],
  ["javascript", SCRIPT],
  ["json", {
    spans: [DOUBLE, SLASHES, BLOCK],
    words: set("true false null"),
    rules: [[/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y, "number"]],
    keyAfter: /\s*:/y,
  }],
  ["python", {
    spans: [
      comment(/#/y),
      { open: /[rbfut]{0,2}("""|''')/iy, close: (m) => m[1], esc: "backslash" },
      { open: /[rbfut]{0,2}(["'])/iy, close: (m) => m[1], esc: "backslash", line: true },
    ],
    words: set("False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield"),
    soft: set("case match type"),
  }],
  ["shell", {
    spans: [
      comment(/(?<![^\s;(])#/y),
      { open: /\$'/y, close: "'", esc: "backslash" },
      { open: /'/y, close: "'" },
      { open: /"/y, close: '"', esc: "backslash" },
    ],
    words: set("break case continue declare do done elif else esac exit export fi for function if in local readonly return select shift source then unset until while"),
    word: /[A-Za-z_\u0080-\uffff][\w./:\u0080-\uffff-]*/y,
    glue: "./=-",
    // $names, escaped characters, --options, and `<<<`, which is not a heredoc.
    rules: [[/\$(?:\w+|[#?$!@*-])/y, "plain"], [/\\[\s\S]/y, "plain"], [/--?[A-Za-z][\w-]*/y, "plain"], [/<<</y, "punct"]],
    body: { open: /<<-?[ \t]*\\?(["']?)([A-Za-z_]\w*)\1/y, end: heredocEnd },
  }],
  ["yaml", {
    spans: [comment(/(?<!\S)#/y), { open: /"/y, close: '"', esc: "backslash" }, { open: /'/y, close: "'", esc: "double" }],
    words: set("true false null yes no on off ~"),
    anyCase: true,
    yaml: true,
    // Document marks, list dashes, the colon after a key; then anchors, aliases and tags.
    rules: [[/(?:---|\.\.\.|[-?])(?=\s|$)|:/y, "punct"], [/[&*!][^\s,[\]{}]*/y, "plain"]],
    keyAfter: /[ \t]*:/y,
    body: { open: /[|>][-+\d]*(?=[ \t]*(?:#[^\n]*)?\r?(?:\n|$))/y, end: blockScalarEnd },
  }],
  ["toml", {
    spans: [
      comment(/#/y),
      { open: /"""/y, close: '"""', esc: "backslash" },
      { open: /'''/y, close: "'''" },
      DOUBLE,
      { open: /'/y, close: "'", line: true },
    ],
    words: set("true false inf nan"),
    rules: [
      [/(?<=^[ \t]*)\[\[?[^\],\n]*\]\]?(?=[ \t]*(?:#|\r?$))/my, "key"],
      [/(?<![\w.-])[\w.-]+(?=[ \t]*=)/y, "key"],
      [/\d{4}-\d\d-\d\d(?:[Tt ]\d\d:\d\d:\d\d(?:\.\d+)?(?:[Zz]|[+-]\d\d:\d\d)?)?|\d\d:\d\d:\d\d(?:\.\d+)?/y, "number"],
      [/[+-]\d[\w.]*/y, "number"],
    ],
    keyAfter: /[ \t]*=/y,
  }],
  ["lua", {
    spans: [
      { open: /--\[(=*)\[/y, close: (m) => `]${m[1]}]`, kind: "comment" },
      comment(/--/y),
      { open: /\[(=*)\[/y, close: (m) => `]${m[1]}]` },
      DOUBLE,
      SINGLE,
    ],
    words: set("and break do else elseif end false for function goto if in local nil not or repeat return then true until while"),
  }],
  ["css", {
    spans: [BLOCK, DOUBLE, SINGLE],
    words: new Set(),
    word: /-{0,2}[A-Za-z_\u0080-\uffff][\w\u0080-\uffff-]*/y,
    rules: [
      [/@[\w-]+|!important\b/iy, "keyword"],
      // A name at the start of a declaration, not of a nested selector such as `a:hover {`.
      [/(?<=(?:^|[;{}/])\s*)[\w-]+(?=\s*:[^;{}]*(?:[;}]|$))/y, "key"],
      [/#[\da-f]{3,8}\b(?<=:[^;{}\n]{0,400})/iy, "number"],
      [/\d+(?:\.\d+)?%/y, "number"],
    ],
  }],
  ["sql", {
    spans: [
      comment(/--/y),
      BLOCK,
      { open: /e'/iy, close: "'", esc: "backslash" },
      { open: /'/y, close: "'", esc: "double" },
      { open: /"/y, close: '"', esc: "double", line: true },
      { open: /`/y, close: "`", line: true },
    ],
    anyCase: true,
    words: set("add all alter and as asc begin between by cascade case check column commit conflict constraint create cross default delete desc distinct do drop else end exists false foreign from full function group having if in index inner insert into is join key language left like limit not nothing null offset on or order outer over partition primary recursive references replace returning returns right rollback select set table then trigger true union unique update using values view when where with"),
  }],
  ["go", {
    spans: [SLASHES, BLOCK, { open: /`/y, close: "`" }, DOUBLE, SINGLE],
    words: set("break case chan const continue default defer else fallthrough false for func go goto if import interface iota map nil package range return select struct switch true type var"),
  }],
  ["rust", {
    spans: [
      SLASHES,
      { open: /\/\*/y, end: nestedCommentEnd, kind: "comment" },
      { open: /[bc]?r(#*)"/y, close: (m) => `"${m[1]}` },
      { open: /[bc]?"/y, close: '"', esc: "backslash" },
    ],
    words: set("Self as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self static struct super trait true type unsafe use where while"),
    // 'a' is a character, 'a alone a lifetime.
    rules: [[/b?'(?:\\(?:u\{[\da-fA-F_]*\}|x[\da-fA-F]{2}|.)|[^\\'\n])'/uy, "string"], [/'[A-Za-z_]\w*/y, "plain"]],
  }],
])

/** File extensions, which are also the short names people write after ``` in markdown. */
const EXTENSIONS = new Map(Object.entries({
  typescript: "ts tsx mts cts", javascript: "js jsx mjs cjs", json: "json jsonc json5 jsonl ndjson", python: "py pyi pyw",
  shell: "sh bash zsh ksh", yaml: "yaml yml", toml: "toml", lua: "lua", css: "css", sql: "sql", go: "go", rust: "rs",
}).flatMap(([lang, exts]) => exts.split(" ").map((e): [string, string] => [e, lang])))

/** The language of a file, from its extension; "" when unknown. */
export function langOf(path: string): string {
  return EXTENSIONS.get(extname(path).slice(1).toLowerCase()) ?? ""
}

const SPACE = /\s+/y
// Everything outside ASCII counts as a letter, so accents, emoji and other scripts stay in one piece.
const WORD = /[A-Za-z_$\u0080-\uffff][\w$\u0080-\uffff]*/y
const NUMBER = /(?:0[xXbBoO][\da-fA-F_]+|(?:\d[\d_]*(?:\.\d[\d_]*)?|(?<![\w)\].])\.\d[\d_]*)(?:[eE][+-]?\d+)?)\w*/y
const YAML_NUMBER = /^[-+]?(?:0x[\da-f]+|0o[0-7]+|(?:\d[\d_]*(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?|\.inf|\.nan)$/i
const SOFT_NEXT = /[ \t]+[\w$"'`{[(*]/y
/** Keywords that are values: a `/` after one divides. */
const VALUE_WORDS = set("this super null true false undefined")

/** The tokens of each source line (split at "\n"). Every line has at least one token; an empty line has one with
 *  empty text. `lang` is a name from langOf or an extension; with any other, each line is one plain token. */
export function highlight(source: string, lang: string): Token[][] {
  const name = lang.toLowerCase()
  const L = LANGS.get(EXTENSIONS.get(name) ?? name)
  if (!L) return source.split("\n").map((text): Token[] => [{ text, kind: "plain" }])

  const lines: Token[][] = []
  let cur: Token[] = []
  const add = (text: string, kind: Kind) => {
    const last = cur[cur.length - 1]
    if (last && last.kind === kind && (kind === "plain" || kind === "punct")) last.text += text
    else cur.push({ text, kind })
  }
  /** Adds a token, cut at its line ends: this is what keeps a long comment coloured on every line. */
  const emit = (text: string, kind: Kind) => {
    let from = 0
    for (let nl = text.indexOf("\n"); nl >= 0; nl = text.indexOf("\n", from)) {
      if (nl > from || !cur.length) add(text.slice(from, nl), kind)
      lines.push(cur); cur = []; from = nl + 1
    }
    if (from < text.length) add(text.slice(from), kind)
  }

  let i = 0
  let value = false // the last token was a value, so a `/` here divides
  let flow = 0 // open YAML [ and {
  const braces: number[] = [] // per open `${`, how many { are open inside it
  let inText = false // just after a `}` that goes back to template text
  let body: ((from: number) => number) | undefined // finds the end of the string that starts on the next line
  const at = (re: RegExp, pos = i) => { re.lastIndex = pos; return re.exec(source) }

  /** Where the token at `i` ends, and its kind. Always at least one character. */
  const next = (): [number, Kind] => {
    for (const [re, kind] of L.rules ?? []) if (at(re)) return [re.lastIndex, kind]
    for (const s of L.spans) {
      if (s.operand && value) continue
      const m = at(s.open)
      if (!m) continue
      const from = s.open.lastIndex
      const end = s.end ? s.end(source, from) : closeAt(source, from, typeof s.close === "function" ? s.close(m) : s.close, s)
      if (end < 0) continue
      const kind = s.kind ?? "string"
      return [end, kind === "string" && L.keyAfter && at(L.keyAfter, end) ? "key" : kind]
    }
    if (L.body) {
      const b = L.body, m = at(b.open)
      if (m) { body = (from) => b.end(source, from, m); return [b.open.lastIndex, "punct"] }
    }
    const c = source[i]
    if (L.yaml) {
      if ("[]{},".includes(c)) { flow = Math.max(0, flow + ("[{".includes(c) ? 1 : c === "," ? 0 : -1)); return [i + 1, "punct"] }
      const end = scalarEnd(source, i, flow > 0)
      if (at(L.keyAfter!, end)) return [end, "key"]
      const text = end - i < 40 ? source.slice(i, end).toLowerCase() : ""
      return [end, L.words.has(text) ? "keyword" : YAML_NUMBER.test(text) ? "number" : "plain"]
    }
    if (L.template) {
      if (c === "`") return [templateTextEnd(source, i + 1), "string"]
      if (c === "$" && source[i + 1] === "{") { braces.push(0); return [i + 2, "punct"] }
      if (braces.length && c === "{") braces[braces.length - 1]++
      if (braces.length && c === "}" && braces[braces.length - 1]-- === 0) { braces.pop(); inText = true }
    }
    if (at(NUMBER)) return [NUMBER.lastIndex, "number"]
    const re = L.word ?? WORD, m = at(re)
    if (!m) return [i + 1, "punct"]
    const end = re.lastIndex, word = L.anyCase ? m[0].toLowerCase() : m[0]
    // After a dot a word is a member (`x.delete`), but after `...` it is code again.
    const member = i > 0 && (L.glue ?? ".").includes(source[i - 1]) && source[i - 2] !== "."
    const keyword = !member && (L.words.has(word) || (L.soft?.has(word) && at(SOFT_NEXT, end)))
    return [end, keyword ? "keyword" : "plain"]
  }

  if (source.startsWith("#!/")) { i = closeAt(source, 0); emit(source.slice(0, i), "comment") }
  while (i < source.length) {
    if (inText) {
      inText = false; value = true
      const end = templateTextEnd(source, i)
      emit(source.slice(i, end), "string"); i = end
      continue
    }
    const space = at(SPACE)
    if (space) {
      const nl = body ? space[0].indexOf("\n") : -1
      const end = nl < 0 ? i + space[0].length : i + nl + 1
      emit(source.slice(i, end), "plain"); i = end
      if (body && nl >= 0) {
        const stop = body(i)
        body = undefined
        emit(source.slice(i, stop), "string"); i = stop
      }
      continue
    }
    const [end, kind] = next(), text = source.slice(i, end)
    emit(text, kind); i = end
    if (kind !== "comment") value = kind === "punct" ? ")]}".includes(text[text.length - 1]) : kind !== "keyword" || VALUE_WORDS.has(text)
  }
  if (!cur.length) cur.push({ text: "", kind: "plain" })
  lines.push(cur)
  return lines
}

/** The place after the closing text, or the end of the source; the line's end for a span that stops there. */
function closeAt(s: string, from: number, close?: string, how: Pick<Span, "esc" | "line"> = {}): number {
  if (!close || (!how.esc && !how.line)) {
    const hit = s.indexOf(close ?? "\n", from)
    return hit < 0 ? s.length : hit + (close?.length ?? 0)
  }
  for (let j = from; j < s.length; j++) {
    const c = s[j]
    if (c === "\\" && how.esc === "backslash") j++
    else if (c === "\n" && how.line) return j
    else if (c === close[0] && s.startsWith(close, j)) {
      if (how.esc !== "double" || !s.startsWith(close, j + close.length)) return j + close.length
      j += close.length
    }
  }
  return s.length
}

/** Template text runs to its closing backtick, or up to a `${`. */
function templateTextEnd(s: string, from: number): number {
  for (let j = from; j < s.length; j++) {
    if (s[j] === "\\") j++
    else if (s[j] === "`") return j + 1
    else if (s[j] === "$" && s[j + 1] === "{") return j
  }
  return s.length
}

/** A regex literal closes on its own line, at a `/` outside [ ]; its flags are part of it. The search has a limit,
 *  so a long line full of slashes stays quick. */
function regexEnd(s: string, from: number): number {
  let inSet = false
  for (let j = from; j < Math.min(s.length, from + 1000) && s[j] !== "\n"; j++) {
    if (s[j] === "\\") j++
    else if (s[j] === "[") inSet = true
    else if (s[j] === "]") inSet = false
    else if (s[j] === "/" && !inSet) {
      do j++; while (s[j] >= "a" && s[j] <= "z")
      return j
    }
  }
  return -1
}

/** Rust block comments can hold others. */
function nestedCommentEnd(s: string, from: number): number {
  const mark = /\/\*|\*\//g
  mark.lastIndex = from
  let depth = 1
  for (let m = mark.exec(s); m; m = mark.exec(s)) if ((depth += m[0] === "/*" ? 1 : -1) === 0) return mark.lastIndex
  return s.length
}

/** A heredoc runs up to the line that holds only its tag. Without one it was a shift (`1<<n`): no text. */
function heredocEnd(s: string, from: number, open: RegExpExecArray): number {
  const tag = new RegExp(`^${open[0].startsWith("<<-") ? "\\t*" : ""}${open[2]}\\r?$`, "gm")
  tag.lastIndex = from
  return tag.exec(s)?.index ?? from
}

/** A YAML block runs while lines are indented like its first one, which is deeper than the line that opened it. */
function blockScalarEnd(s: string, from: number, open: RegExpExecArray): number {
  const indentAt = (pos: number) => { let k = pos; while (s[k] === " ") k++; return k - pos }
  const parent = indentAt(s.lastIndexOf("\n", open.index) + 1)
  let indent = -1, end = from
  for (let j = from; j < s.length;) {
    const own = indentAt(j), stop = closeAt(s, j)
    if (s.slice(j, stop).trim()) {
      if (indent < 0) indent = own
      if (indent <= parent || own < indent) break
      end = stop
    }
    j = stop + 1
  }
  return end
}

/** An unquoted YAML value or key runs to `: `, ` #` or the line's end; inside [ ] and { } also to `,` or a bracket. */
function scalarEnd(s: string, from: number, inFlow: boolean): number {
  const space = (c: string | undefined) => c === undefined || c === " " || c === "\t" || c === "\r" || c === "\n"
  let end = from + 1
  for (let j = from + 1; j < s.length && s[j] !== "\n"; j++) {
    const c = s[j]
    if (space(c)) continue
    if (c === "#" && space(s[j - 1])) break
    if (c === ":" && (space(s[j + 1]) || (inFlow && ",]}".includes(s[j + 1])))) break
    if (inFlow && ",[]{}".includes(c)) break
    end = j + 1
  }
  return end
}
