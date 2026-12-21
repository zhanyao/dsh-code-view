/**
 * Compact CSR shadow for the calls table. It is intentionally not wired into
 * query.js yet: it lets the new representation be built and compared against
 * SQLite for every call edge before it becomes a production query path.
 */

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
  finish() {
    return this.buffer.subarray(0, this.length)
  }
}

function uint(buffer, offset) {
  return buffer.readUInt32LE(offset)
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

function keyOf(owner, member) {
  return String(owner || 0) + '|' + String(member || 0)
}

function sortedKeys(map) {
  return [...map.keys()]
    .map(key => key.split('|').map(Number))
    .sort((a, b) => a[0] - b[0] || a[1] - b[1])
}

/** Encode calls (id-ordered rows) into one self-contained Buffer. */
export function encodeCsr(calls) {
  const out = new Map()
  const incoming = new Map()
  calls.forEach((call, index) => {
    const from = keyOf(call.from_owner, call.from_member_id)
    const to = keyOf(call.to_owner, call.name_id)
    if (!out.has(from)) out.set(from, [])
    out.get(from).push(index)
    if (!incoming.has(to)) incoming.set(to, [])
    incoming.get(to).push(index)
  })
  const outKeys = sortedKeys(out)
  const inKeys = sortedKeys(incoming)
  const edge = new Writer()
  const offsets = []
  for (const call of calls) {
    offsets.push(edge.length)
    edge.varint(call.from_owner)
    edge.varint(call.from_member_id)
    edge.varint(call.name_id)
    edge.varint(call.to_owner)
    edge.varint(call.to_simple_id)
    edge.varint(call.arity == null ? 0 : call.arity + 1)
    edge.varint(call.kind_id)
    edge.varint(call.file_id)
    edge.varint(call.line)
    edge.varint(call.col)
  }
  const writer = new Writer()
  writer.uint(calls.length)
  writer.uint(outKeys.length)
  writer.uint(inKeys.length)
  for (const offset of offsets) writer.uint(offset)
  writer.uint(edge.length)
  writer.bytes(edge.finish())
  for (const [owner, member] of outKeys) {
    writer.uint(owner)
    writer.uint(member)
  }
  for (const [owner, member] of inKeys) {
    writer.uint(owner)
    writer.uint(member)
  }
  for (const [owner, member] of outKeys) {
    const ids = out.get(keyOf(owner, member))
    writer.uint(ids.length)
    let previous = 0
    for (const id of ids) {
      writer.varint(id - previous)
      previous = id
    }
  }
  for (const [owner, member] of inKeys) {
    const ids = incoming.get(keyOf(owner, member))
    writer.uint(ids.length)
    let previous = 0
    for (const id of ids) {
      writer.varint(id - previous)
      previous = id
    }
  }
  return writer.finish()
}

/** Decode the CSR and expose edge reads plus callers/callees lookups. */
export function readCsr(buffer) {
  let offset = 0
  const edgeCount = uint(buffer, offset); offset += 4
  const outCount = uint(buffer, offset); offset += 4
  const inCount = uint(buffer, offset); offset += 4
  const edgeOffsets = new Uint32Array(edgeCount)
  for (let i = 0; i < edgeCount; i += 1) { edgeOffsets[i] = uint(buffer, offset); offset += 4 }
  const edgeLength = uint(buffer, offset); offset += 4
  const edgeStart = offset
  offset += edgeLength
  const outKeys = new Uint32Array(outCount * 2)
  for (let i = 0; i < outCount * 2; i += 1) { outKeys[i] = uint(buffer, offset); offset += 4 }
  const inKeys = new Uint32Array(inCount * 2)
  for (let i = 0; i < inCount * 2; i += 1) { inKeys[i] = uint(buffer, offset); offset += 4 }
  const readIds = count => {
    const result = []
    for (let i = 0; i < count; i += 1) {
      const length = uint(buffer, offset); offset += 4
      const state = { offset }
      const ids = []
      let previous = 0
      for (let j = 0; j < length; j += 1) {
        previous += varint(buffer, state)
        ids.push(previous)
      }
      offset = state.offset
      result.push(ids)
    }
    return result
  }
  const outIds = readIds(outCount)
  const inIds = readIds(inCount)
  const find = (keys, count, owner, member) => {
    let low = 0
    let high = count - 1
    while (low <= high) {
      const middle = (low + high) >> 1
      const currentOwner = keys[middle * 2]
      const currentMember = keys[middle * 2 + 1]
      if (currentOwner === owner && currentMember === member) return middle
      if (currentOwner < owner || (currentOwner === owner && currentMember < member)) low = middle + 1
      else high = middle - 1
    }
    return -1
  }
  const edgeAt = index => {
    const state = { offset: edgeStart + edgeOffsets[index] }
    return {
      from_owner: varint(buffer, state),
      from_member_id: varint(buffer, state),
      name_id: varint(buffer, state),
      to_owner: varint(buffer, state),
      to_simple_id: varint(buffer, state),
      arity: varint(buffer, state),
      kind_id: varint(buffer, state),
      file_id: varint(buffer, state),
      line: varint(buffer, state),
      col: varint(buffer, state),
    }
  }
  return {
    bytes: buffer.length,
    edgeCount,
    outKeys: outCount,
    inKeys: inCount,
    callees(owner, member) {
      const index = find(outKeys, outCount, owner, member)
      return index < 0 ? [] : outIds[index].map(edgeAt)
    },
    callers(owner, member) {
      const index = find(inKeys, inCount, owner, member)
      return index < 0 ? [] : inIds[index].map(edgeAt)
    },
    edgeAt,
  }
}
