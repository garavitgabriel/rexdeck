// The files view's pages in a browser: a small HTTP server, started when it is first needed and gone with the view.
//
// It is for one reader on this machine. It listens on 127.0.0.1 unless told otherwise, every URL starts with a random
// token, a request under another name than its own is refused (a web page can point a name it owns at this address),
// and it only ever reads: files under the given folders, after symlinks and `..` are resolved.
//
// A URL is /<token>/<the file's whole path>, so relative links between pages work, also from one folder to another.
import { isUtf8 } from "node:buffer"
import { randomBytes } from "node:crypto"
import { createReadStream, readFileSync, realpathSync, statSync } from "node:fs"
import { createServer, type OutgoingHttpHeaders, type ServerResponse } from "node:http"
import { isIPv6, type AddressInfo } from "node:net"
import { basename, extname, resolve } from "node:path"
import { pipeline } from "node:stream"
import { cleanHtml, markdownToHtml } from "./md-html.ts"

export type Preview = {
  port: number
  /** A file's address; undefined when it isn't served: not there, or not under the folders. */
  urlOf(file: string): string | undefined
  /** Resolves when the port is closed. Pages that are still open are cut off. */
  close(): Promise<void>
}
/** `bind` is the address to listen on (default 127.0.0.1), `host` the name in the links (default: the address). */
export type PreviewOptions = { roots: string[]; bind?: string; host?: string; ignore?: string[] }

const MARKDOWN = new Set([".md", ".markdown"]), HTML = new Set([".html", ".htm"])
const MAX = 2 * 1024 * 1024 // a longer markdown file is served as plain text: rendering it would stop the view
const LOOK_EVERY = 300
const CHANGES = "rexdeck-changes"
const TYPES: Record<string, string> = Object.fromEntries(Object.entries({
  "text/css": "css", "text/javascript": "js mjs", "application/json": "json map", "application/wasm": "wasm", "application/pdf": "pdf", "application/xml": "xml",
  "image/png": "png", "image/jpeg": "jpg jpeg", "image/gif": "gif", "image/svg+xml": "svg", "image/webp": "webp", "image/avif": "avif", "image/x-icon": "ico",
  "font/woff": "woff", "font/woff2": "woff2", "font/ttf": "ttf", "font/otf": "otf", "video/mp4": "mp4 m4v", "video/webm": "webm", "video/quicktime": "mov", "audio/mpeg": "mp3", "audio/wav": "wav", "audio/mp4": "m4a",
  "text/plain": "txt log csv tsv ts tsx mts cts jsx cjs jsonc jsonl py sh bash zsh fish lua yml yaml toml ini scss less sql go rs rb java kt swift c h cc cpp hpp cs php pl r ex exs vue svelte graphql proto tf diff patch",
}).flatMap(([type, exts]) => exts.split(" ").map((e) => ["." + e, /^text|json|xml$/.test(type) ? `${type}; charset=utf-8` : type])))

/** The token is in every address, so pages don't pass theirs on, and nothing is kept in a cache. */
const HEADERS = { "cache-control": "no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin" }

/** What a file looks like now, as in the files view; "" when it isn't there. */
const lookOf = (path: string) => { try { const st = statSync(path); return `${st.mtimeMs}:${st.size}:${st.ino}` } catch { return "" } }
/** Percent codes decoded; a `%` that starts no valid one stays as it is. */
const decode = (s: string) => s.replace(/(?:%[\da-f]{2})+/gi, (m) => { try { return decodeURIComponent(m) } catch { return m } })
/** A host name to compare: no brackets, no dot at the end, lower case. */
const bare = (host: string) => host.replace(/^\[(.*)\]$/, "$1").replace(/\.$/, "").toLowerCase()
const LOOPBACK = ["127.0.0.1", "localhost", "::1"]

/** Loads the page again when its file changes, where it was scrolled to. It says which version of the file it is, so a
 *  change that came before it asked counts too. A hidden page asks nothing: a browser allows few open requests per server. */
