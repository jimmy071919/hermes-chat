const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');

function chunk(type, data) { const h = Buffer.alloc(6); h.writeUInt32LE(6 + data.length); h.writeUInt16LE(type, 4); return Buffer.concat([h, data]); }
function str(s) { const b = Buffer.from(s); const l = Buffer.alloc(2); l.writeUInt16LE(b.length); return Buffer.concat([l, b]); }
function frame(duration, chunks) {
  const body = Buffer.concat(chunks), h = Buffer.alloc(16);
  h.writeUInt32LE(16 + body.length); h.writeUInt16LE(0xf1fa, 4); h.writeUInt16LE(chunks.length, 6); h.writeUInt16LE(duration, 8); h.writeUInt32LE(chunks.length, 12);
  return Buffer.concat([h, body]);
}
function layer(name, flags = 1) { const d = Buffer.alloc(16); d.writeUInt16LE(flags); d[12] = 255; return chunk(0x2004, Buffer.concat([d, str(name)])); }
function cel(layerIndex, x, y, w, h, rgba) {
  const d = Buffer.alloc(16); d.writeUInt16LE(layerIndex); d.writeInt16LE(x, 2); d.writeInt16LE(y, 4); d[6] = 255; d.writeUInt16LE(2, 7);
  const s = Buffer.alloc(4); s.writeUInt16LE(w); s.writeUInt16LE(h, 2);
  return chunk(0x2005, Buffer.concat([d, s, zlib.deflateSync(Buffer.from(rgba))]));
}
function tag(name, from, to) {
  const head = Buffer.alloc(10); head.writeUInt16LE(1);
  const t = Buffer.alloc(17); t.writeUInt16LE(from); t.writeUInt16LE(to, 2);
  return chunk(0x2018, Buffer.concat([head, t, str(name)]));
}
function sprite(frames, w = 4, h = 3) {
  const head = Buffer.alloc(128);
  head.writeUInt16LE(0xa5e0, 4); head.writeUInt16LE(frames.length, 6); head.writeUInt16LE(w, 8); head.writeUInt16LE(h, 10); head.writeUInt16LE(32, 12); head.writeUInt32LE(1, 14);
  const buf = Buffer.concat([head, ...frames]); buf.writeUInt32LE(buf.length, 0); return buf;
}
function decodeGif(buf) {
  let p = 13; const tableSize = 3 * (1 << ((buf[10] & 7) + 1)); const table = buf.subarray(p, p + tableSize); p += tableSize;
  const frames = [], delays = [];
  while (buf[p] !== 0x3b) {
    if (buf[p] === 0x21) { if (buf[p + 1] === 0xf9) delays.push(buf.readUInt16LE(p + 4) * 10); p += 2; while (buf[p]) p += buf[p] + 1; p++; continue; }
    const w = buf.readUInt16LE(p + 5), h = buf.readUInt16LE(p + 7); p += 10;
    const min = buf[p++]; const data = [];
    while (buf[p]) { data.push(...buf.subarray(p + 1, p + 1 + buf[p])); p += buf[p] + 1; } p++;
    const clear = 1 << min, out = []; let size = min + 1, dict = [], prev = null, bits = 0, acc = 0, i = 0;
    const reset = () => { dict = []; for (let k = 0; k < clear; k++) dict[k] = [k]; dict[clear] = dict[clear + 1] = null; size = min + 1; prev = null; };
    reset();
    for (;;) {
      while (bits < size) { acc |= data[i++] << bits; bits += 8; }
      const code = acc & ((1 << size) - 1); acc >>>= size; bits -= size;
      if (code === clear) { reset(); continue; }
      if (code === clear + 1) break;
      const entry = code < dict.length ? dict[code] : [...prev, prev[0]];
      out.push(...entry);
      if (prev) dict.push([...prev, entry[0]]);
      if (dict.length === (1 << size) && size < 12) size++;
      prev = entry;
    }
    assert.equal(out.length, w * h);
    frames.push(out.map((ix) => ix === 0 ? null : [table[ix * 3], table[ix * 3 + 1], table[ix * 3 + 2]]));
  }
  return { frames, delays };
}

test('aseprite idle tag converts to an animated gif and still png', async () => {
  const { convertAseprite, parseAseprite } = await import('../pets.mjs');
  const red = [255, 0, 0, 255], blue = [0, 0, 255, 255], green = [0, 255, 0, 255];
  const buf = sprite([
    frame(50, [layer('bg'), layer('hidden', 0), tag('idle', 1, 2), cel(0, 0, 0, 1, 1, red)]),
    frame(120, [cel(0, 1, 1, 2, 1, [...blue, ...green]), cel(1, 0, 0, 1, 1, red)]),
    frame(80, [cel(0, 3, 2, 1, 1, green)]),
  ]);
  assert.equal(parseAseprite(buf).frames.length, 3);
  const r = convertAseprite(buf);
  assert.deepEqual([r.width, r.height, r.frames], [4, 3, 2]);
  const gif = decodeGif(r.gif);
  assert.deepEqual(gif.delays, [120, 80]);
  assert.equal(gif.frames.length, 2);
  assert.equal(gif.frames[0][0], null);
  assert.deepEqual(gif.frames[0][5], [0, 0, 255]);
  assert.deepEqual(gif.frames[0][6], [0, 255, 0]);
  assert.deepEqual(gif.frames[1][11], [0, 255, 0]);
  assert.equal(gif.frames[1].filter(Boolean).length, 1);
  assert.equal(r.png.subarray(1, 4).toString(), 'PNG');
});

test('invalid aseprite input is rejected with a 400 error', async () => {
  const { convertAseprite } = await import('../pets.mjs');
  assert.throws(() => convertAseprite(Buffer.from('not an aseprite file')), (e) => e.status === 400);
  const big = sprite([frame(100, [layer('a')])], 4, 3); big.writeUInt16LE(5000, 8);
  assert.throws(() => convertAseprite(big), (e) => e.status === 400);
});
