// Pictures for the files view: what an image file holds, how large it is drawn, and its pixels.
//
// PNG, GIF and BMP are decoded here, with nothing but Node's zlib. JPEG, WebP and the rest go through a converter found on
// the PATH (sips, magick or ffmpeg) into a PNG. Everything but the last part of this file is a function of its input. The
// last part runs when this file is started as a worker thread: reading, decoding and scaling a picture takes long enough
// that the view would stop answering keys.
import { spawnSync } from "node:child_process"
import { closeSync, mkdirSync, openSync, readFileSync, readSync, rmSync } from "node:fs"
import { join } from "node:path"
import { isMainThread, parentPort, threadId, workerData } from "node:worker_threads"
import { constants, inflateSync } from "node:zlib"

export type ImageKind = "png" | "jpeg" | "gif" | "webp" | "svg" | "bmp" | "unknown"
/** `frames` is 1 for a still picture; `loop` is how long one round of an animation takes, in ms, 0 for a still one. */
export type ImageInfo = { kind: ImageKind; width: number; height: number; frames: number; loop: number }
/** 4 bytes a pixel, red, green, blue and alpha, row by row from the top left. */
export type Pixels = { width: number; height: number; data: Uint8Array }
export type Size = { width: number; height: number }
export type Part = { x: number; y: number; width: number; height: number }

const UNKNOWN: ImageInfo = { kind: "unknown", width: 0, height: 0, frames: 0, loop: 0 }
const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to))
const viewOf = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength)
/** How long a GIF frame shows: browsers take 0 and 1 hundredths for "not said" and use 100 ms. */
const delayOf = (hundredths: number) => (hundredths < 2 ? 100 : hundredths * 10)

// ── what a file is ───────────────────────────────────────────────────────────────────────
/** What an image file holds, from its bytes. Never throws: a file that ends before its size is said is "unknown". */
export function imageInfo(bytes: Uint8Array): ImageInfo {
  try {
    const info = pngInfo(bytes) ?? gifInfo(bytes) ?? jpegInfo(bytes) ?? webpInfo(bytes) ?? bmpInfo(bytes)
    if (info) return info.width > 0 && info.height > 0 ? { kind: info.kind, width: info.width, height: info.height, frames: info.frames, loop: info.loop } : UNKNOWN
    return svgInfo(bytes) ?? UNKNOWN
  } catch { return UNKNOWN } // a read past the end
}

/** The same from a file's first bytes, for its size: quick, also for a large file. The frames of a GIF aren't all counted. */
export function imageHead(path: string): ImageInfo {
  try {
    const fd = openSync(path, "r"), head = Buffer.alloc(256 << 10)
    try { return imageInfo(head.subarray(0, readSync(fd, head))) } finally { closeSync(fd) }
  } catch { return UNKNOWN }
}

function* pngChunks(b: Uint8Array): Generator<{ type: string; data: Uint8Array }> {
  const v = viewOf(b)
  for (let at = 8; at + 8 <= b.length;) {
    const size = v.getUint32(at), type = ascii(b, at + 4, at + 8)
    yield { type, data: b.subarray(at + 8, at + 8 + size) }
    if (type === "IEND") return
    at += size + 12
  }
}
const isPng = (b: Uint8Array) => b[0] === 0x89 && ascii(b, 1, 8) === "PNG\r\n\x1a\n"

function pngInfo(b: Uint8Array): ImageInfo | undefined {
  if (!isPng(b)) return undefined
  const v = viewOf(b)
  if (ascii(b, 12, 16) !== "IHDR") return UNKNOWN
  const info: ImageInfo = { kind: "png", width: v.getUint32(16), height: v.getUint32(20), frames: 1, loop: 0 }
  for (const { type, data } of pngChunks(b)) {
    if (type === "acTL" && data.length >= 8) info.frames = Math.max(1, viewOf(data).getUint32(0))
    if (type === "fcTL" && data.length >= 24) info.loop += Math.round((viewOf(data).getUint16(20) * 1000) / (viewOf(data).getUint16(22) || 100))
  }
  if (info.frames === 1) info.loop = 0
  return info
}

