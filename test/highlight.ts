// The tokens of highlight(): nothing lost on any line, the right kinds, no throw, and fast enough for a big file.
import { readdirSync, readFileSync } from "node:fs"
import { highlight, langOf, type Kind, type Token } from "../src/highlight.ts"

let bad = 0
const check = (name: string, ok: boolean, why: unknown = "") => {
  if (!ok) bad++
  console.log(ok ? `ok    ${name}` : `FAIL  ${name} ${typeof why === "string" ? why : JSON.stringify(why)}`)
}
const text = (line: Token[]) => line.map((t) => t.text).join("")
/** The first line that is not its tokens joined, or undefined when every line is. */
const broken = (source: string, out: Token[][]) => {
  const lines = source.split("\n")
  return out.length !== lines.length ? `${out.length} lines for ${lines.length}` : lines.find((l, i) => text(out[i]) !== l || !out[i].length)
}

const dir = new URL("fixtures/code/", import.meta.url)
const samples = new Map(readdirSync(dir).sort().map((f) => [f, readFileSync(new URL(f, dir), "utf8")]))
const langs = new Set([...samples.keys()].map(langOf))
check("a sample for each of the 11 languages", langs.size === 11 && !langs.has(""), [...langs])
for (const [file, source] of samples) {
  const out = highlight(source, langOf(file)), miss = broken(source, out)
  check(`${file}: tokens joined equal each line`, miss === undefined, miss)
  check(`${file}: is coloured`, new Set(out.flat().map((t) => t.kind)).size >= 4, out.flat().map((t) => t.kind))
}

/** Looks at one sample: `is` wants a token with exactly this text and kind on the line that contains `on`,
 *  `whole` wants every token of each line from the one that contains `from` to the one that contains `to`. */
const sample = (file: string) => {
  const source = samples.get(file)!, lines = source.split("\n"), out = highlight(source, langOf(file))
  const lineOf = (part: string) => { const n = lines.findIndex((l) => l.includes(part)); if (n < 0) throw new Error(`${file} has no "${part}"`); return n }
  return {
    is: (what: string, on: string, token: string, kind: Kind) => {
      const line = out[lineOf(on)]
      check(`${file}: ${what}`, line.some((t) => t.kind === kind && (kind === "plain" || kind === "punct" ? t.text.includes(token) : t.text === token)), line)
    },
    whole: (what: string, from: string, to: string, kind: Kind) => {
      const part = out.slice(lineOf(from), lineOf(to) + 1)
      check(`${file}: ${what}`, part.length > 0 && part.flat().every((t) => t.kind === kind || (t.kind === "plain" && !t.text.trim() && t.text !== "")), part)
    },
  }
}

const ts = sample("sample.ts")
ts.is("const is a keyword", "const TAX", "const", "keyword")
ts.is("a quoted string is one string token", "import {", '"node:path"', "string")
ts.is("a string with escaped quotes is one token", "const type", '"a \\"quoted\\" one"', "string")
ts.is("a // comment is a comment", "Prices are", "// Prices are in cents.", "comment")
ts.whole("every line of a block comment is a comment, the empty one too", "/*", " */", "comment")
ts.is("a number", "TAX =", "0.19", "number")
ts.is("a regex literal is one string token, backticks and all", "ticks =", "/`([^`/]+)`/g", "string")
ts.is("a division is not a regex", "const total", "100", "number")
ts.is("a template string keeps its colour on its next lines", "total: ${", " // not a comment", "string")
ts.is("code inside ${ } is code", "ticks.map", " ticks, ", "string")
ts.is("the code after a template string is code again", "export const after", "const", "keyword")
ts.is("type is a keyword in front of a name", "export type", "type", "keyword")
ts.is("and a plain word in front of =", "const type", "type", "plain")
ts.is("a member named like a keyword is plain", "const type", "default", "plain")

const json = sample("sample.json")
json.is("a property name is a key", "8080", '"port"', "key")
json.is("a number is a number", "8080", "8080", "number")
json.is("a negative number is one token", "ratio", "-1.5e3", "number")
json.is("a string value is a string", "note", '"a \\"quoted\\" word: and // no comment"', "string")
json.is("true is a keyword", "ready", "true", "keyword")

const py = sample("sample.py")
py.whole("a triple-quoted string is a string on every line", '"""Prices', "It's more", "string")
py.is("a prefix is part of the string", "re.compile", 'r"^#\\d+"', "string")
py.is("a # comment", "RATE = ", "# tax", "comment")
py.is("match is a keyword as a statement", "match cents", "match", "keyword")
py.is("and a plain word as a name", "match = None", "match", "plain")

const sh = sample("sample.sh")
sh.is("$# starts no comment", "count=$#", "rest", "plain")
sh.is("a string runs over lines", "on two lines", '  on two lines"', "string")
sh.whole("a heredoc is a string", "don't stop", "don't stop", "string")
sh.is("the code after it is code again", "for f in", "for", "keyword")
sh.is("a comment at the end of a line", "for f in", "# last", "comment")

