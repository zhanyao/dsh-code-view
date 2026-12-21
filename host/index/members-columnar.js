/**
 * Columnar shadow for members. It is a measurement/parity artifact, not a
 * production query path yet: rows are dictionary-encoded and packed into one
 * buffer so a future member store can be compared before replacing SQLite.
 */
import { brotliCompressSync, brotliDecompressSync, constants as zlibConstants } from 'node:zlib'

class Writer {
  constructor() {
    this.buffer = Buffer.alloc(1 << 20)
    this.length = 0
  }
  ensure(size) {
    if (this.length + size <= this.buffer.length) return
    let next = this.buffer.length
    while (next < this.length + size) next *= 2
    const buffer = Buffer.alloc(next)
    this.buffer.copy(buffer, 0, 0, this.length)
    this.buffer = buffer
  }
  uint(value) {
    this.ensure(4)
    this.buffer.writeUInt32LE(value >>> 0, this.length)
    this.length += 4
  }
  varint(value) {
    value = Math.max(0, Math.floor(Number(value) || 0))
    this.ensure(5)
    while (value >= 0x80) {
      this.buffer[this.length++] = (value & 0x7f) | 0x80
      value = Math.floor(value / 128)
    }
    this.buffer[this.length++] = value
  }
  bytes(value) {
    this.ensure(value.length)
    value.copy(this.buffer, this.length)
    this.length += value.length
  }
  string(value) {
    const bytes = Buffer.from(String(value ?? ''), 'utf8')
    this.varint(bytes.length)
    this.bytes(bytes)
  }
  finish() {
    return this.buffer.subarray(0, this.length)
  }
}

const STRING_COLUMNS = ['kind', 'name', 'signature', 'type', 'params', 'modifiers', 'doc']
const NUMBER_COLUMNS = ['id', 'type_id', 'file_id', 'arity', 'line', 'col']

/** Encode member rows into seven dictionary columns and six numeric columns. */
export function encodeMembers(rows) {
  const writer = new Writer()
  writer.uint(rows.length)
  for (const column of STRING_COLUMNS) {
    const values = []
    const ids = new Map()
    const encoded = []
    for (const row of rows) {
      const value = String(row[column] ?? '')
      if (!ids.has(value)) { ids.set(value, values.length); values.push(value) }
      encoded.push(ids.get(value))
    }
    writer.uint(values.length)
    for (const value of values) writer.string(value)
    for (const id of encoded) writer.varint(id)
  }
  for (const column of NUMBER_COLUMNS) {
    for (const row of rows) writer.varint(row[column] == null ? 0 : Number(row[column]))
  }
  const raw = writer.finish()
  const compressed = brotliCompressSync(raw, {
    params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 1 },
  })
  return Buffer.concat([Buffer.from('MBR1'), compressed])
}

function varint(buffer, state) {
  let value = 0
  let shift = 0
  while (true) {
    const byte = buffer[state.offset++]
    value += (byte & 0x7f) * 2 ** shift
    if ((byte & 0x80) === 0) return value
    shift += 7
  }
}

/** Decode the member columns back into row objects. */
export function readMembers(buffer) {
  if (buffer.length > 4 && buffer.subarray(0, 4).toString('utf8') === 'MBR1') {
    buffer = brotliDecompressSync(buffer.subarray(4))
  }
  let offset = 0
  const count = buffer.readUInt32LE(offset); offset += 4
  const columns = {}
  for (const column of STRING_COLUMNS) {
    const dictSize = buffer.readUInt32LE(offset); offset += 4
    const dict = []
    for (let i = 0; i < dictSize; i += 1) {
      const state = { offset }
      const length = varint(buffer, state)
      offset = state.offset
      dict.push(buffer.subarray(offset, offset + length).toString('utf8'))
      offset += length
    }
    const ids = new Uint32Array(count)
    for (let i = 0; i < count; i += 1) {
      const state = { offset }
      ids[i] = varint(buffer, state)
      offset = state.offset
    }
    columns[column] = Array.from(ids, id => dict[id] ?? '')
  }
  for (const column of NUMBER_COLUMNS) {
    const values = new Array(count)
    for (let i = 0; i < count; i += 1) {
      const state = { offset }
      values[i] = varint(buffer, state)
      offset = state.offset
    }
    columns[column] = values
  }
  const rows = new Array(count)
  for (let i = 0; i < count; i += 1) {
    const row = {}
    for (const column of STRING_COLUMNS) row[column] = columns[column][i]
    for (const column of NUMBER_COLUMNS) row[column] = columns[column][i]
    rows[i] = row
  }
  return { bytes: buffer.length, rows }
}