type GifFrame = { x: number; y: number; width: number; height: number; interlaced: boolean; colors: Uint8Array; clear: number; dispose: number; delay: number; /** where its data starts */ data: number }
const isGif = (b: Uint8Array) => /^GIF8[79]a$/.test(ascii(b, 0, 6))

/** The frames of a GIF, not decoded yet. One that a cut file ends in the middle of still counts. */
function* gifParts(b: Uint8Array): Generator<GifFrame> {
  const v = viewOf(b), table = (flags: number) => (flags & 0x80 ? 3 << ((flags & 7) + 1) : 0)
  let at = 13 + table(b[10]!), clear = -1, dispose = 0, delay = 100
  const shared = b.subarray(13, at)
  const skip = () => { while (at < b.length && b[at]) at += b[at]! + 1; at++ }
  while (at < b.length) {
    const mark = b[at++]
    if (mark === 0x21) {
      if (b[at] === 0xf9 && at + 5 < b.length) {
        const flags = b[at + 2]!
        dispose = (flags >> 2) & 7
        delay = delayOf(v.getUint16(at + 3, true))
        clear = flags & 1 ? b[at + 5]! : -1
      }
      at++
      skip()
    } else if (mark === 0x2c) {
      if (at + 9 > b.length) return
      const flags = b[at + 8]!, own = table(flags), data = at + 9 + own
      yield { x: v.getUint16(at, true), y: v.getUint16(at + 2, true), width: v.getUint16(at + 4, true), height: v.getUint16(at + 6, true), interlaced: !!(flags & 0x40), colors: own ? b.subarray(at + 9, data) : shared, clear, dispose, delay, data }
      at = data + 1
      skip()
      clear = -1; dispose = 0; delay = 100
    } else if (mark === 0x3b) return
    // Anything else is padding between blocks.
  }
}

function gifInfo(b: Uint8Array): ImageInfo | undefined {
  if (!isGif(b)) return undefined
  const v = viewOf(b), info: ImageInfo = { kind: "gif", width: v.getUint16(6, true), height: v.getUint16(8, true), frames: 0, loop: 0 }
  for (const f of gifParts(b)) { info.frames++; info.loop += f.delay }
  if (!info.frames) return UNKNOWN // cut before its first frame
  if (info.frames === 1) info.loop = 0
  return info
}

function jpegInfo(b: Uint8Array): (ImageInfo & { held?: number }) | undefined {
  if (b[0] !== 0xff || b[1] !== 0xd8) return undefined
  const v = viewOf(b)
  let held = 1
  for (let at = 2; ;) {
    while (v.getUint8(at) !== 0xff) at++
    while (v.getUint8(at) === 0xff) at++
    const mark = b[at++]!
    if (mark === 0x01 || (mark >= 0xd0 && mark <= 0xd8)) continue // marks without data
    if (mark === 0xd9 || mark === 0xda) return UNKNOWN // the picture itself, and no size before it
    if (mark === 0xe1 && held === 1) held = orientation(b.subarray(at + 2, at + v.getUint16(at)))
    if (mark >= 0xc0 && mark <= 0xcf && mark !== 0xc4 && mark !== 0xc8 && mark !== 0xcc) {
      const height = v.getUint16(at + 3), width = v.getUint16(at + 5), info: ImageInfo = { kind: "jpeg", width: held > 4 ? height : width, height: held > 4 ? width : height, frames: 1, loop: 0 }
      return held > 1 ? { ...info, held } : info
    }
    at += v.getUint16(at)
  }
}
/** How a camera held the picture, from its Exif data: 1 to 8, where 1 is upright and over 4 lies on its side. */
export function orientation(exif: Uint8Array): number {
  if (ascii(exif, 0, 6) !== "Exif\0\0") return 1
  try {
    const v = viewOf(exif.subarray(6)), little = v.getUint8(0) === 0x49, first = v.getUint32(4, little)
    for (let i = 0; i < v.getUint16(first, little); i++) {
      const at = first + 2 + i * 12
      if (v.getUint16(at, little) !== 0x112) continue
      const held = v.getUint16(at + 8, little)
      return held >= 1 && held <= 8 ? held : 1
    }
  } catch {}
  return 1
}

