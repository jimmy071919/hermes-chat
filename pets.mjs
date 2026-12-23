import zlib from 'node:zlib';

const fail = (message) => Object.assign(new Error(message), { status: 400 });

export function parseAseprite(buf, { maxPixels = 64 * 1024 * 1024 } = {}) {
  if (buf.length < 128 || buf.readUInt16LE(4) !== 0xa5e0) throw fail('不是有效的 Aseprite 檔案');
  const frameCount = buf.readUInt16LE(6), width = buf.readUInt16LE(8), height = buf.readUInt16LE(10), depth = buf.readUInt16LE(12);
  const flags = buf.readUInt32LE(14), transparentIndex = buf[28];
  if (![8, 16, 32].includes(depth)) throw fail('不支援的色彩深度');
  if (!frameCount || !width || !height || width > 2048 || height > 2048 || width * height * frameCount > maxPixels) throw fail('圖片尺寸或影格數過大');
  const bpp = depth / 8;
  const layers = [], frames = [], tags = [];
  let palette = [];
  let pos = 128;
  for (let f = 0; f < frameCount; f++) {
    if (pos + 16 > buf.length) throw fail('檔案已截斷');
    const frameBytes = buf.readUInt32LE(pos);
    if (buf.readUInt16LE(pos + 4) !== 0xf1fa || frameBytes < 16 || pos + frameBytes > buf.length) throw fail('影格資料損毀');
    const oldChunks = buf.readUInt16LE(pos + 6), newChunks = buf.readUInt32LE(pos + 12);
    const frame = { duration: buf.readUInt16LE(pos + 8) || 100, cels: [] };
    const chunks = newChunks || oldChunks;
    let c = pos + 16;
    for (let i = 0; i < chunks && c + 6 <= pos + frameBytes; i++) {
      const size = buf.readUInt32LE(c), type = buf.readUInt16LE(c + 4), d = c + 6, end = c + size;
      if (size < 6 || end > pos + frameBytes) throw fail('區塊資料損毀');
      if (type === 0x2004) {
        const name = readString(buf, d + 16);
        layers.push({ flags: buf.readUInt16LE(d), type: buf.readUInt16LE(d + 2), level: buf.readUInt16LE(d + 4), blend: buf.readUInt16LE(d + 10), opacity: flags & 1 ? buf[d + 12] : 255, name });
      } else if (type === 0x2005) {
        const cel = { layer: buf.readUInt16LE(d), x: buf.readInt16LE(d + 2), y: buf.readInt16LE(d + 4), opacity: buf[d + 6], kind: buf.readUInt16LE(d + 7), z: buf.readInt16LE(d + 9) };
        const p = d + 16;
        if (cel.kind === 1) cel.link = buf.readUInt16LE(p);
        else if (cel.kind === 0 || cel.kind === 2) {
          cel.w = buf.readUInt16LE(p); cel.h = buf.readUInt16LE(p + 2);
          const need = cel.w * cel.h * bpp;
          if (cel.w * cel.h > 4096 * 4096) throw fail('圖層尺寸過大');
          cel.pixels = cel.kind === 0 ? buf.subarray(p + 4, p + 4 + need) : zlib.inflateSync(buf.subarray(p + 4, end), { maxOutputLength: Math.max(need, 1) });
          if (cel.pixels.length < need) throw fail('圖層像素資料不完整');
        }
        if (cel.kind <= 2) frame.cels.push(cel);
      } else if (type === 0x2019) {
        const first = buf.readUInt32LE(d + 4), last = buf.readUInt32LE(d + 8);
        let q = d + 20;
        for (let k = first; k <= last && q + 6 <= end; k++) {
          const ef = buf.readUInt16LE(q);
          palette[k] = [buf[q + 2], buf[q + 3], buf[q + 4], buf[q + 5]];
          q += 6;
          if (ef & 1) q += 2 + buf.readUInt16LE(q);
        }
      } else if ((type === 0x0004 || type === 0x0011) && !palette.length) {
        const packets = buf.readUInt16LE(d);
        let q = d + 2, idx = 0;
        for (let k = 0; k < packets && q + 2 <= end; k++) {
          idx += buf[q]; const n = buf[q + 1] || 256; q += 2;
          for (let j = 0; j < n && q + 3 <= end; j++, q += 3) {
            const s = type === 0x0011 ? 4 : 1;
            palette[idx++] = [Math.min(255, buf[q] * s), Math.min(255, buf[q + 1] * s), Math.min(255, buf[q + 2] * s), 255];
          }
        }
      } else if (type === 0x2018) {
        const n = buf.readUInt16LE(d);
        let q = d + 10;
        for (let k = 0; k < n && q + 17 <= end; k++) {
          const from = buf.readUInt16LE(q), to = buf.readUInt16LE(q + 2), name = readString(buf, q + 17);
          tags.push({ from, to, name });
          q += 19 + Buffer.byteLength(name);
        }
      }
      c = end;
    }
    frames.push(frame);
    pos += frameBytes;
  }
  return { width, height, depth, transparentIndex, layers, frames, tags, palette };
}

