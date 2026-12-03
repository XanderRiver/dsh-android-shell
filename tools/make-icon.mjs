/**
 * Generate assets/icon-180.png without any dependency or image toolchain.
 *
 * A dark rounded square holds the Android head (green) and a terminal window
 * (outlined), with a green arrow underneath for "commands go to Android".
 *
 *   node tools/make-icon.mjs
 */
import { deflateSync } from 'node:zlib'
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SIZE = 180
const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'icon-180.png')

const BG = [0x0d, 0x17, 0x2a, 0xff]
const GREEN = [0x3d, 0xdc, 0x84, 0xff]
const FRAME = [0x8b, 0xa3, 0xc7, 0xff]
const WHITE = [0xf4, 0xf8, 0xff, 0xff]
const DIM = [0x35, 0x4a, 0x6b, 0xff]

function dot(x, y, cx, cy, r) {
  return Math.hypot(x - cx, y - cy) <= r
}

function rect(x, y, x0, y0, x1, y1) {
  return x >= x0 && x <= x1 && y >= y0 && y <= y1
}

function roundRect(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false
  const cx = Math.min(Math.max(x, x0 + r), x1 - r)
  const cy = Math.min(Math.max(y, y0 + r), y1 - r)
  return Math.hypot(x - cx, y - cy) <= r + 0.5
}

function line(x, y, x0, y0, x1, y1, width) {
  const dx = x1 - x0
  const dy = y1 - y0
  const length = dx * dx + dy * dy
  const t = length === 0 ? 0 : Math.min(1, Math.max(0, ((x - x0) * dx + (y - y0) * dy) / length))
  return Math.hypot(x - (x0 + t * dx), y - (y0 + t * dy)) <= width
}

const pixels = new Uint8Array(SIZE * SIZE * 4)

for (let y = 0; y < SIZE; y += 1) {
  for (let x = 0; x < SIZE; x += 1) {
    if (!roundRect(x, y, 0, 0, SIZE - 1, SIZE - 1, 38)) continue
    let color = BG

    // Terminal window (chrome frame, dark screen, prompt chevron + cursor).
    if (roundRect(x, y, 116, 54, 170, 126, 9)) color = WHITE
    if (roundRect(x, y, 119, 58, 167, 123, 4)) color = BG
    if (rect(x, y, 116, 54, 170, 66)) color = FRAME
    if (line(x, y, 126, 80, 136, 90, 2.2) || line(x, y, 136, 90, 126, 100, 2.2)) color = FRAME
    if (rect(x, y, 142, 96, 158, 100)) color = DIM

    // Android head: dome + neck, eyes, antennas.
    if ((dot(x, y, 78, 84, 30) && y <= 84) || rect(x, y, 50, 83, 106, 108)) color = GREEN
    if (dot(x, y, 66, 92, 3.2) || dot(x, y, 90, 92, 3.2)) color = BG
    if (line(x, y, 56, 62, 48, 48, 2.2) || line(x, y, 100, 62, 108, 48, 2.2)) color = GREEN

    // Arrow: container -> Android.
    if (line(x, y, 40, 152, 128, 152, 3.2)) color = GREEN
    if (line(x, y, 128, 152, 117, 144, 3.2) || line(x, y, 128, 152, 117, 160, 3.2)) color = GREEN

    pixels.set(color, (y * SIZE + x) * 4)
  }
}

/** Minimal PNG writer: RGBA, filter type 0 per scanline. */
function crc32(buffer) {
  const table = crc32.table ?? (crc32.table = (() => {
    const values = new Uint32Array(256)
    for (let index = 0; index < 256; index += 1) {
      let value = index
      for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
      values[index] = value >>> 0
    }
    return values
  })())
  let value = 0xffffffff
  for (const byte of buffer) value = table[(value ^ byte) & 0xff] ^ (value >>> 8)
  return (value ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const out = Buffer.alloc(8 + data.length + 4)
  out.writeUInt32BE(data.length, 0)
  out.write(type, 4, 'ascii')
  data.copy(out, 8)
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length)
  return out
}

const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1))
for (let y = 0; y < SIZE; y += 1) {
  raw[y * (SIZE * 4 + 1)] = 0
  Buffer.from(pixels.buffer, y * SIZE * 4, SIZE * 4).copy(raw, y * (SIZE * 4 + 1) + 1)
}

const header = Buffer.alloc(13)
header.writeUInt32BE(SIZE, 0)
header.writeUInt32BE(SIZE, 4)
header[8] = 8 // bit depth
header[9] = 6 // RGBA

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', header),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
])

mkdirSync(dirname(OUT), { recursive: true })
writeFileSync(OUT, png)
console.log(`wrote ${OUT} (${png.length} bytes)`)