function webpInfo(b: Uint8Array): ImageInfo | undefined {
  if (ascii(b, 0, 4) !== "RIFF" || ascii(b, 8, 12) !== "WEBP") return undefined
  const v = viewOf(b), info: ImageInfo = { kind: "webp", width: 0, height: 0, frames: 0, loop: 0 }, u24 = (at: number) => v.getUint16(at, true) | (v.getUint8(at + 2) << 16)
  for (let at = 12; at + 8 <= b.length;) {
    const type = ascii(b, at, at + 4), size = v.getUint32(at + 4, true), data = at + 8
    if (type === "VP8X") { info.width = u24(data + 4) + 1; info.height = u24(data + 7) + 1 }
    else if (type === "ANMF") { info.frames++; info.loop += u24(data + 12) }
    else if (type === "VP8 " && !info.width) { info.width = v.getUint16(data + 6, true) & 0x3fff; info.height = v.getUint16(data + 8, true) & 0x3fff }
    else if (type === "VP8L" && !info.width) { const n = v.getUint32(data + 1, true); info.width = (n & 0x3fff) + 1; info.height = ((n >>> 14) & 0x3fff) + 1 }
    at = data + size + (size & 1)
  }
  if (info.frames < 2) { info.frames = 1; info.loop = 0 }
  return info
}

function bmpInfo(b: Uint8Array): ImageInfo | undefined {
  if (ascii(b, 0, 2) !== "BM") return undefined
  const v = viewOf(b), old = v.getUint32(14, true) === 12
  const width = old ? v.getUint16(18, true) : v.getInt32(18, true), height = old ? v.getUint16(20, true) : Math.abs(v.getInt32(22, true))
  return { kind: "bmp", width, height, frames: 1, loop: 0 }
}

const UNITS: Record<string, number> = { "": 1, px: 1, pt: 4 / 3, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4 }
function svgInfo(b: Uint8Array): ImageInfo | undefined {
  const head = new TextDecoder().decode(b.subarray(0, 65536))
  const tag = head.match(/^\s*(?:(?:<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>[]*(?:\[[^\]]*\])?[^>]*>)\s*)*<svg\b([^>]*)>/i)?.[1]
  if (tag === undefined) return undefined
  const attr = (name: string) => tag.match(new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, "i"))?.[1]?.trim()
  const length = (name: string) => { const m = attr(name)?.match(/^([\d.]+)([a-z]*)$/i); return m ? Number(m[1]) * (UNITS[m[2]!.toLowerCase()] ?? 0) : 0 }
  const box = attr("viewBox")?.split(/[\s,]+/).map(Number) ?? [], ratio = box[2]! > 0 && box[3]! > 0 ? box[2]! / box[3]! : 0
  let width = length("width"), height = length("height")
  // One of the two gives the other by the view box's shape; without either, the view box is the size.
  if (ratio && !width) width = height ? height * ratio : box[2]!
  if (ratio && !height) height = width / ratio
  return { kind: "svg", width: Math.round(width), height: Math.round(height), frames: 1, loop: 0 }
}

// ── how large it is drawn ────────────────────────────────────────────────────────────────
/** The most columns or rows a kitty graphics placeholder can name. */
const MOST_CELLS = 297

/** The cells a picture takes in `cols` by `rows` of them, each `cell` pixels large: scaled down to fit with its shape kept,
 *  and never larger than its own pixels unless `scale` asks for it. With a scale the box ends at the pane's edge. */
export function fit(width: number, height: number, cols: number, rows: number, cell: Size, scale?: number): { columns: number; rows: number; scale: number } {
  const most = { columns: Math.max(1, Math.min(cols, MOST_CELLS)), rows: Math.max(1, Math.min(rows, MOST_CELLS)) }
  const by = scale ?? Math.min(1, (most.columns * cell.width) / width, (most.rows * cell.height) / height)
  const cells = (pixels: number, one: number, max: number) => Math.max(1, Math.min(max, Math.ceil((pixels * by) / one - 0.01)))
  return { columns: cells(width, cell.width, most.columns), rows: cells(height, cell.height, most.rows), scale: by }
}

