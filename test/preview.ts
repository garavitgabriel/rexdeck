// The preview server on a folder made for it: what it serves, what it refuses, reloading, and closing.
// node:http and not fetch: fetch resolves `..` before it asks, and won't set a Host header.
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { request, type IncomingHttpHeaders } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { startPreview } from "../src/preview.ts"

setTimeout(() => { console.log("FAIL  still running after 30 seconds"); process.exit(1) }, 30_000).unref()
let bad = 0
const ok = (name: string, pass: boolean, got: unknown = "") => {
  if (!pass) bad++
  console.log(pass ? `ok    ${name}` : `FAIL  ${name}\n      got ${JSON.stringify(got)}`)
}

const top = mkdtempSync(join(tmpdir(), "rexdeck-preview-")), root = join(top, "root"), second = join(top, "second")
mkdirSync(join(root, "my notes"), { recursive: true }); mkdirSync(second)
const files: Record<string, string> = {
  "root/plan.md": "# Plan\n\n[next](my%20notes/n%231.md) [other](../second/o.md)\n", "root/my notes/n#1.md": "# Next\n", "second/o.md": "# Other\n", "secret.md": "# Secret\n", "root-not/x.md": "# Beside\n",
  "root/page.html": '<!doctype html><link rel="stylesheet" href="s.css"><img src="p.png"><p>é</p></html>', "root/s.css": "p { color: red }", "root/a.ts": "export {}\n", "root/p.png": "\x89PNG", "root/Makefile": "all:\n",
}
mkdirSync(join(top, "root-not"))
for (const [name, text] of Object.entries(files)) writeFileSync(join(top, name), text)
writeFileSync(join(root, "latin1.html"), Buffer.from("<meta charset=latin1><p>\xe9</p>", "latin1"))
symlinkSync(join(top, "secret.md"), join(root, "out.md")); symlinkSync(top, join(root, "up")); symlinkSync(join(root, "plan.md"), join(root, "in.md"))

mkdirSync(join(root, ".git")); mkdirSync(join(root, "drafts"))
writeFileSync(join(root, ".env"), "Secret key\n"); writeFileSync(join(root, ".git", "config.md"), "# Secret\n"); writeFileSync(join(root, "drafts", "d.md"), "# Secret\n")
const preview = await startPreview({ roots: [root, second], ignore: ["drafts"] })
type Answer = { status: number; type: string; text: string; headers: IncomingHttpHeaders }
/** Ask for a path exactly as it is written. */
const ask = (path: string, { port = preview.port, method = "GET", host = "" } = {}) => new Promise<Answer>((done, fail) => {
  request({ host: "127.0.0.1", port, path, method, agent: false, ...(host ? { headers: { host } } : {}) }, (res) => {
    let text = ""
    res.setEncoding("utf8").on("data", (d) => { text += d }).on("end", () => done({ status: res.statusCode!, type: res.headers["content-type"] ?? "", text, headers: res.headers }))
  }).on("error", fail).end()
})
const status = async (name: string, want: number, path: string, more?: Parameters<typeof ask>[1]) => { const a = await ask(path, more); ok(`${name}: ${want}`, a.status === want && (want === 200 || !/Secret|Beside|Plan/.test(a.text)), [a.status, a.text.slice(0, 80)]) }

const url = preview.urlOf(join(root, "plan.md"))!, plan = new URL(url).pathname, token = plan.split("/")[1]!, dir = plan.slice(0, -"/plan.md".length)
ok("an address: 127.0.0.1, the port, a token of 22 characters, the path", url.startsWith(`http://127.0.0.1:${preview.port}/${token}/`) && /^[\w-]{22}$/.test(token) && url.endsWith("/root/plan.md"), url)

// ── what it serves ──
const page = await ask(plan)
ok("a .md file: 200 and HTML", page.status === 200 && page.type === "text/html; charset=utf-8" && page.text.includes('<h1 id="plan">Plan</h1>') && page.text.includes("<title>plan.md</title>"), page)
const raw = await ask(plan + "?raw=1")
ok("?raw=1: its source as plain text", raw.status === 200 && raw.type === "text/plain; charset=utf-8" && raw.text === files["root/plan.md"], raw)
for (const [name, want] of [["next", "Next"], ["other", "Other"]] as const) {
  const to = await ask(new URL(page.text.match(new RegExp(`<a href="([^"]*)">${name}</a>`))![1]!, url).pathname)
  ok(`a relative link from it to another page (${name})`, to.status === 200 && to.text.includes(`<h1 id="${want.toLowerCase()}">${want}</h1>`), to)
}
const html = await ask(`${dir}/page.html`)
ok("an HTML page: as it is, and one script after it", html.status === 200 && html.type === "text/html; charset=utf-8" && html.text.startsWith(files["root/page.html"]!) && html.text.split("<script").length === 2)
ok("an HTML page that isn't UTF-8 keeps saying so itself", (await ask(`${dir}/latin1.html`)).type === "text/html")
for (const [name, type] of [["s.css", "text/css; charset=utf-8"], ["p.png", "image/png"], ["a.ts", "text/plain; charset=utf-8"], ["Makefile", "application/octet-stream"]]) {
  const a = await ask(`${dir}/${name}`)
  ok(`${name} is ${type}`, a.status === 200 && a.type === type && a.text.length > 3, a)
}
const head = await ask(plan, { method: "HEAD" })
ok("HEAD: the same without the page", head.status === 200 && head.text === "" && Number(head.headers["content-length"]) > 1000, head)
for (const [name, path] of [["a dotfile", `${dir}/.env`], ["a file in a dot folder", `${dir}/.git/config.md`], ["a file in an ignored folder", `${dir}/drafts/d.md`]] as const) {
  const a = await ask(path); ok(`${name}: 404`, a.status === 404 && !/Secret/.test(a.text), [a.status, a.text.slice(0, 80)])
}
ok("no page passes its address on or is kept", [page, raw, html].every((a) => a.headers["referrer-policy"] === "no-referrer" && a.headers["cache-control"] === "no-store"))
await status("a symlink to a file under the folder", 200, `${dir}/in.md`)
await status("the server's own name, without a port", 200, plan, { host: "127.0.0.1" })
await status("localhost, which a tunnel from another machine uses", 200, plan, { host: "localhost:1234" })

