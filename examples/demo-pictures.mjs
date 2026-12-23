// demo-pictures.mjs — draws the made-up charts of the demo world, for demo.sh. Nothing but Node and its zlib.
//   node examples/demo-pictures.mjs signups|retention FILE.png
//   node examples/demo-pictures.mjs onboarding FILE.gif       24 frames: the bars grow
//   node examples/demo-pictures.mjs bars FILE.png TITLE NAME=NUMBER…   a chart of your own; 71% for percents
import { writeFileSync } from "node:fs"
import { crc32, deflateSync } from "node:zlib"

// ── a canvas of colour numbers, and letters of 5 by 7 dots: a row of a letter is one digit in base 32 ──
const COLORS = [[25, 25, 25], [239, 239, 239], [156, 156, 156], [51, 51, 51], [51, 140, 237]]
const [BACK, INK, SOFT, GRID, BAR] = [0, 1, 2, 3, 4]
const LETTERS = Object.fromEntries(`A:ehhvhhh B:uhhuhhu C:ehggghe D:uhhhhhu E:vgguggv F:vgguggg G:ehgnhhe H:hhhvhhh I:e44444e J:72222ic K:hikokih L:ggggggv
M:hrllhhh N:hpljhhh O:ehhhhhe P:uhhuggg Q:ehhhlid R:uhhukih S:fgge11u T:v444444 U:hhhhhhe V:hhhhha4 W:hhhllla X:hha4ahh Y:hha4444 Z:v1248gv
0:ehjlphe 1:4c4444e 2:eh1248v 3:v2421he 4:26aiv22 5:vgu11he 6:68guhhe 7:v124888 8:ehhehhe 9:ehhf12c %:op248j3 -:000v000 ,:0000cc8`.split(/\s+/).map((l) => [l[0], [...l.slice(2)].map((d) => parseInt(d, 32))]))
const canvas = (w, h) => ({ w, h, dots: new Uint8Array(w * h) })
const rect = (c, x, y, w, h, color) => { for (let j = Math.max(0, y); j < Math.min(c.h, y + h); j++) c.dots.fill(color, j * c.w + x, j * c.w + Math.min(c.w, x + w)) }
function write(c, words, x, y, size, color) {
  for (const l of words) { (LETTERS[l] ?? []).forEach((row, j) => { for (let i = 0; i < 5; i++) if (row & (16 >> i)) rect(c, x + i * size, y + j * size, size, size, color) }); x += 6 * size }
}
const widthOf = (words, size) => words.length * 6 * size - size

/** Bars that lie down: a title, names on the left, an axis, and each bar's number at its end. `grown` is 0 to 1 for each bar. */
function chart(w, h, size, title, rows, { most, step, unit = "" }, grown = () => 1) {
  const c = canvas(w, h), pad = size * 10, big = size + 1
  const left = pad + Math.max(...rows.map(([name]) => widthOf(name, size))) + size * 6, top = pad + big * 7 + size * 10
  const right = w - pad - widthOf(`${most}${unit}`, size) - size * 3, bottom = h - pad - size * 12, each = (bottom - top) / rows.length
  write(c, title, pad, pad, big, INK)
  for (let n = 0; n <= most; n += step) {
    const x = Math.round(left + ((right - left) * n) / most), at = `${n}${unit}`
    rect(c, x, top, Math.max(1, size - 1), bottom - top, n ? GRID : SOFT)
    write(c, at, Math.round(x - widthOf(at, size) / 2), bottom + size * 5, size, SOFT)
  }
  rows.forEach(([name, value], i) => {
    const now = value * grown(i), thick = Math.round(each * 0.56), y = Math.round(top + each * i + (each - thick) / 2), long = Math.round(((right - left) * now) / most), said = `${Math.round(now)}${unit}`
    write(c, name, left - size * 6 - widthOf(name, size), y + Math.round((thick - size * 7) / 2), size, SOFT)
    rect(c, left, y, long, thick, BAR)
    for (let k = 0; k < Math.min(4, long); k++) for (const edge of [y + k, y + thick - 1 - k]) rect(c, left + long - (4 - k), edge, 4 - k, 1, BACK) // its end is round
    rect(c, left + long + size * 2, y, widthOf(said, size) + size * 2, thick, BACK)
    write(c, said, left + long + size * 3, y + Math.round((thick - size * 7) / 2), size, INK)
  })
  return c
}