/** The part of a picture its box shows, in whole pixels of the picture, around the point `x`, `y` (0 to 1) as far as its edges allow. */
export function partOf(width: number, height: number, box: { columns: number; rows: number; scale: number }, cell: Size, x = 0.5, y = 0.5): Part {
  const along = (all: number, seen: number, at: number) => {
    const size = Math.max(1, Math.min(all, Math.round(seen)))
    return { from: Math.max(0, Math.min(all - size, Math.round(at * all - size / 2))), size }
  }
  const across = along(width, (box.columns * cell.width) / box.scale, x), down = along(height, (box.rows * cell.height) / box.scale, y)
  return { x: across.from, y: down.from, width: across.size, height: down.size }
}

/** The pixels to send for a part of a picture in a box: no more than the box has, in the part's own shape, and no more than
 *  the part has. What is shown larger than it is, is made larger by the terminal. */
export function pixelsFor(part: Part, box: { columns: number; rows: number }, cell: Size): Size {
  const by = Math.min(1, (box.columns * cell.width) / part.width, (box.rows * cell.height) / part.height)
  return { width: Math.max(1, Math.round(part.width * by)), height: Math.max(1, Math.round(part.height * by)) }
}

/** What an animation sends to the terminal at most, all frames together, and the pixels a frame keeps before frames are left out. */
const ALL_FRAMES = 64 << 20
const LEAST_PIXELS = 60_000
/** The most pixels of one still picture. */
const ONE_FRAME = 2_000_000

/** The size a picture's frames are sent in, and that only every `every`-th is: `out` is the largest that makes sense. */
export function budget(out: Size, frames: number): Size & { every: number } {
  const all = Math.max(1, out.width * out.height), room = frames > 1 ? Math.max(LEAST_PIXELS, ALL_FRAMES / 4 / frames) : ONE_FRAME
  const pixels = Math.min(all, room, ONE_FRAME), by = Math.sqrt(pixels / all)
  return { width: Math.max(1, Math.round(out.width * by)), height: Math.max(1, Math.round(out.height * by)), every: Math.max(1, Math.ceil((frames * pixels * 4) / ALL_FRAMES)) }
}

/** A part of a picture in `width` by `height` pixels, each the average of the ones it covers. It only makes smaller. */
export function shrink(from: Pixels, part: Part, width: number, height: number): Pixels {
  const w = Math.max(1, Math.min(width, part.width)), h = Math.max(1, Math.min(height, part.height)), out = new Uint8Array(w * h * 4), src = from.data
  if (w === part.width && h === part.height) {
    for (let y = 0; y < h; y++) { const at = ((part.y + y) * from.width + part.x) * 4; out.set(src.subarray(at, at + w * 4), y * w * 4) }
    return { width: w, height: h, data: out }
  }
  const edges = (n: number, size: number, start: number) => Array.from({ length: n + 1 }, (_, i) => start + Math.floor((i * size) / n))
  const xs = edges(w, part.width, part.x), ys = edges(h, part.height, part.y)
  for (let y = 0, to = 0; y < h; y++) {
    for (let x = 0; x < w; x++, to += 4) {
      let r = 0, g = 0, b = 0, a = 0
      for (let sy = ys[y]!; sy < ys[y + 1]!; sy++) {
        for (let at = (sy * from.width + xs[x]!) * 4, end = at + (xs[x + 1]! - xs[x]!) * 4; at < end; at += 4) {
          const alpha = src[at + 3]! // what is see-through has no say in the colour
          r += src[at]! * alpha; g += src[at + 1]! * alpha; b += src[at + 2]! * alpha; a += alpha
        }
      }
      if (!a) continue
      out[to] = r / a + 0.5; out[to + 1] = g / a + 0.5; out[to + 2] = b / a + 0.5
      out[to + 3] = a / ((ys[y + 1]! - ys[y]!) * (xs[x + 1]! - xs[x]!)) + 0.5
    }
  }
  return { width: w, height: h, data: out }
}