// ── what it refuses ──
await status("no token", 404, plan.slice(token.length + 1))
await status("no token, only /", 404, "/")
await status("a wrong token", 404, plan.replace(token, "x".repeat(22)))
await status("the token without its last character", 404, plan.replace(token, token.slice(0, -1)))
await status("outside the folder through ..", 404, `${dir}/../secret.md`)
await status("outside the folder through ..%2f", 404, `${dir}/..%2fsecret.md`)
await status("outside the folder through %2e%2e", 404, `${dir}/my%20notes/%2e%2e/%2e%2e/secret.md`)
await status("a folder whose name starts like the root's", 404, `${dir}-not/x.md`)
await status("a whole path elsewhere", 404, `/${token}/etc/hosts`)
await status("a symlink pointing outside", 404, `${dir}/out.md`)
await status("a symlink pointing outside, as raw text", 404, `${dir}/out.md?raw=1`)
await status("a file through a symlinked folder", 404, `${dir}/up/secret.md`)
await status("a folder", 404, `${dir}/`)
await status("a file that isn't there", 404, `${dir}/no.md`)
await status("a NUL in the path", 404, `${dir}/plan.md%00`)
await status("Host: evil.example", 403, plan, { host: "evil.example" })
await status("Host: evil.example with the right port", 403, plan, { host: `evil.example:${preview.port}` })
await status("Host: 127.0.0.1.evil.example", 403, plan, { host: "127.0.0.1.evil.example" })
await status("POST", 405, plan, { method: "POST" })
await status("DELETE", 405, plan, { method: "DELETE" })
ok("no address for a file outside, through a symlink, or not there", [join(top, "secret.md"), join(root, "out.md"), join(root, "no.md"), root].every((f) => preview.urlOf(f) === undefined))

// ── reloading ──
/** Follow a page's own event stream: `next` resolves with the milliseconds until a reload event, or -1 after two seconds. */
const follow = (path: string) => {
  let heard = () => {}, ended = () => {}
  const over = new Promise<void>((r) => { ended = r })
  const req = request({ host: "127.0.0.1", port: preview.port, path, agent: false }, (res) => { res.setEncoding("utf8").on("data", (d: string) => { if (/^event: reload$/m.test(d)) heard() }).on("error", () => {}).on("close", ended) })
  req.on("error", () => ended()).end()
  return { over, next: () => new Promise<number>((done) => { const from = Date.now(), t = setTimeout(() => done(-1), 2000); heard = () => { clearTimeout(t); done(Date.now() - from) } }) }
}
const eventsOf = async (path: string) => path + (await ask(path)).text.match(/"(\?rexdeck-changes=[^"]*)"/)![1]!
const stream = follow(await eventsOf(plan))
ok("a page that doesn't change isn't loaded again", (await stream.next()) === -1)
let wait = stream.next()
writeFileSync(join(root, "plan.md"), "# Plan, again\n")
ok("a file that is rewritten: a reload event within 2 seconds", (await wait) >= 0)
wait = stream.next()
writeFileSync(join(root, "plan.tmp"), "# Plan, a third time\n"); renameSync(join(root, "plan.tmp"), join(root, "plan.md"))
ok("a file that is replaced: another one", (await wait) >= 0)
ok("the page then has the new text", (await ask(plan)).text.includes("Plan, a third time"))
const late = await eventsOf(`${dir}/page.html`)
writeFileSync(join(root, "page.html"), "<p>new")
ok("an HTML page that changed before it asked is told at once", (await follow(late).next()) >= 0)
await status("the event stream of a file outside", 404, `${dir}/out.md?rexdeck-changes=`)

// ── another name, and closing ──
const named = await startPreview({ roots: [root], bind: "127.0.0.1", host: "Desk.example" }), there = named.urlOf(join(root, "plan.md"))!
ok("with a host set, links use it", there.startsWith(`http://desk.example:${named.port}/`), there)
await status("Host: that name", 200, new URL(there).pathname, { port: named.port, host: `desk.example:${named.port}` })
await status("another server's token", 404, plan, { port: named.port })
await named.close()
const refused = await startPreview({ roots: [root], bind: "192.0.2.1" }).then(() => "started", (e) => e.code)
ok("an address this machine doesn't have is an error, not a crash", refused === "EADDRNOTAVAIL", refused)

await preview.close()
const gone = await ask(plan).then((a) => a.status, (e) => e.code)
ok("after close() a connection is refused", gone === "ECONNREFUSED", gone)
ok("and open pages are cut off", await Promise.race([stream.over.then(() => true), new Promise<boolean>((r) => setTimeout(r, 1000, false))]))

rmSync(top, { recursive: true })
console.log(bad ? `${bad} failed` : "all ok"); process.exit(bad ? 1 : 0)
