// What an image file is, how large it is drawn, and its pixels. `node test/image.ts --write` makes the fixtures again;
// without it they are compared with what this script would make.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Worker } from "node:worker_threads"
import { crc32, deflateSync } from "node:zlib"
import { budget, decodeBmp, decodePng, fit, gifFrames, imageHead, imageInfo, orientation, partOf, pixelsFor, plays, shrink, upright, type FromWorker, type Pixels, type ToWorker } from "../src/image.ts"

let bad = 0
function ok(name: string, run: () => unknown, want: unknown) {
  let got: unknown
  try { got = run() } catch (e) { got = `threw ${e}` }
  const good = JSON.stringify(got) === JSON.stringify(want)
  if (!good) bad++
  console.log((good ? "ok    " : "FAIL  ") + name + (good ? "" : `\n      want ${JSON.stringify(want)?.slice(0, 400)}\n      got  ${JSON.stringify(got)?.slice(0, 400)}`))
}

// ── writing pictures ─────────────────────────────────────────────────────────────────────
type Rgb = [number, number, number]
const COLORS: Rgb[] = [[20, 24, 32], [124, 196, 255], [177, 140, 255], [255, 207, 112]]
const u16 = (n: number) => [n & 255, n >> 8], be = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b }
const chunk = (type: string, data: Uint8Array) => { const body = Buffer.concat([Buffer.from(type), data]); return Buffer.concat([be(data.length), body, be(crc32(body))]) }
type PngOptions = { depth: number; type: number; laced?: boolean; filter?: number; level?: number; extra?: Buffer[] }
/** A PNG from its samples: `at` gives a pixel's, `depth` bits each. */
function png(width: number, height: number, { depth, type, laced, filter = 0, level = 9, extra = [] }: PngOptions, at: (x: number, y: number) => number[]): Buffer {
  const samples = [1, 0, 3, 1, 2, 0, 4][type]!, step = Math.max(1, (samples * depth) >> 3), out: number[] = []
  for (const [x0, y0, dx, dy] of laced ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] : [[0, 0, 1, 1]]) {
    const w = Math.ceil((width - x0!) / dx!), size = Math.ceil((w * samples * depth) / 8)
    let above = new Uint8Array(size)
    for (let y = y0!; y < height && w > 0; y += dy!) {
      const line = new Uint8Array(size)
      for (let i = 0; i < w; i++) at(x0! + i * dx!, y).forEach((n, s) => {
        const k = i * samples + s
        if (depth === 16) { line[k * 2] = n >> 8; line[k * 2 + 1] = n & 255 } else line[(k * depth) >> 3]! |= n << (8 - depth - ((k * depth) & 7))
      })
      out.push(filter)
      line.forEach((n, i) => {
        const a = i < step ? 0 : line[i - step]!, b = above[i]!, c = i < step ? 0 : above[i - step]!, p = a + b - c
        const near = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c
        out.push((n - [0, a, b, (a + b) >> 1, near][filter]!) & 255)
      })
      above = line
    }
  }
  const head = Buffer.concat([be(width), be(height), Buffer.from([depth, type, 0, 0, laced ? 1 : 0])])
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", head), ...extra, chunk("IDAT", deflateSync(Buffer.from(out), { level })), chunk("IEND", Buffer.alloc(0))])
}

