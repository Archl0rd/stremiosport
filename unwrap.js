// Recover MPEG-TS from disguised HLS segments (port of NewTVLiveProxy.unwrapPayload):
//  - PNG whose decoded RGB pixel bytes start with "TIKTIKPX" + u32 length + gzip(TS)
//  - PNG with TS appended after IEND
//  - "TIKTIKRAW" + TS,  "TIKTIKTSGZ" + gzip(TS)
//  - otherwise: first MPEG-TS sync position (0x47 every 188 bytes)
const zlib = require("zlib");

const TPIX = Buffer.from("TIKTIKPX");
const TRAW = Buffer.from("TIKTIKRAW");
const TSGZ = Buffer.from("TIKTIKTSGZ");

function paeth(a, b, c) {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function unwrapPng(buf) {
  let off = 8, width = 0, height = 0, depth = 0, ctype = 0;
  const idat = [];
  while (off + 12 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    const data = off + 8;
    if (type === "IHDR") {
      width = buf.readUInt32BE(data); height = buf.readUInt32BE(data + 4);
      depth = buf[data + 8]; ctype = buf[data + 9];
    } else if (type === "IDAT") {
      idat.push(buf.subarray(data, data + len));
    } else if (type === "IEND") {
      const after = data + len + 4;
      if (after + 188 < buf.length && buf[after] === 0x47 && buf[after + 188] === 0x47) return buf.subarray(after);
      break;
    }
    off = data + len + 4;
  }
  if (!width || !height || depth !== 8 || (ctype !== 2 && ctype !== 6) || !idat.length) return null;
  const bpp = ctype === 6 ? 4 : 3;
  const stride = width * bpp;
  let raw;
  try {
    raw = zlib.inflateSync(Buffer.concat(idat));
  } catch {
    return null;
  }
  const out = Buffer.alloc(width * height * 3);
  let prev = Buffer.alloc(stride), o = 0, p = 0;
  for (let y = 0; y < height && p < raw.length; y++) {
    const ft = raw[p++];
    const cur = Buffer.alloc(stride);
    for (let x = 0; x < stride; x++) {
      const v = raw[p++] ?? 0;
      const a = x >= bpp ? cur[x - bpp] : 0, b = prev[x], c = x >= bpp ? prev[x - bpp] : 0;
      cur[x] = (v + (ft === 1 ? a : ft === 2 ? b : ft === 3 ? (a + b) >> 1 : ft === 4 ? paeth(a, b, c) : 0)) & 0xff;
    }
    if (bpp === 3) { cur.copy(out, o); o += stride; }
    else for (let x = 0; x < stride; x += 4) { out[o++] = cur[x]; out[o++] = cur[x + 1]; out[o++] = cur[x + 2]; }
    prev = cur;
  }
  if (out.length >= 12 && out.subarray(0, 8).equals(TPIX)) {
    const n = out.readUInt32BE(8);
    if (n > 0 && n + 12 <= out.length) {
      try {
        const ts = zlib.gunzipSync(out.subarray(12, 12 + n));
        if (ts.length && ts[0] === 0x47) return ts;
      } catch {}
    }
  }
  return null;
}

function tsOffset(buf) {
  if (buf.length >= 377 && buf[0] === 0x47 && buf[188] === 0x47) return 0;
  const lim = Math.min(buf.length - 377, 1 << 20);
  for (let i = 0; i < lim; i++) if (buf[i] === 0x47 && buf[i + 188] === 0x47 && buf[i + 376] === 0x47) return i;
  return -1;
}

// Returns a TS buffer, or null if this does not look like (wrapped) TS.
function unwrapPayload(buf) {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50) {
    const r = unwrapPng(buf);
    if (r) return r;
  }
  let i = buf.indexOf(TRAW);
  if (i !== -1 && buf[i + TRAW.length] === 0x47) return buf.subarray(i + TRAW.length);
  i = buf.indexOf(TSGZ);
  if (i !== -1) {
    try {
      return zlib.gunzipSync(buf.subarray(i + TSGZ.length));
    } catch {}
  }
  const off = tsOffset(buf);
  return off >= 0 ? buf.subarray(off) : null;
}

module.exports = { unwrapPayload, unwrapPng, tsOffset };
