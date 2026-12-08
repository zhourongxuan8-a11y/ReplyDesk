import { writeFile, mkdir } from 'node:fs/promises'
import { deflateSync, crc32 } from 'node:zlib'
import { join } from 'node:path'

function chunk(type, bytes) {
  const data = Buffer.concat([Buffer.from(type), bytes])
  const length = Buffer.alloc(4)
  const crc = Buffer.alloc(4)
  length.writeUInt32BE(bytes.length)
  crc.writeUInt32BE(crc32(data))
  return Buffer.concat([length, data, crc])
}

function rounded(x, y, left, top, width, height, radius) {
  const dx = Math.max(left + radius - x, 0, x - (left + width - radius))
  const dy = Math.max(top + radius - y, 0, y - (top + height - radius))
  return dx * dx + dy * dy <= radius * radius
}

function pixel(x, y) {
  if (!rounded(x, y, 4, 4, 56, 56, 15)) return [0, 0, 0, 0]
  if (rounded(x, y, 19, 24, 21, 3, 1.5) || rounded(x, y, 19, 30, 12, 3, 1.5)) return [42, 82, 181, 255]
  if (rounded(x, y, 13.5, 17.5, 37, 25, 6) || (y >= 38 && y <= 49 && x >= 19 && x <= 31 - y + 38)) {
    return [249, 252, 255, 255]
  }
  return [32 + Math.round((64 - y) * .39), 63 + Math.round((64 - y) * .58), 153 + Math.round((64 - y) * .87), 255]
}

function icon(size) {
  const rows = Buffer.alloc(size * (1 + size * 4))
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let alpha = 0
      const rgb = [0, 0, 0]
      for (let dy = 0; dy < 4; dy++) {
        for (let dx = 0; dx < 4; dx++) {
          const result = pixel((x + (dx + .5) / 4) * 64 / size, (y + (dy + .5) / 4) * 64 / size)
          alpha += result[3]
          for (let c = 0; c < 3; c++) rgb[c] += result[c] * result[3]
        }
      }
      const offset = y * (1 + size * 4) + 1 + x * 4
      for (let c = 0; c < 3; c++) rows[offset + c] = alpha ? Math.round(rgb[c] / alpha) : 0
      rows[offset + 3] = Math.round(alpha / 16)
    }
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size)
  header.writeUInt32BE(size, 4)
  header[8] = 8
  header[9] = 6
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}

export async function writeIcons(directory) {
  await mkdir(directory, { recursive: true })
  await Promise.all([16, 32, 48, 128].map(size => writeFile(join(directory, `${size}.png`), icon(size))))
}