/** LZW as a GIF has it, with codes that grow and a table that fills up. */
function lzw(codes: number[], first: number): number[] {
  const clear = 1 << first, bytes: number[] = [], out = [first]
  let table = new Map<string, number>(), size = first + 1, next = clear + 2, held = 0, bits = 0
  const put = (code: number) => { held |= code << bits; bits += size; while (bits >= 8) { bytes.push(held & 255); held >>>= 8; bits -= 8 } }
  const codeOf = (s: string) => (s.includes(",") ? table.get(s) : Number(s))
  put(clear)
  let run = ""
  for (const c of codes) {
    const longer = run ? `${run},${c}` : String(c)
    if (codeOf(longer) !== undefined) { run = longer; continue }
    put(codeOf(run)!)
    if (next < 4096) { table.set(longer, next); if (next === 1 << size && size < 12) size++; next++ }
    else { put(clear); table = new Map(); size = first + 1; next = clear + 2 }
    run = String(c)
  }
  if (run) put(codeOf(run)!)
  put(clear + 1)
  if (bits) bytes.push(held & 255)
  for (let i = 0; i < bytes.length; i += 255) { const part = bytes.slice(i, i + 255); out.push(part.length, ...part) }
  return [...out, 0]
}
type Frame = { x?: number; y?: number; w: number; h: number; delay?: number; dispose?: number; clear?: number; laced?: boolean; at: (x: number, y: number) => number }
function gif(width: number, height: number, colors: Rgb[], frames: Frame[]): Buffer {
  const bits = Math.ceil(Math.log2(colors.length)), first = Math.max(2, bits), out = [...Buffer.from("GIF89a"), ...u16(width), ...u16(height), 0x80 | (bits - 1), 0, 0, ...colors.flat()]
  if (frames.length > 1) out.push(0x21, 0xff, 11, ...Buffer.from("NETSCAPE2.0"), 3, 1, 0, 0, 0)
  for (const f of frames) {
    const rows = f.laced ? [[0, 8], [4, 8], [2, 4], [1, 2]].flatMap(([from, by]) => Array.from({ length: f.h }, (_, y) => y).filter((y) => y >= from! && (y - from!) % by! === 0)) : Array.from({ length: f.h }, (_, y) => y)
    out.push(0x21, 0xf9, 4, ((f.dispose ?? 0) << 2) | (f.clear === undefined ? 0 : 1), ...u16(f.delay ?? 20), f.clear ?? 0, 0)
    out.push(0x2c, ...u16(f.x ?? 0), ...u16(f.y ?? 0), ...u16(f.w), ...u16(f.h), f.laced ? 0x40 : 0)
    for (const n of lzw(rows.flatMap((y) => Array.from({ length: f.w }, (_, x) => f.at(x, y))), first)) out.push(n)
  }
  return Buffer.from([...out, 0x3b])
}