/** A picture as it was seen, from how the camera was held (see orientation). */
export function upright(p: Pixels, held: number): Pixels {
  if (held < 2) return p
  const width = held > 4 ? p.height : p.width, height = held > 4 ? p.width : p.height, right = p.width - 1, end = p.height - 1
  const from = new Uint32Array(p.data.buffer, p.data.byteOffset, p.width * p.height), to = new Uint32Array(width * height)
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const [sx, sy] = held > 4 ? [held > 6 ? right - y : y, held === 6 || held === 7 ? end - x : x] : [held < 4 ? right - x : x, held > 2 ? end - y : y]
    to[i++] = from[sy * p.width + sx]!
  }
  return { width, height, data: new Uint8Array(to.buffer) }
}

// ── decoding ─────────────────────────────────────────────────────────────────────────────
/** A PNG's pixels. One that is cut short shows as far as it goes. Throws when it isn't a PNG that can be read. */
export function decodePng(b: Uint8Array): Pixels {
  let head: DataView | undefined, colors = new Uint8Array(0), clear: Uint8Array | undefined
  const packed: Uint8Array[] = []
  for (const { type, data } of isPng(b) ? pngChunks(b) : []) {
    if (type === "IHDR") head = viewOf(data)
    else if (type === "PLTE") colors = data.slice()
    else if (type === "tRNS") clear = data
    else if (type === "IDAT") packed.push(data)
  }
  if (!head) throw new Error("not a PNG")
  const width = head.getUint32(0), height = head.getUint32(4), depth = head.getUint8(8), type = head.getUint8(9), laced = head.getUint8(12)
  const samples = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[type]
  if (!samples || ![1, 2, 4, 8, 16].includes(depth) || !width || !height) throw new Error("not a PNG that can be read")
  const bits = samples * depth, step = Math.max(1, bits >> 3), data = new Uint8Array(width * height * 4)
  // An interlaced picture comes in seven passes, each a smaller picture of its own.
  const passes = (laced ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] : [[0, 0, 1, 1]]).map(([x, y, dx, dy]) => {
    const w = Math.ceil((width - x!) / dx!), h = Math.ceil((height - y!) / dy!)
    return { x: x!, y: y!, dx: dx!, dy: dy!, w, h, line: Math.ceil((w * bits) / 8) }
  }).filter((p) => p.w > 0 && p.h > 0)
  const size = passes.reduce((n, p) => n + (p.line + 1) * p.h, 0)
  const raw = inflateSync(Buffer.concat(packed), { finishFlush: constants.Z_SYNC_FLUSH, maxOutputLength: size + 65536 })
  /** The one value, or the three, that stand for a see-through pixel in a picture without alpha. */
  const none = clear && (type === 0 || type === 2) ? Array.from({ length: samples }, (_, i) => viewOf(clear!).getUint16(i * 2)) : undefined
  const most = (1 << Math.min(depth, 8)) - 1
  let from = 0
  for (const p of passes) {
    let above = new Uint8Array(p.line)
    for (let y = 0; y < p.h && from + 1 + p.line <= raw.length; y++) {
      const filter = raw[from]!, line = raw.subarray(from + 1, from + 1 + p.line)
      from += p.line + 1
      unfilter(filter, line, above, step)
      above = line
      for (let x = 0; x < p.w; x++) {
        const to = ((p.y + y * p.dy) * width + p.x + x * p.dx) * 4
        const at = (i: number) => (depth === 8 ? line[x * samples + i]! : depth === 16 ? line[(x * samples + i) * 2]! : (line[(x * depth) >> 3]! >> (8 - depth - ((x * depth) & 7))) & most)
        if (type === 3) {
          const c = at(0)
          data[to] = colors[c * 3] ?? 0; data[to + 1] = colors[c * 3 + 1] ?? 0; data[to + 2] = colors[c * 3 + 2] ?? 0; data[to + 3] = clear?.[c] ?? 255
          continue
        }
        const one = depth < 8 ? 255 / most : 1, color = type === 2 || type === 6
        data[to] = at(0) * one; data[to + 1] = color ? at(1) : data[to]!; data[to + 2] = color ? at(2) : data[to]!
        data[to + 3] = type === 6 ? at(3) : type === 4 ? at(1) : 255
        if (none?.every((n, i) => n === (depth === 16 ? (line[(x * samples + i) * 2]! << 8) | line[(x * samples + i) * 2 + 1]! : at(i)))) data[to + 3] = 0
      }
    }
  }
  return { width, height, data }
}