const yaml = sample("sample.yaml")
yaml.is("a key", "name: it's", "name", "key")
yaml.is("an apostrophe in a value opens no string", "name: it's", "it's a build", "plain")
yaml.is("a # in a value opens no comment", "site:", "https://example.com/#top", "plain")
yaml.is("keys inside { }", "env:", "PORT", "key")
yaml.is("a number inside { }", "env:", "8080", "number")
yaml.whole("a | block is a string on every line", "# not a comment", "echo", "string")
yaml.is("the key after it is a key", "name: after", "name", "key")
yaml.is("a comment", "checkout@v4", "# pinned", "comment")

const toml = sample("sample.toml")
toml.is("a table is a key", "[package]", "[package]", "key")
toml.is("a name is a key", "version", "version", "key")
toml.is("a date is a number", "released", "2026-01-31T10:00:00Z", "number")
toml.whole('a """ string is a string on every line', "Two lines, #", 'with "quotes"', "string")

const lua = sample("sample.lua")
lua.whole("a --[[ ]] comment is a comment on every line", "--[[", "two lines", "comment")
lua.whole("a [==[ ]==] string is a string on every line", "one ]] two", "three", "string")
lua.is("the code after it is code again", "local function", "local", "keyword")

const css = sample("sample.css")
css.whole("a comment is a comment on every line", "/* A", "on paper", "comment")
css.is("a property is a key", "margin", "margin", "key")
css.is("a nested selector with a colon is not", "a:focus", "a", "plain")
css.is("and the property inside it is", "a:focus", "color", "key")
css.is("a colour is a number", "--ink: ", "#1a2b3c", "number")
css.is("a size keeps its unit", "margin", "1.5em", "number")
css.is("an at-rule is a keyword", "@media", "@media", "keyword")

const sql = sample("sample.sql")
sql.is("keywords in either case", "SELECT", "SELECT", "keyword")
sql.is("(lower)", "from receipts", "from", "keyword")
sql.is("a doubled quote stays in its string", "SELECT", "'it''s -- fine'", "string")

const go = sample("sample.go")
go.whole("a backtick string is a string on every line", "don't", "don't", "string")
go.is("the code after it is code again", "func Print", "func", "keyword")

const rs = sample("sample.rs")
rs.whole("a nested block comment is a comment on every line", "/* outer", "a comment */", "comment")
rs.is("a lifetime opens no string", "pub struct", "u32", "plain")
rs.is("a quote character is a string", "let quote", "'\"'", "string")
rs.is("a raw string ends at its own mark", 'string"#', 'string"#', "string")
rs.is("a range is two numbers", "for i in", "0", "number")
rs.is("(its end)", "for i in", "10u32", "number")

// Any input: an unknown language, nothing at all, and every sample cut off anywhere and read as every language.
const plain = highlight("one\n\n\ttwo  \"x\n", "cobol")
check("an unknown language is one plain token per line", JSON.stringify(plain) === JSON.stringify(["one", "", "\ttwo  \"x", ""].map((t) => [{ text: t, kind: "plain" }])), plain)
check("langOf", langOf("/a/b.TSX") === "typescript" && langOf("x.mjs") === "javascript" && langOf("c.yml") === "yaml" && langOf("notes.xyz") === "" && langOf("Makefile") === "" && langOf(".zshrc") === "")
const all = [...langs, "javascript", "", "constructor", "__proto__"]
let threw = ""
for (const lang of all) try { if (JSON.stringify(highlight("", lang)) !== '[[{"text":"","kind":"plain"}]]') threw ||= `"${lang}" gave something else` } catch (e) { threw ||= `${lang}: ${e}` }
check("an empty string is one empty plain token, in every language", !threw, threw)
let odd = "", cuts = 0
const mixed = [...samples.values(), "\r\n\ta\r\n", "é 日本 👩‍💻 \ud800 \0 \x1b[0m", "\\", "'\\", "\"\\\n", "`${`${", "}}`", "/[/", "<<A\n", "a: |\n", "/*/", "--[==[", 'r##"'].flatMap((s) => {
  const parts: string[] = [s]
  for (let from = 0; from < s.length; from += 7) parts.push(s.slice(from), s.slice(from, from + 40))
  return parts
})
for (const lang of all) for (const s of mixed) {
  cuts++
  try { const miss = broken(s, highlight(s, lang)); if (miss !== undefined) odd ||= `${lang}: ${JSON.stringify(s)} at ${JSON.stringify(miss)}` } catch (e) { odd ||= `${lang}: ${JSON.stringify(s)} threw ${e}` }
}
check(`${cuts} cut-off and mismatched inputs lose nothing and throw nothing`, !odd, odd)

const unit = samples.get("sample.ts")!.trimEnd().split("\n")
const big = Array.from({ length: 20_000 }, (_, i) => unit[i % unit.length]).join("\n")
const t0 = performance.now(), n = highlight(big, "typescript").length, ms = performance.now() - t0
check(`${n} lines of TypeScript in ${Math.round(ms)} ms (limit 1000)`, n === 20_000 && ms < 1000)

const quotes = '"'.repeat(200_000), t1 = performance.now()
for (const lang of langs) highlight(quotes, lang)
const quotesMs = performance.now() - t1
check(`one line of 200000 quotes, in every language, in ${Math.round(quotesMs)} ms (limit 5000)`, quotesMs < 5000)

console.log(bad ? `${bad} failed` : "all ok"); process.exit(bad ? 1 : 0)