const reloader = (look: string, nonce = "") => `<script${nonce && ` nonce="${nonce}"`}>(() => {
  const key = "rexdeck-scroll " + location.pathname, url = location.pathname + "?${CHANGES}=${encodeURIComponent(look)}"
  let at, stream
  try { at = JSON.parse(sessionStorage.getItem(key)); sessionStorage.removeItem(key) } catch {}
  if (at) { const back = () => scrollTo({ left: at[0], top: at[1], behavior: "instant" }); back(); addEventListener("load", back, { once: true }) }
  const watch = () => {
    if (document.hidden) { stream?.close(); stream = undefined }
    else if (!stream) {
      stream = new EventSource(url)
      stream.addEventListener("reload", () => { try { sessionStorage.setItem(key, JSON.stringify([scrollX, scrollY])) } catch {} location.reload() })
    }
  }
  document.addEventListener("visibilitychange", watch)
  watch()
})()</script>
`

/** Puts what is copied on the clipboard as cleanHtml() leaves it, and as plain text. A page that has done something with
 *  the copy itself is left alone. Only ASCII in it, as in cleanHtml(). */
const copier = `const clean = ${cleanHtml}
  // A selection inside a list, a table or bold text doesn't have that tag itself: what it needs of the tags around it is put
  // back. A heading or a quote only when all of it is selected, and a code block for more than a line of it.
  const htmlOf = (range) => {
    const box = document.createElement("div"), text = range.toString().trim()
    box.append(range.cloneContents())
    for (const i of box.querySelectorAll("input")) i.toggleAttribute("checked", i.checked)
    for (let up = range.commonAncestorContainer; up && up !== document.body; up = up.parentNode) {
      const tag = up.nodeName, whole = () => up.textContent.trim() === text
      if (!/^(?:A|B|STRONG|I|EM|S|DEL|STRIKE|CODE|KBD|SAMP|TT)$/.test(tag)
        && !/^(?:LI [UO]L|T[DH] TR|TR T(?:ABLE|BODY|HEAD|FOOT)|T(?:BODY|HEAD|FOOT) TABLE)$/.test(box.firstElementChild?.nodeName + " " + tag)
        && !(tag === "PRE" && (text.includes(String.fromCharCode(10)) || whole())) && !(/^(?:H[1-6]|BLOCKQUOTE)$/.test(tag) && whole())) continue
      const around = up.cloneNode(false)
      while (box.firstChild) around.append(box.firstChild)
      box.append(around)
    }
    return box.innerHTML
  }
  /** The selection as text. It has no boxes, so they stand in the page as text while it is read. */
  const textOf = (selection) => {
    const boxes = [...document.querySelectorAll("input[type=checkbox]")].filter((i) => selection.containsNode(i)).map((i) => { const t = document.createTextNode(i.checked ? "\\u2611 " : "\\u2610 "); i.after(t); return t })
    const text = String(selection)
    for (const t of boxes) t.remove()
    return text
  }
  /** Do something while the page's scheme is light. WebKit (Safari, the web pane) doesn't put HTML on the clipboard as it is
   *  written: it reads it in a page of its own and writes that out with the text colour it has there, which is white while
   *  this page is dark. The change counts once a style is read; nothing is drawn before the page is as it was. */
  const inLight = (act) => {
    const root = document.documentElement, was = [root.style.getPropertyValue("color-scheme"), root.style.getPropertyPriority("color-scheme")]
    root.style.setProperty("color-scheme", "light", "important")
    void getComputedStyle(root).colorScheme
    try { act() } finally { root.style.setProperty("color-scheme", ...was); if (!root.getAttribute("style")) root.removeAttribute("style") }
  }
  let only // text to copy in place of the selection
  addEventListener("copy", (e) => {
    const selection = getSelection()
    if (e.defaultPrevented || (only === undefined && (selection.isCollapsed || e.target.closest?.("input, textarea")))) return
    if (only === undefined) {
      let html = ""
      for (let i = 0; i < selection.rangeCount; i++) html += clean(htmlOf(selection.getRangeAt(i)))
      const text = textOf(selection)
      inLight(() => e.clipboardData.setData("text/html", html))
      e.clipboardData.setData("text/plain", text)
    } else e.clipboardData.setData("text/plain", only)
    e.preventDefault()
  })`