/** A baseline JPEG in which every block of 8 by 8 pixels has one brightness: no more than its first number is written. */
function jpeg(across: number, down: number, shade: (x: number, y: number) => number, before: number[] = []): Buffer {
  const part = (mark: number, data: number[]) => [0xff, mark, (data.length + 2) >> 8, (data.length + 2) & 255, ...data]
  let text = "", last = 0
  for (let y = 0; y < down; y++) for (let x = 0; x < across; x++) {
    const now = shade(x, y) - 128, d = now - last, n = d ? 32 - Math.clz32(Math.abs(d)) : 0
    // How many bits the step from the last block takes (a code of 4), the step, and "no more" (a code of 1).
    text += n.toString(2).padStart(4, "0") + (n ? (d > 0 ? d : d + (1 << n) - 1).toString(2).padStart(n, "0") : "") + "0"
    last = now
  }
  const data = (text.padEnd(Math.ceil(text.length / 8) * 8, "1").match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)).flatMap((b) => (b === 255 ? [255, 0] : [b]))
  const w = across * 8, h = down * 8
  return Buffer.from([0xff, 0xd8, ...before, ...part(0xe0, [...Buffer.from("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0]), ...part(0xdb, [0, ...Array(64).fill(8)]),
    ...part(0xc0, [8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0]),
    ...part(0xc4, [0x00, 0, 0, 0, 9, ...Array(12).fill(0), 0, 1, 2, 3, 4, 5, 6, 7, 8]), ...part(0xc4, [0x10, 1, ...Array(15).fill(0), 0]),
    ...part(0xda, [1, 1, 0, 0, 63, 0]), ...data, 0xff, 0xd9])
}
const shade = (x: number, y: number) => 40 + x * 40 + y * 10
/** An Exif block that says how the camera was held. */
const exif = (n: number) => { const data = [...Buffer.from("Exif\0\0II*\0"), 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, n, 0, 0, 0, 0, 0, 0, 0]; return [0xff, 0xe1, 0, data.length + 2, ...data] }

/** Bars of a chart, as colour numbers. */
const bars = (x: number, y: number) => (x % 8 < 6 && y >= 16 - ((x >> 3) * 4 + 3) ? 1 + ((x >> 3) % 3) : 0)
const FIXTURES: Record<string, Buffer> = {
  // Without compression, so the bytes don't depend on the version of zlib.
  "chart.png": png(32, 20, { depth: 4, type: 3, level: 0, extra: [chunk("PLTE", Buffer.from(COLORS.flat()))] }, (x, y) => [bars(x, y)]),
  "photo.jpg": jpeg(5, 3, shade),
  "spin.gif": gif(32, 20, COLORS, Array.from({ length: 8 }, (_, i): Frame => ({ w: 32, h: 20, at: (x, y) => (x >> 2 === i ? 1 : y > 16 ? 2 : 0) }))),
  "logo.svg": Buffer.from(`<?xml version="1.0"?>\n<!-- a badge -->\n<svg xmlns="http://www.w3.org/2000/svg" width="48" height="32" viewBox="0 0 24 16">\n  <rect width="24" height="16" rx="3" fill="#14171c"/>\n  <circle cx="12" cy="8" r="5" fill="#7cc4ff"/>\n</svg>\n`),
}
const file = (name: string) => new URL(`fixtures/images/${name}`, import.meta.url)
if (process.argv.includes("--write")) for (const [name, bytes] of Object.entries(FIXTURES)) writeFileSync(file(name), bytes)

// ── what a file is ───────────────────────────────────────────────────────────────────────
const read = (name: string) => (existsSync(file(name)) ? readFileSync(file(name)) : Buffer.alloc(0))
const still = (kind: string, width: number, height: number) => ({ kind, width, height, frames: 1, loop: 0 })
for (const name of Object.keys(FIXTURES)) ok(`${name} is what this script makes, under 700 bytes`, () => [read(name).equals(FIXTURES[name]!), read(name).length < 700], [true, true])
ok("chart.png: png, 32×20", () => imageInfo(read("chart.png")), still("png", 32, 20))
ok("photo.jpg: jpeg, 40×24", () => imageInfo(read("photo.jpg")), still("jpeg", 40, 24))
ok("logo.svg: svg, 48×32", () => imageInfo(read("logo.svg")), still("svg", 48, 32))
ok("spin.gif: gif, 32×20, 8 frames, a round of 1.6 s", () => imageInfo(read("spin.gif")), { kind: "gif", width: 32, height: 20, frames: 8, loop: 1600 })
for (const name of Object.keys(FIXTURES)) {
  ok(`${name} cut after 16 bytes: unknown, no throw`, () => imageInfo(read(name).subarray(0, 16)), { kind: "unknown", width: 0, height: 0, frames: 0, loop: 0 })
  ok(`${name} cut anywhere: no throw`, () => { for (let n = 0; n < read(name).length; n++) imageInfo(read(name).subarray(0, n)); return true }, true)
}
ok("no bytes, text and a zip: unknown", () => ["", "hello <svg>", "PK\x03\x04"].map((t) => imageInfo(Buffer.from(t)).kind), ["unknown", "unknown", "unknown"])
const riff = (...chunks: [string, number[]][]) => { const body = Buffer.concat(chunks.map(([t, d]) => { const n = Buffer.alloc(4); n.writeUInt32LE(d.length); return Buffer.concat([Buffer.from(t), n, Buffer.from(d), Buffer.alloc(d.length & 1)]) })); return Buffer.concat([Buffer.from("RIFF\0\0\0\0WEBP"), body]) }
ok("webp, lossy", () => imageInfo(riff(["VP8 ", [0, 0, 0, 0x9d, 1, 0x2a, ...u16(300), ...u16(200)]])), still("webp", 300, 200))
ok("webp, lossless", () => imageInfo(riff(["VP8L", [0x2f, 0x2b, 0xc1, 0x31, 0]])), still("webp", 300, 200))
const anmf: [string, number[]] = ["ANMF", [...Array(12).fill(0), 40, 0, 0, 0]]
ok("webp, animated: its frames and a round", () => imageInfo(riff(["VP8X", [2, 0, 0, 0, 43, 1, 0, 199, 0, 0]], ["ANIM", [0, 0, 0, 0, 0, 0]], anmf, anmf, anmf)), { kind: "webp", width: 300, height: 200, frames: 3, loop: 120 })
const fc = chunk("fcTL", Buffer.concat([Buffer.alloc(20), Buffer.from([0, 1, 0, 10, 0, 0])]))
ok("png, animated: its frames and a round", () => imageInfo(png(4, 4, { depth: 8, type: 0, extra: [chunk("acTL", Buffer.concat([be(2), be(0)])), fc, fc] }, () => [9])), { kind: "png", width: 4, height: 4, frames: 2, loop: 200 })
ok("svg: a size from its view box, one side of it, and other units", () => ['viewBox="0 0 30 10"', 'width="60" viewBox="0 0 30 10"', 'width="1in" height="72pt"', 'width="100%" height="100%" viewBox="0,0,8,9"'].map((a) => { const i = imageInfo(Buffer.from(`<svg ${a}>`)); return [i.width, i.height] }), [[30, 10], [60, 20], [96, 96], [8, 9]])
ok("jpeg held sideways: its size as it is seen", () => { const b = jpeg(5, 3, shade, exif(6)); return [orientation(b.subarray(6)), imageInfo(b)] }, [6, still("jpeg", 24, 40)])

// ── how large it is drawn ────────────────────────────────────────────────────────────────
const cell = { width: 8, height: 16 }, half = { width: 1, height: 2 }
const box = (...a: Parameters<typeof fit>) => { const f = fit(...a); return [f.columns, f.rows, +f.scale.toFixed(3)] }
ok("fit: a wide picture takes all columns", () => box(1600, 400, 100, 40, cell), [100, 13, 0.5])
ok("fit: a tall picture takes all rows", () => box(400, 2560, 100, 40, cell), [13, 40, 0.25])
ok("fit: one smaller than the pane keeps its own pixels", () => box(80, 32, 100, 40, cell), [10, 2, 1])
ok("fit: larger when asked, up to the pane's edge", () => [box(80, 32, 100, 40, cell, 2), box(80, 32, 100, 40, cell, 50)], [[20, 4, 2], [100, 40, 50]])
ok("fit: half blocks are two pixels a cell", () => box(32, 20, 100, 40, half), [32, 10, 1])
ok("fit: never less than a cell", () => box(5000, 1, 10, 10, cell), [10, 1, 0.016])
ok("the part of it that shows: all of it when it fits", () => partOf(1600, 400, fit(1600, 400, 100, 40, cell), cell), { x: 0, y: 0, width: 1600, height: 400 })
ok("the part of it that shows: its middle at real size, and its corner", () => [partOf(1600, 1000, fit(1600, 1000, 100, 40, cell, 1), cell), partOf(1600, 1000, fit(1600, 1000, 100, 40, cell, 1), cell, 0, 1)], [{ x: 400, y: 180, width: 800, height: 640 }, { x: 0, y: 360, width: 800, height: 640 }])
ok("fit: a box is never smaller than the picture in it", () => box(32, 20, 100, 40, cell), [4, 2, 1])
ok("the pixels to send: its own, or fewer in the same shape", () => [[32, 20], [1600, 400], [3000, 2000]].map(([w, h]) => { const b = fit(w!, h!, 100, 40, cell), p = pixelsFor({ x: 0, y: 0, width: w!, height: h! }, b, cell); return [p.width, p.height] }), [[32, 20], [800, 200], [800, 533]])
ok("a few frames are sent as they are, many smaller, very many with some left out", () => [budget({ width: 400, height: 300 }, 10), budget({ width: 800, height: 600 }, 100), budget({ width: 800, height: 600 }, 1000).every], [{ width: 400, height: 300, every: 1 }, { width: 473, height: 355, every: 1 }, 4])

// ── pixels ───────────────────────────────────────────────────────────────────────────────
const pixel = (p: Pixels, x: number, y: number) => [...p.data.subarray((y * p.width + x) * 4, (y * p.width + x) * 4 + 4)]
const all = (p: Pixels, want: (x: number, y: number) => number[]) => { for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) if (String(pixel(p, x, y)) !== String(want(x, y))) return `${x},${y}: ${pixel(p, x, y)} not ${want(x, y)}`; return "same" }
const paint = (c: number) => [...COLORS[c]!, 255]
ok("chart.png's pixels", () => all(decodePng(read("chart.png")), (x, y) => paint(bars(x, y))), "same")
const wave = (x: number, y: number) => [(x * 7 + y * 3) & 255, (x * y) & 255, (255 - x * 5) & 255, (x * 20 + 9) & 255]
for (const filter of [0, 1, 2, 3, 4]) ok(`png: line filter ${filter}, with alpha`, () => all(decodePng(png(13, 9, { depth: 8, type: 6, filter }, wave)), wave), "same")
ok("png: interlaced", () => all(decodePng(png(13, 9, { depth: 8, type: 2, laced: true, filter: 4 }, (x, y) => wave(x, y).slice(0, 3))), (x, y) => [...wave(x, y).slice(0, 3), 255]), "same")
ok("png: interlaced, one pixel", () => all(decodePng(png(1, 1, { depth: 8, type: 0, laced: true }, () => [77])), () => [77, 77, 77, 255]), "same")
ok("png: one bit of grey", () => all(decodePng(png(11, 3, { depth: 1, type: 0 }, (x) => [x & 1])), (x) => [...Array(3).fill((x & 1) * 255), 255]), "same")
ok("png: 16 bits, grey with alpha", () => all(decodePng(png(5, 2, { depth: 16, type: 4 }, (x) => [x * 256 + 5, 0x80ff])), (x) => [x, x, x, 128]), "same")
ok("png: a colour that stands for nothing", () => pixel(decodePng(png(2, 1, { depth: 8, type: 2, extra: [chunk("tRNS", Buffer.from([0, 1, 0, 2, 0, 3]))] }, (x) => (x ? [1, 2, 3] : [1, 2, 4]))), 1, 0)[3], 0)
ok("png: cut short shows its first lines", () => { const b = png(40, 40, { depth: 8, type: 2, level: 0 }, () => [1, 2, 3]), p = decodePng(b.subarray(0, 3000)); return [pixel(p, 0, 0), pixel(p, 0, 39)] }, [[1, 2, 3, 255], [0, 0, 0, 0]])
const frames = (b: Buffer) => { const out = []; for (const f of gifFrames(b)) out.push({ ...f, pixels: { ...f.pixels, data: f.pixels.data.slice() } }); return out }
ok("spin.gif's 8 frames", () => frames(read("spin.gif")).map((f, i) => [f.index, f.delay, all(f.pixels, (x, y) => paint(x >> 2 === i ? 1 : y > 16 ? 2 : 0))]), Array.from({ length: 8 }, (_, i) => [i, 200, "same"]))
const noise = (x: number, y: number) => ((x * 7919 + y * 104729 + ((x * y) % 251) * 31) >>> 3) & 255, greys = Array.from({ length: 256 }, (_, i): Rgb => [i, i, i])
ok("gif: a table that fills up", () => all(frames(gif(160, 120, greys, [{ w: 160, h: 120, at: noise }]))[0]!.pixels, (x, y) => [...Array(3).fill(noise(x, y)), 255]), "same")
ok("gif: long runs of one colour, interlaced", () => all(frames(gif(90, 21, COLORS, [{ w: 90, h: 21, laced: true, at: (_, y) => y & 3 }]))[0]!.pixels, (_, y) => paint(y & 3)), "same")
ok("gif: a frame over a part, what it lets through, and what goes after it", () => {
  const f = frames(gif(4, 1, COLORS, [{ w: 4, h: 1, at: () => 1 }, { x: 1, w: 2, h: 1, clear: 0, dispose: 2, at: (x) => (x ? 2 : 0) }, { x: 3, w: 1, h: 1, dispose: 3, at: () => 3 }, { x: 0, w: 1, h: 1, delay: 0, at: () => 2 }]))
  const one = (p: Pixels) => [0, 1, 2, 3].map((x) => { const v = pixel(p, x, 0); return v[3] ? COLORS.findIndex((c) => c[0] === v[0]) : "-" }).join("")
  return [f.map((x) => one(x.pixels)), f[3]!.delay]
}, [["1111", "1121", "1--3", "2--1"], 100])
ok("gif: cut short keeps the frames it has", () => frames(read("spin.gif").subarray(0, 200)).length >= 2, true)
ok("gif: which ones play", () => [plays(imageInfo(read("spin.gif"))), plays({ kind: "gif", width: 4000, height: 3000, frames: 90, loop: 9 }), plays(still("gif", 9, 9) as never)], [true, false, false])
const bmp = (bits: number, height: number, rest: number[]) => { const h = Buffer.alloc(54); h.write("BM"); h.writeUInt32LE(54 + (bits <= 8 ? 8 : 0), 10); h.writeUInt32LE(40, 14); h.writeInt32LE(2, 18); h.writeInt32LE(height, 22); h.writeUInt16LE(1, 26); h.writeUInt16LE(bits, 28); return Buffer.concat([h, Buffer.from(rest)]) }
ok("bmp: 24 bits, from the bottom up", () => { const b = bmp(24, 2, [1, 2, 3, 4, 5, 6, 0, 0, 7, 8, 9, 10, 11, 12, 0, 0]), p = decodeBmp(b); return [imageInfo(b), pixel(p, 0, 0), pixel(p, 1, 1)] }, [still("bmp", 2, 2), [9, 8, 7, 255], [6, 5, 4, 255]])
ok("bmp: one bit, from the top down", () => { const b = bmp(1, -1, [1, 2, 3, 0, 4, 5, 6, 0, 0x40, 0, 0, 0]); const p = decodeBmp(b); return [imageInfo(b).height, pixel(p, 0, 0), pixel(p, 1, 0)] }, [1, [3, 2, 1, 255], [6, 5, 4, 255]])
ok("smaller: the average, in which see-through pixels have no colour", () => pixel(shrink({ width: 2, height: 1, data: Uint8Array.from([200, 100, 50, 255, 9, 9, 9, 0]) }, { x: 0, y: 0, width: 2, height: 1 }, 1, 1), 0, 0), [200, 100, 50, 128])
ok("smaller: a part of it, never larger than it is", () => { const p = shrink(decodePng(read("chart.png")), { x: 8, y: 9, width: 6, height: 4 }, 100, 100); return [p.width, p.height, pixel(p, 0, 0)] }, [6, 4, paint(2)])

ok("upright: the eight ways a camera is held", () => {
  const p: Pixels = { width: 3, height: 2, data: Uint8Array.from([1, 2, 3, 4, 5, 6].flatMap((n) => [n, n, n, 255])) }
  return [1, 2, 3, 4, 5, 6, 7, 8].map((held) => { const u = upright(p, held); return Array.from({ length: u.height }, (_, y) => Array.from({ length: u.width }, (_, x) => pixel(u, x, y)[0]).join("")).join("/") })
}, ["123/456", "321/654", "654/321", "456/123", "14/25/36", "41/52/63", "63/52/41", "36/25/14"])

// ── the worker ───────────────────────────────────────────────────────────────────────────
const dir = join(tmpdir(), `rexdeck-image-test-${process.pid}`), has = (name: string) => (process.env.PATH ?? "").split(":").some((d) => existsSync(join(d, name)))
async function work(path: string, out = { width: 1000, height: 1000 }) {
  const w = new Worker(new URL("../src/image.ts", import.meta.url), { workerData: "rexdeck image" }), got: FromWorker[] = [], send = (m: ToWorker) => w.postMessage(m)
  await new Promise<void>((done, fail) => {
    w.on("error", fail)
    w.on("message", (m: FromWorker) => {
      got.push(m)
      if ("ready" in m) { if (m.why) done(); else send({ draw: "k", part: { x: 0, y: 0, width: m.ready.width, height: m.ready.height }, out }) }
      if ("key" in m && m.last) done()
    })
    send({ open: path, dir })
  }).finally(() => w.terminate())
  return { frames: got.flatMap((m) => ("key" in m ? [m] : [])), ready: got.flatMap((m) => ("ready" in m ? [m] : []))[0] }
}
const spin = await work(file("spin.gif").pathname, { width: 16, height: 10 })
ok("worker: a GIF's frames in order, scaled", () => spin.frames.map((f) => [f.index, f.delay, f.pixels.width, f.pixels.height, f.last]), Array.from({ length: 8 }, (_, i) => [i, 200, 16, 10, i === 7]))
const first = await new Promise<FromWorker[]>((done) => { // as a page has it drawn
  const w = new Worker(new URL("../src/image.ts", import.meta.url), { workerData: "rexdeck image" }), got: FromWorker[] = [], send = (m: ToWorker) => w.postMessage(m)
  w.on("message", (m: FromWorker) => {
    if ("ready" in m) { for (const draw of ["a", "b"]) send({ draw, part: { x: 0, y: 0, width: 32, height: 20 }, out: { width: 16, height: 10 }, still: true }) }
    if ("key" in m && got.push(m) === 2) void w.terminate().then(() => done(got))
  })
  send({ open: file("spin.gif").pathname, dir })
})
ok("worker: only a GIF's first frame when that is asked", () => first.map((m) => ("key" in m ? [m.key, m.index, m.pixels.width, m.last] : [])), [["a", 0, 16, true], ["b", 0, 16, true]])
const none = await work(file("nothing.png").pathname)
ok("worker: a file that isn't there", () => [none.frames.length, none.ready!.why.includes("ENOENT")], [0, true])
const PATH = process.env.PATH
process.env.PATH = "/nowhere"
const alone = await work(file("photo.jpg").pathname)
ok("worker: a JPEG without a converter", () => [alone.ready!.ready.width, alone.ready!.why], [40, "showing it here takes sips, magick or ffmpeg"])
process.env.PATH = PATH
if (["sips", "magick", "ffmpeg"].some(has)) {
  const photo = await work(file("photo.jpg").pathname), near = (p: Pixels, at: (x: number, y: number) => number) => [[4, 4], [36, 4], [4, 20], [36, 20]].every(([x, y]) => Math.abs(pixel(p, x!, y!)[0]! - at(x!, y!)) < 12)
  ok("worker: a JPEG through a converter", () => [photo.frames.length, photo.frames[0]!.pixels.width, photo.frames[0]!.pixels.height, near(photo.frames[0]!.pixels, (x, y) => shade(x >> 3, y >> 3))], [1, 40, 24, true])
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "side.jpg"), jpeg(5, 3, shade, exif(6)))
  const side = (await work(join(dir, "side.jpg"))).frames[0]!.pixels
  ok("worker: a photo held sideways comes out upright", () => [side.width, side.height, [[4, 4], [20, 4], [4, 36]].map(([x, y]) => Math.round(pixel(side, x!, y!)[0]! / 10))], [24, 40, [6, 4, 22]])
} else console.log("skip  worker: a JPEG through a converter (none here)")
mkdirSync(dir, { recursive: true })
writeFileSync(join(dir, "long.png"), Buffer.concat([read("chart.png"), Buffer.alloc(1 << 20)]))
ok("a file's first bytes say its size", () => ["chart.png", "spin.gif", "photo.jpg", "logo.svg"].map((n) => { const i = imageHead(file(n).pathname); return `${i.kind} ${i.width}x${i.height}` }), ["png 32x20", "gif 32x20", "jpeg 40x24", "svg 48x32"])
ok("also of a long one; one that isn't there is unknown", () => [imageHead(join(dir, "long.png")).width, imageHead(join(dir, "no.png")).kind], [32, "unknown"])
rmSync(dir, { recursive: true, force: true })
process.exit(bad ? 1 : 0)