/** Turns a line of a PNG back into its bytes, in place, from the bytes before it and the line above. */
function unfilter(filter: number, line: Uint8Array, above: Uint8Array, step: number) {
  const n = line.length
  if (filter === 1) for (let i = step; i < n; i++) line[i]! += line[i - step]!
  else if (filter === 2) for (let i = 0; i < n; i++) line[i]! += above[i]!
  else if (filter === 3) for (let i = 0; i < n; i++) line[i]! += ((i < step ? 0 : line[i - step]!) + above[i]!) >> 1
  else if (filter === 4) for (let i = 0; i < n; i++) {
    const left = i < step ? 0 : line[i - step]!, up = above[i]!, corner = i < step ? 0 : above[i - step]!
    const a = Math.abs(up - corner), b = Math.abs(left - corner), c = Math.abs(left + up - 2 * corner)
    line[i]! += a <= b && a <= c ? left : b <= c ? up : corner
  }
}

/** A GIF's frames in order, each as the whole picture at that moment. `pixels` is the same picture every time: copy what is kept. */
export function* gifFrames(b: Uint8Array): Generator<{ index: number; delay: number; pixels: Pixels }> {
  const info = gifInfo(b)
  if (!info) throw new Error("not a GIF")
  const { width, height } = info, data = new Uint8Array(width * height * 4)
  let index = 0
  for (const f of gifParts(b)) {
    const before = f.dispose === 3 ? data.slice() : undefined, codes = unpack(b, f.data, f.width * f.height)
    // The rows of an interlaced frame come in four rounds.
    const rows = f.interlaced ? [[0, 8], [4, 8], [2, 4], [1, 2]].flatMap(([from, by]) => Array.from({ length: Math.max(0, Math.ceil((f.height - from!) / by!)) }, (_, i) => from! + i * by!)) : undefined
    for (let row = 0; row < f.height; row++) {
      const y = f.y + (rows ? rows[row]! : row)
      if (y >= height) continue
      for (let x = 0; x < f.width && f.x + x < width; x++) {
        const c = codes[row * f.width + x]!, to = (y * width + f.x + x) * 4
        if (c === f.clear || c === NOTHING) continue
        data[to] = f.colors[c * 3] ?? 0; data[to + 1] = f.colors[c * 3 + 1] ?? 0; data[to + 2] = f.colors[c * 3 + 2] ?? 0; data[to + 3] = 255
      }
    }
    yield { index: index++, delay: f.delay, pixels: { width, height, data } }
    if (before) data.set(before)
    else if (f.dispose === 2) for (let y = f.y; y < Math.min(height, f.y + f.height); y++) data.fill(0, (y * width + Math.min(width, f.x)) * 4, (y * width + Math.min(width, f.x + f.width)) * 4)
  }
}

const NOTHING = 256
/** A GIF frame's colour numbers (LZW). Where the data ends early the rest is NOTHING. */
function unpack(b: Uint8Array, at: number, count: number): Uint16Array {
  const out = new Uint16Array(count).fill(NOTHING), first = b[at++] ?? 0
  if (first < 1 || first > 11) return out
  const clear = 1 << first, prefix = new Uint16Array(4096), suffix = new Uint8Array(4096), stack = new Uint8Array(4097)
  for (let i = 0; i < clear; i++) suffix[i] = i
  let size = first + 1, next = clear + 2, last = -1, start = 0, held = 0, bits = 0, n = 0
  for (let left = b[at++] ?? 0; left && n < count; left = b[at++] ?? 0) {
    for (; left && at < b.length; left--) {
      held |= b[at++]! << bits
      bits += 8
      while (bits >= size && n < count) {
        const code = held & ((1 << size) - 1)
        held >>>= size
        bits -= size
        if (code === clear) { size = first + 1; next = clear + 2; last = -1; continue }
        if (code === clear + 1 || code > next || (last < 0 && code >= clear)) return out
        let c = code, top = 0
        if (code === next) { stack[top++] = start; c = last } // the entry this code is about to make
        while (c >= clear) { stack[top++] = suffix[c]!; c = prefix[c]! }
        start = suffix[c]!
        stack[top++] = start
        while (top && n < count) out[n++] = stack[--top]!
        if (last >= 0 && next < 4096) {
          prefix[next] = last
          suffix[next++] = start
          if (next === 1 << size && size < 12) size++
        }
        last = code
      }
    }
    if (at >= b.length) break
  }
  return out
}

