// A markdown file's headings and links, for moving around in the files view. No screen, no dependency.
//
// Reads the source, not the rendered page: `line` is always the 0-based line in the file as it is on disk, with
// frontmatter and code blocks counted but not read.
import { dirname, resolve } from "node:path"

export type Heading = { level: number; text: string; line: number }
export type Link = { text: string; target: string; kind: "file" | "url" | "anchor"; path?: string; anchor?: string; line: number }

/** The `#` headings, with their text as a reader sees it (no `**`, backticks or link targets). */
export function headings(source: string): Heading[] {
  return prose(source).flatMap((text, line) => {
    const m = text?.match(/^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/)
    return m ? [{ level: m[1].length, text: plain((m[2] ?? "").trimEnd().replace(/(?:^|[ \t]+)#+$/, "")), line }] : []
  })
}

/** The anchor GitHub gives a heading: `Next steps!` is `next-steps`. A page's second heading of that name gets `-1`
 *  after it, the third `-2`: that is up to the caller. */
export function anchorOf(heading: string): string {
  return heading.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{Nd}\p{Pc}\- ]/gu, "").replaceAll(" ", "-")
}

// Link text may hold one level of [ ], a target one level of ( ).
const TEXT = String.raw`\[(?<label>(?:[^\[\]\\]|\\[\s\S]|\[[^\[\]]*\])*)\]`
const TARGET = String.raw`\(\s*(?:<(?<angled>[^<>\n]*)>|(?<target>(?:[^\s()\\]|\\.|\([^\s()]*\))*))(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*\)`
const WIKI = String.raw`\[\[(?<wiki>[^\[\]|\n]+?)(?:\\?\|(?<alias>[^\[\]\n]*))?\]\]`
const AUTO = String.raw`<(?<url>(?:[a-z][a-z\d+.-]*:\/\/|mailto:)[^\s<>]+)>`
/** The first match from the left wins, so an escape or a code span (the first two) hides a link inside it. */
const INLINE = new RegExp(String.raw`\\[\s\S]|(?<!${"`"})(?<ticks>${"`"}+)(?!${"`"})[\s\S]*?(?<!${"`"})\k<ticks>(?!${"`"})|(?<image>!?)(?:${TEXT}${TARGET}|${WIKI})|${AUTO}`, "gi")

/** `[text](target)`, `<https://…>` and `[[wiki]]` links, in the order they are written. Images are not links. */
export function links(source: string, fromFile: string): Link[] {
  const out: Link[] = []
  for (const { text, line } of blocks(prose(source))) {
    let at = line, seen = 0
    for (const m of text.matchAll(INLINE)) {
      const { image, label, angled, target, wiki, alias, url } = m.groups!
      at += text.slice(seen, m.index).split("\n").length - 1
      seen = m.index
      if (image) continue
      if (url) out.push({ text: url, target: url, kind: "url", line: at })
      else if (wiki) out.push({ text: (alias || wiki).trim(), ...resolved(wiki.trim(), fromFile, true), line: at })
      else if (angled || target) out.push({ text: plain(label), ...resolved(angled || unescape(target), fromFile, false), line: at })
    }
  }
  return out
}

/** What a target points at. A scheme has no dot, so `cli.ts:42` is a file and `https:` is not. */
function resolved(target: string, fromFile: string, wiki: boolean): Pick<Link, "target" | "kind" | "path" | "anchor"> {
  if (!wiki && /^(?:[a-z][a-z\d+-]+:|\/\/)/i.test(target)) return { target, kind: "url" }
  const hash = target.indexOf("#")
  const anchor = hash < 0 ? {} : { anchor: decode(target.slice(hash + 1)) }
  if (hash === 0) return { target, kind: "anchor", ...anchor }
  const name = decode(hash < 0 ? target : target.slice(0, hash)).trim()
  return { target, kind: "file", path: resolve(dirname(fromFile), wiki && !/\.md$/i.test(name) ? name + ".md" : name), ...anchor }
}

/** `%20` and the like, decoded; a `%` that starts no valid code stays as it is. */
function decode(s: string): string {
  return s.replace(/(?:%[\da-f]{2})+/gi, (m) => { try { return decodeURIComponent(m) } catch { return m } })
}

const unescape = (s: string) => s.replace(/\\([!-/:-@[-`{-~])/g, "$1")

/** Inline markdown as the words a reader sees, on one line. */
function plain(s: string): string {
  return s
    .replace(/\[\[([^\[\]|]+?)(?:\\?\|([^\[\]]*))?\]\]/g, (_, name, alias) => alias || name)
    .replace(/!?\[([^\[\]]*)\]\([^()]*\)/g, "$1")
    .split(/((?<!`)`+[^`]+`+)/)
    .map((part, i) => i % 2 ? part.replace(/^`+ ?| ?`+$/g, "") : unescape(part
      .replace(/(\*\*|__|~~)(?=\S)(.+?)\1/g, "$2")
      .replace(/(?<![\w*\\])\*(?=\S)([^*]+)\*(?![\w*])/g, "$1")
      .replace(/(?<![\w\\])_(?=\S)([^_]+)_(?!\w)/g, "$1")))
    .join("").replace(/\s+/g, " ").trim()
}

/** The file's lines, with `undefined` for each one in the frontmatter or a fenced code block, fences included. */
function prose(source: string): (string | undefined)[] {
  const lines = source.split(/\r?\n/)
  const close = /^---\s*$/.test(lines[0]) ? lines.findIndex((l, i) => i > 0 && /^(?:---|\.\.\.)\s*$/.test(l)) : -1
  let fence = ""
  return lines.map((l, i) => {
    if (i <= close) return undefined
    // A fence may sit in a quote or a list item. It closes at a line of the same marks, at least as many.
    const m = l.match(/^[\s>]*(?:(?:[-*+]|\d+[.)])\s+)*(`{3,}(?=[^`]*$)|~{3,})(.*)$/)
    if (fence) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && !m[2].trim()) fence = ""
      return undefined
    }
    if (m) { fence = m[1]; return undefined }
    return l
  })
}

/** Lines that read as one text, joined, because a link's text can wrap. A blank line, list item, heading, quote or
 *  table row starts a new one, so a stray backtick can't hide the links after it. */
function blocks(lines: (string | undefined)[]): { text: string; line: number }[] {
  const out: { text: string; line: number }[] = []
  let open = false
  lines.forEach((l, line) => {
    if (!l?.trim()) { open = false; return }
    const alone = /^\s*[#>|]/.test(l)
    if (open && !alone && !/^\s*(?:[-*+]|\d+[.)])\s/.test(l)) out[out.length - 1].text += "\n" + l
    else out.push({ text: l, line })
    open = !alone
  })
  return out
}
