import type { Readable } from "node:stream";

// The smallest ustar subset the channel archive needs (PRD FR-CH-2): regular
// files with short names. Plain ustar, so `tar -tzf` can list an export, and
// no dependency for ~100 lines.

const BLOCK = 512;
const MAX_NAME = 100;

export interface TarFile {
  name: string;
  size: number;
  /** The file's bytes, exactly `size` of them. */
  body: Uint8Array | AsyncIterable<Uint8Array>;
}

export class TarError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TarError";
  }
}

function octal(value: number, width: number): string {
  return value.toString(8).padStart(width - 1, "0") + "\0";
}

export function tarHeader(name: string, size: number, mtime: number): Buffer {
  if (Buffer.byteLength(name) >= MAX_NAME)
    throw new TarError(`name too long: ${name}`);
  const header = Buffer.alloc(BLOCK);
  header.write(name, 0, "utf8");
  header.write(octal(0o644, 8), 100, "ascii");
  header.write(octal(0, 8), 108, "ascii");
  header.write(octal(0, 8), 116, "ascii");
  header.write(octal(size, 12), 124, "ascii");
  header.write(octal(mtime, 12), 136, "ascii");
  header.write("        ", 148, "ascii");
  header.write("0", 156, "ascii");
  header.write("ustar\0", 257, "ascii");
  header.write("00", 263, "ascii");
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(octal(sum, 7) + " ", 148, "ascii");
  return header;
}

const padding = (size: number) =>
  Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK);

/** Streams a tar archive of `files`, in order. A body of the wrong length is an error. */
export async function* writeTar(
  files: AsyncIterable<TarFile> | Iterable<TarFile>,
  mtime = 0,
): AsyncGenerator<Uint8Array> {
  for await (const file of files) {
    yield tarHeader(file.name, file.size, mtime);
    let written = 0;
    // Not `instanceof Uint8Array`: a Buffer from another realm (jsdom tests) would fail it.
    const chunks =
      Symbol.asyncIterator in file.body
        ? (file.body as AsyncIterable<Uint8Array>)
        : [file.body as Uint8Array];
    for await (const chunk of chunks) {
      written += chunk.byteLength;
      if (written > file.size)
        throw new TarError(`${file.name} is longer than ${file.size} bytes`);
      yield chunk;
    }
    if (written !== file.size)
      throw new TarError(
        `${file.name} is ${written} bytes, ${file.size} declared`,
      );
    yield padding(file.size);
  }
  yield Buffer.alloc(2 * BLOCK);
}

export interface TarEntry {
  name: string;
  body: Buffer;
}

function parseHeader(block: Buffer): { name: string; size: number } {
  const field = (start: number, length: number) =>
    block
      .subarray(start, start + length)
      .toString("utf8")
      .replace(/\0.*$/s, "");
  let sum = 0;
  for (let i = 0; i < BLOCK; i += 1)
    sum += i >= 148 && i < 156 ? 0x20 : (block[i] as number);
  const checksum = Number.parseInt(field(148, 8).trim(), 8);
  if (checksum !== sum) throw new TarError("not a tar archive (bad checksum)");
  const type = field(156, 1);
  if (type !== "0" && type !== "")
    throw new TarError("the archive may hold regular files only");
  const prefix = field(257, 6) === "ustar" ? field(345, 155) : "";
  const name = prefix ? `${prefix}/${field(0, 100)}` : field(0, 100);
  const size = Number.parseInt(field(124, 12).trim() || "0", 8);
  if (!Number.isSafeInteger(size) || size < 0)
    throw new TarError(`bad size for ${name}`);
  return { name, size };
}

/**
 * Reads a tar stream entry by entry. Each entry is held in memory, so the
 * caller caps it with `maxEntryBytes`; the archive as a whole is never held.
 */
export async function* readTar(
  source: Readable | AsyncIterable<Uint8Array>,
  maxEntryBytes: number,
): AsyncGenerator<TarEntry> {
  let buffered: Buffer[] = [];
  let length = 0;
  const iterator = source[Symbol.asyncIterator]();
  async function take(n: number): Promise<Buffer | undefined> {
    while (length < n) {
      const next = await iterator.next();
      if (next.done) return undefined;
      const chunk = Buffer.from(next.value as Uint8Array);
      buffered.push(chunk);
      length += chunk.byteLength;
    }
    const all = buffered.length === 1 ? buffered[0]! : Buffer.concat(buffered);
    const out = all.subarray(0, n);
    const rest = all.subarray(n);
    buffered = rest.byteLength ? [rest] : [];
    length = rest.byteLength;
    return out;
  }

  for (;;) {
    const block = await take(BLOCK);
    if (!block) throw new TarError("the archive ends early");
    if (block.every((b) => b === 0)) return;
    const { name, size } = parseHeader(block);
    if (size > maxEntryBytes)
      throw new TarError(`${name} is larger than ${maxEntryBytes} bytes`);
    const body = await take(size);
    if (!body) throw new TarError(`the archive ends inside ${name}`);
    if ((await take(padding(size).byteLength)) === undefined)
      throw new TarError(`the archive ends inside ${name}`);
    yield { name, body };
  }
}