function readString(buf, at) {
  const n = buf.readUInt16LE(at);
  return buf.toString('utf8', at + 2, at + 2 + n);
}

function visibleLayers(layers) {
  const visible = [], stack = [];
  layers.forEach((l, i) => {
    stack.length = l.level;
    const parentHidden = stack.some((v) => !v);
    const on = !parentHidden && (l.flags & 1) && !(l.flags & 64);
    stack[l.level] = !!on;
    visible[i] = on && l.type === 0;
  });
  return visible;
}

export function renderFrames(doc, indexes) {
  const { width, height, depth, layers, frames, palette, transparentIndex } = doc;
  const visible = visibleLayers(layers);
  return indexes.map((fi) => {
    const out = new Uint8Array(width * height * 4);
    const cels = frames[fi].cels.map((cel) => {
      const src = cel.kind === 1 ? frames[cel.link]?.cels.find((x) => x.layer === cel.layer && x.kind !== 1) : cel;
      return src ? { ...src, x: cel.x, y: cel.y, opacity: cel.opacity, z: cel.z, layer: cel.layer } : null;
    }).filter((cel) => cel && visible[cel.layer] && cel.pixels);
    cels.sort((a, b) => (a.layer + a.z) - (b.layer + b.z) || a.z - b.z);
    for (const cel of cels) {
      const alphaScale = (cel.opacity / 255) * (layers[cel.layer].opacity / 255);
      for (let y = 0; y < cel.h; y++) {
        const ty = cel.y + y;
        if (ty < 0 || ty >= height) continue;
        for (let x = 0; x < cel.w; x++) {
          const tx = cel.x + x;
          if (tx < 0 || tx >= width) continue;
          const i = y * cel.w + x;
          let r, g, b, a;
          if (depth === 32) { r = cel.pixels[i * 4]; g = cel.pixels[i * 4 + 1]; b = cel.pixels[i * 4 + 2]; a = cel.pixels[i * 4 + 3]; }
          else if (depth === 16) { r = g = b = cel.pixels[i * 2]; a = cel.pixels[i * 2 + 1]; }
          else {
            const idx = cel.pixels[i];
            if (idx === transparentIndex && !(layers[cel.layer].flags & 8)) continue;
            [r, g, b, a] = palette[idx] || [0, 0, 0, 0];
          }
          a = Math.round(a * alphaScale);
          if (!a) continue;
          const o = (ty * width + tx) * 4, da = out[o + 3] / 255, sa = a / 255, oa = sa + da * (1 - sa);
          out[o] = Math.round((r * sa + out[o] * da * (1 - sa)) / oa);
          out[o + 1] = Math.round((g * sa + out[o + 1] * da * (1 - sa)) / oa);
          out[o + 2] = Math.round((b * sa + out[o + 2] * da * (1 - sa)) / oa);
          out[o + 3] = Math.round(oa * 255);
        }
      }
    }
    return out;
  });
}

export function pickFrames(doc) {
  const tag = doc.tags.find((t) => t.name.trim().toLowerCase() === 'idle');
  const from = tag ? Math.min(tag.from, doc.frames.length - 1) : 0, to = tag ? Math.min(tag.to, doc.frames.length - 1) : doc.frames.length - 1;
  const list = [];
  for (let i = from; i <= to; i++) list.push(i);
  return list;
}

