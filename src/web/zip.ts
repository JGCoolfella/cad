/**
 * A small zip writer for the browser's workspace download (OVERHAUL_PLAN W1e): files
 * deflated with the browser's own `CompressionStream("deflate-raw")` (stored when that does
 * not shrink them, or where the stream is missing), CRC-32 and the zip headers written here.
 * No dependency; no zip64, so the archive and each file stay under 4 GB (a workspace in one
 * worker's memory cannot be larger anyway).
 */

const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(b: Uint8Array) {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function deflate(b: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === "undefined") return null;
  try {
    const s = new Blob([b as BlobPart]).stream().pipeThrough(new CompressionStream("deflate-raw" as CompressionFormat));
    return new Uint8Array(await new Response(s).arrayBuffer());
  } catch {
    return null;
  }
}

/** DOS date and time of `d` (local time, as zip tools show them). */
function dos(d: Date) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = (Math.max(0, d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

export interface ZipEntry {
  /** The path inside the archive, `/`-separated, no leading `/`. */
  path: string;
  data: Uint8Array;
  modified?: Date;
}

/** The zip archive of `entries`. */
export async function zip(entries: ZipEntry[]): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = enc.encode(e.path);
    const crc = crc32(e.data);
    const packed = await deflate(e.data);
    const deflated = !!packed && packed.length < e.data.length;
    const body = deflated ? packed! : e.data;
    const { time, date } = dos(e.modified ?? new Date());
    // Bit 11: names are UTF-8.
    const head = (sig: number, central: boolean) => {
      const h = new DataView(new ArrayBuffer(central ? 46 : 30));
      let o = 0;
      const u16 = (v: number) => (h.setUint16(o, v, true), (o += 2));
      const u32 = (v: number) => (h.setUint32(o, v, true), (o += 4));
      u32(sig);
      if (central) u16(20); // made by: 2.0
      u16(20); // needed: 2.0
      u16(0x0800);
      u16(deflated ? 8 : 0);
      u16(time);
      u16(date);
      u32(crc);
      u32(body.length);
      u32(e.data.length);
      u16(name.length);
      u16(0); // extra
      if (central) {
        u16(0); // comment
        u16(0); // disk
        u16(0); // internal attributes
        u32(0); // external attributes
        u32(offset);
      }
      return new Uint8Array(h.buffer);
    };
    const local = head(0x04034b50, false);
    locals.push(local, name, body);
    centrals.push(head(0x02014b50, true), name);
    offset += local.length + name.length + body.length;
  }
  const centralSize = centrals.reduce((n, c) => n + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  const parts = [...locals, ...centrals, new Uint8Array(end.buffer)];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** The entries of a zip archive (stored or deflated), for tests and checks. */
export async function unzip(b: Uint8Array): Promise<ZipEntry[]> {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let end = b.length - 22;
  while (end >= 0 && dv.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("not a zip archive");
  const n = dv.getUint16(end + 10, true);
  let o = dv.getUint32(end + 16, true);
  const dec = new TextDecoder();
  const out: ZipEntry[] = [];
  for (let i = 0; i < n; i++) {
    const method = dv.getUint16(o + 10, true);
    const size = dv.getUint32(o + 20, true);
    const nameLen = dv.getUint16(o + 28, true);
    const extra = dv.getUint16(o + 30, true);
    const comment = dv.getUint16(o + 32, true);
    const at = dv.getUint32(o + 42, true);
    const path = dec.decode(b.subarray(o + 46, o + 46 + nameLen));
    const lName = dv.getUint16(at + 26, true);
    const lExtra = dv.getUint16(at + 28, true);
    const body = b.subarray(at + 30 + lName + lExtra, at + 30 + lName + lExtra + size);
    let data = body.slice();
    if (method === 8) data = new Uint8Array(await new Response(new Blob([body as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw" as CompressionFormat))).arrayBuffer());
    if (crc32(data) !== dv.getUint32(o + 16, true)) throw new Error(`${path}: CRC mismatch`);
    out.push({ path, data });
    o += 46 + nameLen + extra + comment;
  }
  return out;
}
