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
import { markdownToHtml } from "./md-html.ts"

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
        return send(200, markdownToHtml(source.toString("utf8"), { title: basename(path) }) + reloader(look, nonce), {
          "content-type": "text/html; charset=utf-8",
          "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; img-src *; connect-src 'self'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'`,
        })
      }
      if (HTML.has(ext)) {
        const source = readFileSync(real)
        return send(200, Buffer.concat([source, Buffer.from("\n" + reloader(look))]), { "content-type": isUtf8(source) ? "text/html; charset=utf-8" : "text/html" })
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