/** A BMP's pixels. Throws for the kinds that hardly exist (run-length, 16 bits), which a converter can read. */
export function decodeBmp(b: Uint8Array): Pixels {
  const info = bmpInfo(b)
  if (!info) throw new Error("not a BMP")
  const { width, height } = info, v = viewOf(b), size = v.getUint32(14, true), old = size === 12
  const bits = v.getUint16(old ? 24 : 28, true), packed = old ? 0 : v.getUint32(30, true), topDown = !old && v.getInt32(22, true) < 0
  if (![1, 4, 8, 24, 32].includes(bits) || (packed && !(packed === 3 && bits === 32))) throw new Error("not a BMP that can be read here")
  const start = v.getUint32(10, true), line = ((width * bits + 31) >> 5) * 4, colors = 14 + size, entry = old ? 3 : 4, data = new Uint8Array(width * height * 4)
  if (start + line * height > b.length) throw new Error("cut short")
  // Where a 32-bit pixel's bytes are: blue, green, red, or what the masks say.
  const masks = packed ? [0, 1, 2, 3].map((i) => (i < 3 || size >= 56 ? v.getUint32(54 + i * 4, true) : 0)) : [0xff0000, 0xff00, 0xff, 0]
  const place = masks.map((m) => [0xff, 0xff00, 0xff0000, 0xff000000].indexOf(m))
  if (place.slice(0, 3).includes(-1)) throw new Error("not a BMP that can be read here")
  for (let y = 0; y < height; y++) {
    const row = start + (topDown ? y : height - 1 - y) * line
    for (let x = 0; x < width; x++) {
      const to = (y * width + x) * 4
      data[to + 3] = 255
      if (bits >= 24) {
        const at = row + x * (bits >> 3)
        for (let i = 0; i < 3; i++) data[to + i] = b[at + place[i]!]!
        if (place[3]! >= 0) data[to + 3] = b[at + place[3]!]!
      } else {
        const c = colors + ((b[row + ((x * bits) >> 3)]! >> (8 - bits - ((x * bits) & 7))) & ((1 << bits) - 1)) * entry
        for (let i = 0; i < 3; i++) data[to + i] = b[c + 2 - i]!
      }
    }
  }
  return { width, height, data }
}

// ── the worker ───────────────────────────────────────────────────────────────────────────
/** To the worker: read this file, or draw a part of the one it read last, of an animation only the first frame when `still`
 *  is set. `key` comes back with what was drawn. */
export type ToWorker = { open: string; dir: string } | { draw: string; part: Part; out: Size; still?: boolean }
/** From it: what the file is; that it can be drawn, or why not; a frame, `last` for the last one that comes. */
export type FromWorker =
  | { info: ImageInfo }
  | { ready: ImageInfo; why: string }
  | { key: string; index: number; delay: number; pixels: Pixels; last: boolean }

/** A picture larger than this is read by a converter, which makes it smaller on the way. */
const MOST_PIXELS = 40_000_000
const LARGE = 4096
/** The most pixels an animation may have, all frames together, and still be decoded here. */
const PLAYS = 250_000_000
/** Whether a GIF is played in the pane. A larger one shows its first frame. */
export const plays = (i: ImageInfo) => i.kind === "gif" && i.frames > 1 && i.width * i.height * i.frames <= PLAYS

/** What the converters are asked: read `from`, write a PNG to `to`, `w` by `h` pixels when that is given. sips alone leaves a photo as the camera held it. */
const CONVERTERS: [string, (from: string, to: string, w: number, h: number) => string[]][] = [
  ["sips", (from, to, w, h) => ["-s", "format", "png", ...(w ? ["-z", String(h), String(w)] : []), from, "--out", to]],
  ["magick", (from, to, w, h) => [`${from}[0]`, "-auto-orient", ...(w ? ["-resize", `${w}x${h}!`] : []), `png:${to}`]],
  ["ffmpeg", (from, to, w, h) => ["-v", "error", "-y", "-i", from, "-frames:v", "1", ...(w ? ["-vf", `scale=${w}:${h}`] : []), to]],
]