function buildPalette(images) {
  const counts = new Map();
  for (const img of images) for (let i = 0; i < img.length; i += 4) {
    if (img[i + 3] < 128) continue;
    const key = (img[i] << 16) | (img[i + 1] << 8) | img[i + 2];
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  let colors = [...counts.keys()];
  if (colors.length > 255) {
    const buckets = new Map();
    for (const [key, n] of counts) {
      const k = key & 0xf8f8f8, e = buckets.get(k) || { n: 0, r: 0, g: 0, b: 0 };
      e.n += n; e.r += ((key >> 16) & 255) * n; e.g += ((key >> 8) & 255) * n; e.b += (key & 255) * n;
      buckets.set(k, e);
    }
    colors = [...buckets.values()].sort((a, b) => b.n - a.n).slice(0, 255).map((e) => (Math.round(e.r / e.n) << 16) | (Math.round(e.g / e.n) << 8) | Math.round(e.b / e.n));
  }
  return colors;
}

function indexImages(images, colors) {
  const exact = new Map(colors.map((c, i) => [c, i + 1]));
  const cache = new Map();
  const nearest = (key) => {
    let hit = exact.get(key) ?? cache.get(key);
    if (hit !== undefined) return hit;
    const r = (key >> 16) & 255, g = (key >> 8) & 255, b = key & 255;
    let best = 1, bestD = Infinity;
    colors.forEach((c, i) => { const d = (r - ((c >> 16) & 255)) ** 2 + (g - ((c >> 8) & 255)) ** 2 + (b - (c & 255)) ** 2; if (d < bestD) { bestD = d; best = i + 1; } });
    cache.set(key, best);
    return best;
  };
  return images.map((img) => {
    const out = new Uint8Array(img.length / 4);
    for (let i = 0, p = 0; i < img.length; i += 4, p++) out[p] = img[i + 3] < 128 ? 0 : nearest((img[i] << 16) | (img[i + 1] << 8) | img[i + 2]);
    return out;
  });
}

function lzw(pixels, minCode) {
  const clear = 1 << minCode, eoi = clear + 1, out = [];
  let size = minCode + 1, next = eoi + 1, bits = 0, acc = 0;
  let dict = new Map();
  const emit = (code) => { acc |= code << bits; bits += size; while (bits >= 8) { out.push(acc & 255); acc >>>= 8; bits -= 8; } };
  emit(clear);
  let prefix = pixels[0];
  for (let i = 1; i < pixels.length; i++) {
    const k = pixels[i], key = (prefix << 8) | k, found = dict.get(key);
    if (found !== undefined) { prefix = found; continue; }
    emit(prefix);
    if (next < 4096) {
      dict.set(key, next++);
      if (next > (1 << size) && size < 12) size++;
    } else { emit(clear); dict = new Map(); size = minCode + 1; next = eoi + 1; }
    prefix = k;
  }
  emit(prefix); emit(eoi);
  if (bits > 0) out.push(acc & 255);
  return Buffer.from(out);
}

export function encodeGif(width, height, images, delays) {
  const colors = buildPalette(images);
  const indexed = indexImages(images, colors);
  let tableBits = 1;
  while ((1 << tableBits) < colors.length + 1) tableBits++;
  const parts = [];
  const head = Buffer.alloc(13);
  head.write('GIF89a', 0, 'ascii'); head.writeUInt16LE(width, 6); head.writeUInt16LE(height, 8); head[10] = 0x80 | (tableBits - 1);
  parts.push(head);
  const table = Buffer.alloc(3 * (1 << tableBits));
  colors.forEach((c, i) => { table[(i + 1) * 3] = (c >> 16) & 255; table[(i + 1) * 3 + 1] = (c >> 8) & 255; table[(i + 1) * 3 + 2] = c & 255; });
  parts.push(table);
  if (images.length > 1) parts.push(Buffer.from([0x21, 0xff, 0x0b, ...Buffer.from('NETSCAPE2.0'), 0x03, 0x01, 0x00, 0x00, 0x00]));
  const minCode = Math.max(2, tableBits);
  indexed.forEach((px, i) => {
    const delay = Math.max(2, Math.round((delays[i] || 100) / 10));
    parts.push(Buffer.from([0x21, 0xf9, 0x04, (2 << 2) | 1, delay & 255, delay >> 8, 0x00, 0x00]));
    const desc = Buffer.alloc(10);
    desc[0] = 0x2c; desc.writeUInt16LE(width, 5); desc.writeUInt16LE(height, 7);
    parts.push(desc, Buffer.from([minCode]));
    const data = lzw(px, minCode);
    for (let o = 0; o < data.length; o += 255) { const chunk = data.subarray(o, o + 255); parts.push(Buffer.from([chunk.length]), chunk); }
    parts.push(Buffer.from([0]));
  });
  parts.push(Buffer.from([0x3b]));
  return Buffer.concat(parts);
}

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
function crc32(buf) { let c = -1; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; }
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
export function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}

export function convertAseprite(buf) {
  const doc = parseAseprite(buf);
  const indexes = pickFrames(doc);
  const images = renderFrames(doc, indexes);
  return {
    width: doc.width, height: doc.height, frames: indexes.length,
    gif: encodeGif(doc.width, doc.height, images, indexes.map((i) => doc.frames[i].duration)),
    png: encodePng(doc.width, doc.height, images[0]),
  };
}