// ── the two file formats ──
const be = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b }
function png({ w, h, dots }) {
  const part = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]); return Buffer.concat([be(data.length), body, be(crc32(body))]) }
  const lines = Buffer.alloc((w + 1) * h)
  for (let y = 0; y < h; y++) lines.set(dots.subarray(y * w, (y + 1) * w), y * (w + 1) + 1)
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), part("IHDR", Buffer.concat([be(w), be(h), Buffer.from([8, 3, 0, 0, 0])])), part("PLTE", Buffer.from(COLORS.flat())), part("IDAT", deflateSync(lines)), part("IEND", Buffer.alloc(0))])
}
/** LZW as a GIF has it: codes of 3 bits (for 8 colours) that grow to 12, then the table starts again. */
function lzw(dots) {
  const bytes = [], clear = 8, end = 9
  let table = new Map(), size = 4, next = 10, held = 0, bits = 0, run = -1
  const put = (code) => { held |= code << bits; bits += size; while (bits >= 8) { bytes.push(held & 255); held >>>= 8; bits -= 8 } }
  put(clear)
  for (const dot of dots) {
    const key = run * 8 + dot, longer = run < 0 ? dot : table.get(key)
    if (longer !== undefined) { run = longer; continue }
    put(run)
    if (next < 4096) { table.set(key, next); if (next === 1 << size && size < 12) size++; next++ }
    else { put(clear); table = new Map(); size = 4; next = 10 }
    run = dot
  }
  put(run); put(end)
  if (bits) bytes.push(held & 255)
  const out = [3]
  for (let i = 0; i < bytes.length; i += 255) out.push(Math.min(255, bytes.length - i), ...bytes.slice(i, i + 255))
  return [...out, 0]
}
function gif(frames) { // each a canvas and how long it stays, in hundredths of a second
  const le = (n) => [n & 255, n >> 8], [{ w, h }] = frames[0], colors = [...COLORS, ...Array(8 - COLORS.length).fill([0, 0, 0])]
  return Buffer.concat([Buffer.from([...Buffer.from("GIF89a"), ...le(w), ...le(h), 0x82, 0, 0, ...colors.flat(), 0x21, 0xff, 11, ...Buffer.from("NETSCAPE2.0"), 3, 1, 0, 0, 0]),
    ...frames.map(([c, stay]) => Buffer.from([0x21, 0xf9, 4, 4, ...le(stay), 0, 0, 0x2c, 0, 0, 0, 0, ...le(w), ...le(h), 0, ...lzw(c.dots)])), Buffer.from([0x3b])])
}

// ── the charts ──
const SIGNUPS = [["SEARCH", 412], ["NEWSLETTER", 268], ["REFERRAL", 204], ["DIRECT", 186], ["PARTNERS", 151]]
const RETENTION = [["WEEK 1", 71], ["WEEK 2", 58], ["WEEK 3", 52], ["WEEK 4", 49], ["WEEK 5", 47], ["WEEK 6", 46]]
const ONBOARDING = [["SIGNED UP", 100], ["CONFIRMED", 85], ["FIRST ORDER", 38], ["SECOND ORDER", 14]]
const FRAMES = 24
const pictures = {
  signups: () => png(chart(900, 500, 3, "SIGNUPS BY CHANNEL, WEEK 6", SIGNUPS, { most: 500, step: 100 })),
  retention: () => png(chart(900, 500, 3, "BUYERS WHO CAME BACK", RETENTION, { most: 100, step: 20, unit: "%" })),
  // Each bar starts a little after the one over it, and slows down at its end.
  onboarding: () => gif(Array.from({ length: FRAMES }, (_, f) => [
    chart(480, 270, 2, "HOW FAR NEW BUYERS GET", ONBOARDING, { most: 100, step: 25, unit: "%" }, (i) => 1 - (1 - Math.min(1, Math.max(0, f / (FRAMES - 1) - i * 0.14) / 0.58)) ** 3), f === FRAMES - 1 ? 200 : 8])),
}
const [name, file, title = "", ...given] = process.argv.slice(2)
pictures.bars = () => {
  const rows = given.map((g) => g.match(/^(.+)=([\d.,]+)(%?)$/)).map((m) => m && [m[1].toUpperCase(), Number(m[2].replaceAll(",", "")), m[3]])
  if (!title || !rows.length || rows.length > 8 || rows.some((r) => !r || !Number.isFinite(r[1]))) { console.error('usage: … bars FILE.png "TITLE" "NAME=NUMBER"… (one to eight; 71% for percents)'); process.exit(2) }
  const unit = rows[0][2], top = Math.max(1, ...rows.map((r) => r[1])), ten = 10 ** Math.floor(Math.log10(top))
  const most = unit && top <= 100 ? 100 : Math.ceil(top / ten) * ten
  return png(chart(900, 500, 3, title.toUpperCase(), rows, { most, step: most / 5, unit }))
}
if (!pictures[name] || !file) { console.error(`usage: node demo-pictures.mjs ${Object.keys(pictures).join("|")} FILE`); process.exit(2) }
writeFileSync(file, pictures[name]())
