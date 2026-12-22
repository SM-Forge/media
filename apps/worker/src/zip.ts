import { crc32, deflateRawSync } from "node:zlib";

export interface ZipEntry {
  /** Relative, with `/` between folders. */
  path: string;
  data: Uint8Array;
}

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const UTF8 = 0x0800;
const VERSION = 20;
const MAX = 0xffffffff;

/** MS-DOS time and date fields (local time, 2 s steps, from 1980). */
function dosTime(d: Date): { time: number; date: number } {
  const year = Math.max(d.getFullYear(), 1980);
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

function checkPath(path: string): void {
  const parts = path.split("/");
  if (
    path.length === 0 ||
    path.includes("\\") ||
    parts.some((p) => p === "" || p === "." || p === "..")
  )
    throw new Error(`zip: refused entry path "${path}"`);
}

/**
 * A ZIP archive (PKWARE APPNOTE 6.3.10) of a few small files, as the
 * channel export writes its tar: Node's zlib and nothing else. Entries are
 * deflated unless that does not make them smaller (the PNG cover); names
 * are UTF-8. No ZIP64: a publish pack is a few MB.
 */
export function zip(entries: readonly ZipEntry[], modified: Date): Buffer {
  const { time, date } = dosTime(modified);
  const names = new Set<string>();
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    checkPath(entry.path);
    if (names.has(entry.path))
      throw new Error(`zip: duplicate entry "${entry.path}"`);
    names.add(entry.path);
    const name = Buffer.from(entry.path, "utf8");
    const deflated = deflateRawSync(entry.data);
    const stored = deflated.byteLength >= entry.data.byteLength;
    const body = stored ? Buffer.from(entry.data) : deflated;
    if (entry.data.byteLength > MAX || offset > MAX)
      throw new Error("zip: the archive would need ZIP64");
    const crc = crc32(entry.data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL, 0);
    local.writeUInt16LE(VERSION, 4);
    local.writeUInt16LE(UTF8, 6);
    local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.byteLength, 18);
    local.writeUInt32LE(entry.data.byteLength, 22);
    local.writeUInt16LE(name.byteLength, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL, 0);
    central.writeUInt16LE(VERSION, 4);
    central.writeUInt16LE(VERSION, 6);
    central.writeUInt16LE(UTF8, 8);
    central.writeUInt16LE(stored ? 0 : 8, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.byteLength, 20);
    central.writeUInt32LE(entry.data.byteLength, 24);
    central.writeUInt16LE(name.byteLength, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += 30 + name.byteLength + body.byteLength;
  }
  if (entries.length > 0xffff) throw new Error("zip: too many entries");
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.byteLength, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
