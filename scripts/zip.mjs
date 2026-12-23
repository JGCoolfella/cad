// A zip archive of a folder (deflated entries, CRC-32 from Node's zlib), for the web build's
// relink kit (W1f). No dependency: Node 22's `zlib.deflateRawSync` and `zlib.crc32`.
//
//   zipFolder(dir, out, prefix)   every file below `dir`, named `<prefix>/<relative path>`
//   unzip(buffer)                 the entries of an archive (stored or deflated) by name
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile()) out.push(p);
  }
  return out;
}

/** DOS date and time of 1980-01-01 00:00: fixed, so the same files give the same archive. */
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1;

/** Writes `out`, a zip of every file below `dir` under `prefix/`. Returns its size in bytes. */
export function zipFolder(dir, out, prefix = "") {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const file of walk(dir)) {
    const name = Buffer.from([prefix, relative(dir, file).split(sep).join("/")].filter(Boolean).join("/"), "utf8");
    const data = readFileSync(file);
    const packed = deflateRawSync(data, { level: 9 });
    const stored = packed.length >= data.length;
    const body = stored ? data : packed;
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(stored ? 0 : 8, 10);
    c.writeUInt16LE(DOS_TIME, 12);
    c.writeUInt16LE(DOS_DATE, 14);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(body.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(offset, 42);
    if (offset + 30 + name.length + body.length > 0xffffffff) throw new Error(`${out}: over 4 GB (no zip64 here)`);
    parts.push(local, name, body);
    central.push(c, name);
    offset += 30 + name.length + body.length;
    if (statSync(file).size !== data.length) throw new Error(`${file} changed while zipping`);
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  const all = Buffer.concat([...parts, cd, end]);
  writeFileSync(out, all);
  return all.length;
}

/** The entries of a zip archive (stored or deflated): name → bytes. */
export function unzip(b) {
  let end = b.length - 22;
  while (end >= 0 && b.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error("not a zip archive");
  const n = b.readUInt16LE(end + 10);
  let o = b.readUInt32LE(end + 16);
  const out = {};
  for (let i = 0; i < n; i++) {
    const method = b.readUInt16LE(o + 10);
    const size = b.readUInt32LE(o + 20);
    const nameLen = b.readUInt16LE(o + 28);
    const skip = b.readUInt16LE(o + 30) + b.readUInt16LE(o + 32);
    const at = b.readUInt32LE(o + 42);
    const name = b.subarray(o + 46, o + 46 + nameLen).toString("utf8");
    const start = at + 30 + b.readUInt16LE(at + 26) + b.readUInt16LE(at + 28);
    const body = b.subarray(start, start + size);
    out[name] = method === 8 ? inflateRawSync(body) : Buffer.from(body);
    o += 46 + nameLen + skip;
  }
  return out;
}