/** An image file as pixels through the first converter there is on the PATH that can read it. */
function convert(path: string, bytes: Uint8Array, info: ImageInfo, dir: string): Pixels {
  // Its own name: a converter goes on when the worker that started it is stopped, and would write over the next one's.
  const to = join(dir, `${threadId}.png`), by = Math.min(1, LARGE / Math.max(1, info.width, info.height)), held = (info.kind === "jpeg" && jpegInfo(bytes)?.held) || 1
  let found = false
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  for (const [name, args] of CONVERTERS) {
    const size = by < 1 ? [info.width, info.height].map((n) => Math.max(1, Math.round(n * by))) : [0, 0], turn = name === "sips" ? held : 1
    if (turn > 4) size.reverse()
    const ran = spawnSync(name, args(path, to, size[0]!, size[1]!), { stdio: "ignore", timeout: 30_000 })
    if ((ran.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") continue
    found = true
    try { return upright(decodePng(readFileSync(to)), turn) } catch {} finally { rmSync(to, { force: true }) }
  }
  throw new Error(found ? "it can't be read as a picture" : "showing it here takes sips, magick or ffmpeg")
}

if (!isMainThread && workerData === "rexdeck image") {
  const post = (m: FromWorker, give: ArrayBuffer[] = []) => parentPort!.postMessage(m, give)
  let bytes: Uint8Array = new Uint8Array(0), info = UNKNOWN, still: Pixels | undefined
  const open = (path: string, dir: string) => {
    still = undefined
    try {
      bytes = readFileSync(path)
      info = imageInfo(bytes)
      if (info.width) post({ info })
      if (info.kind !== "gif") {
        try {
          if (info.width * info.height > MOST_PIXELS || (info.kind !== "png" && info.kind !== "bmp")) throw new Error("not read here")
          still = info.kind === "png" ? decodePng(bytes) : decodeBmp(bytes)
        } catch { still = convert(path, bytes, info, dir) }
        bytes = new Uint8Array(0)
        if (!info.width) info = { ...info, width: still.width, height: still.height, frames: 1 }
      }
      post({ ready: info, why: "" })
    } catch (e) { post({ ready: info, why: (e as Error).message }) }
  }
  const send = (key: string, index: number, delay: number, pixels: Pixels, last: boolean) => post({ key, index, delay, pixels, last }, [pixels.data.buffer as ArrayBuffer])
  const draw = (key: string, part: Part, out: Size, first = false) => {
    if (still) { // the converter may have made it smaller: the part is in the file's own pixels
      const x = still.width / info.width, y = still.height / info.height
      const own = { x: Math.floor(part.x * x), y: Math.floor(part.y * y), width: Math.max(1, Math.round(part.width * x)), height: Math.max(1, Math.round(part.height * y)) }
      const to = budget({ width: Math.min(out.width, own.width), height: Math.min(out.height, own.height) }, 1)
      return send(key, 0, 0, shrink(still, own, to.width, to.height), true)
    }
    const all = !first && plays(info), to = budget({ width: Math.min(out.width, part.width), height: Math.min(out.height, part.height) }, all ? info.frames : 1)
    // A frame waits here until the next one that is kept is known: the ones between them give it their time.
    let held: { index: number; delay: number; pixels: Pixels } | undefined
    for (const f of gifFrames(bytes)) {
      if (f.index % to.every) { held!.delay += f.delay; continue }
      if (held) send(key, held.index, held.delay, held.pixels, false)
      held = { index: f.index, delay: f.delay, pixels: shrink(f.pixels, part, to.width, to.height) }
      if (!all) break
    }
    if (held) send(key, held.index, held.delay, held.pixels, true)
  }
  parentPort!.on("message", (m: ToWorker) => ("open" in m ? open(m.open, m.dir) : draw(m.draw, m.part, m.out, m.still)))
}