/** Whether an HTML file does something of its own with a copy, as far as its source says. */
const COPIES = /\boncopy\s*=|\baddEventListener\(\s*["'`]copy["'`]|\.on\(\s*["'`][^"'`]*\bcopy\b/i

/** For a markdown page, in its head: the scheme that was chosen before, unless the address says one. */
const themer = (nonce: string) => `<script nonce="${nonce}">try { const root = document.documentElement, was = localStorage.getItem("rexdeck-theme"); if (!root.dataset.theme && /^(?:light|dark)$/.test(was)) root.dataset.theme = was } catch {}</script>
`
/** For a markdown page, after its text: the buttons and what they do.
 *  The clipboard API needs https or this machine, and Safari allows a copy only in the click itself. So the buttons copy the
 *  old way, by selecting the page for a moment, and the source is read while the click waits. */
const tools = (nonce: string) => `<style>
.tools { position: fixed; top: .6rem; right: .6rem; display: flex; gap: .35rem; user-select: none; -webkit-user-select: none }
.tools button { font: .75rem/1.4 system-ui, sans-serif; color: var(--sub); background: var(--card); border: 1px solid var(--rule); border-radius: 5px; padding: .25em .6em; cursor: pointer } .tools button:hover { color: var(--text) }
@media (max-width: 68rem) { main { padding-top: 3.25rem } } @media print { .tools { display: none } }
</style>
<div class="tools"><button type="button">Copy page</button><button type="button">Copy as markdown</button><button type="button" title="Light or dark"></button></div>
<script nonce="${nonce}">(() => {
  ${copier}
  const [page, markdown, theme] = document.querySelectorAll(".tools button"), root = document.documentElement
  const copy = (text) => {
    const selection = getSelection(), before = []
    for (let i = 0; i < selection.rangeCount; i++) before.push(selection.getRangeAt(i).cloneRange())
    selection.selectAllChildren(document.querySelector("main"))
    only = text
    try { return document.execCommand("copy") } finally { only = undefined; selection.removeAllRanges(); for (const r of before) selection.addRange(r) }
  }
  const source = () => {
    const ask = new XMLHttpRequest()
    ask.open("GET", location.pathname + "?raw=1", false)
    ask.send()
    if (ask.status !== 200) throw new Error("no source")
    return ask.responseText
  }
  const button = (b, act) => {
    const name = b.textContent
    let timer
    b.addEventListener("click", () => {
      let done = false
      try { done = act() } catch {}
      b.textContent = done ? "Copied" : "Not copied"
      clearTimeout(timer)
      timer = setTimeout(() => { b.textContent = name }, 2000)
    })
  }
  button(page, () => copy())
  button(markdown, () => copy(source()))
  const system = matchMedia("(prefers-color-scheme: dark)"), other = () => ((root.dataset.theme ?? (system.matches ? "dark" : "light")) === "dark" ? "light" : "dark")
  const label = () => { theme.textContent = other() === "dark" ? "Dark" : "Light" }
  theme.addEventListener("click", () => {
    root.dataset.theme = other()
    try { localStorage.setItem("rexdeck-theme", root.dataset.theme) } catch {}
    // The address would win over the choice when the page is loaded again.
    const url = new URL(location.href)
    if (url.searchParams.has("theme")) { url.searchParams.delete("theme"); history.replaceState(history.state, "", url) }
    label()
  })
  system.addEventListener("change", label)
  label()
})()</script>
`

export function startPreview(options: PreviewOptions): Promise<Preview> {
  const bind = bare(options.bind || "127.0.0.1"), host = bare(options.host || bind), token = randomBytes(16).toString("base64url")
  // localhost can only be this machine, and `rex open` on another one comes through a tunnel under that name.
  const names = new Set([bind, host, ...(LOOPBACK.includes(bind) ? LOOPBACK : [])])
  const streams = new Set<{ res: ServerResponse; path: string; look: string }>()

  /** Where a file really is, when that is under one of the folders. */
  const find = (path: string): string | undefined => {
    try {
      const real = realpathSync.native(path)
      // Under a folder, and no part of the path below it is one the tree hides: a dotfile (.env, .git),
      // node_modules or a name in files.ignore. The address of one page must not open those.
      const hidden = new Set(["node_modules", ...(options.ignore ?? [])])
      const inside = options.roots.some((r) => {
        try {
          const base = realpathSync.native(r).replace(/\/?$/, "/")
          return real.startsWith(base) && !real.slice(base.length).split("/").some((part) => part.startsWith(".") || hidden.has(part))
        } catch { return false }
      })
      return inside && statSync(real).isFile() ? real : undefined
    } catch { return undefined }
  }

  const server = createServer((req, res) => {
    const send = (status: number, body: string | Buffer, headers: OutgoingHttpHeaders = {}) => {
      res.writeHead(status, { ...HEADERS, "content-type": "text/plain; charset=utf-8", "content-length": Buffer.byteLength(body), ...headers }).end(body) // no body for HEAD: node leaves it out
    }
    if (!names.has(bare((req.headers.host ?? "").replace(/:\d*$/, "")))) return send(403, "forbidden\n")
    if (req.method !== "GET" && req.method !== "HEAD") return send(405, "method not allowed\n", { allow: "GET, HEAD" })
    const [, address, query] = (req.url ?? "").match(/^([^?]*)\??(.*)$/s)!
    const path = address!.startsWith(`/${token}/`) ? resolve(decode(address!.slice(token.length + 1))) : "", real = path && find(path)
    if (!real) return send(404, "not found\n")
    const ask = new URLSearchParams(query), ext = extname(path).toLowerCase(), look = lookOf(path)
    if (ask.has(CHANGES)) {
      res.writeHead(200, { ...HEADERS, "content-type": "text/event-stream" })
      if (req.method === "HEAD") return void res.end()
      res.write(": watching\n\n")
      const stream = { res, path, look: ask.get(CHANGES) || look }
      streams.add(stream)
      res.on("close", () => streams.delete(stream))
      return
    }
    try {
      if (MARKDOWN.has(ext)) {
        const source = readFileSync(real)
        if (ask.get("raw") === "1" || source.length > MAX) return send(200, source)
        const nonce = randomBytes(12).toString("base64")
        const asked = ask.get("theme"), theme = asked === "light" || asked === "dark" ? asked : undefined
        // What the source says is escaped, so the first of these tags are the page's own.
        const page = markdownToHtml(source.toString("utf8"), { title: basename(path), theme }).replace("</head>", (tag) => themer(nonce) + tag).replace("</body>", (tag) => tools(nonce) + tag)
        return send(200, page + reloader(look, nonce), {
          "content-type": "text/html; charset=utf-8",
          "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; img-src *; connect-src 'self'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'`,
        })
      }
      if (HTML.has(ext)) {
        const source = readFileSync(real), cleans = ask.get("clean") === "1" && !COPIES.test(source.toString("latin1"))
        return send(200, Buffer.concat([source, Buffer.from("\n" + (cleans ? `<script>(() => {\n  ${copier}\n})()</script>\n` : "") + reloader(look))]), { "content-type": isUtf8(source) ? "text/html; charset=utf-8" : "text/html" })
      }
      res.writeHead(200, { ...HEADERS, "content-type": TYPES[ext] ?? "application/octet-stream" })
      if (req.method === "HEAD") return void res.end()
      pipeline(createReadStream(real), res, () => {})
    } catch { send(404, "not found\n") } // gone or not readable since the look above
  })

  return new Promise((done, fail) => {
    server.on("error", fail)
    server.listen(0, bind, () => {
      const timer = setInterval(() => {
        for (const s of streams) {
          const now = lookOf(s.path)
          if (!now || now === s.look) continue // a file being replaced may be gone for a moment
          s.look = now
          s.res.write("event: reload\ndata: changed\n\n")
        }
      }, LOOK_EVERY)
      const { port } = server.address() as AddressInfo
      done({
        port,
        urlOf: (file) => (find(file) ? `http://${isIPv6(host) ? `[${host}]` : host}:${port}/${token}${resolve(file).split("/").map(encodeURIComponent).join("/")}` : undefined),
        close: () => new Promise((closed) => { clearInterval(timer); server.close(() => closed()); server.closeAllConnections() }),
      })
    })
  })
}
