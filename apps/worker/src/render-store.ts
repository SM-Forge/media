import { createHash, randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  statfs,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { TEXTS_EVERY, type TextSample } from "@media/scenes";
import type { ScenePart } from "./render-scenes.js";

const MAX_BYTES = 5_000_000_000;
const MAX_AGE = 14 * 24 * 60 * 60 * 1000;
const RESERVE = 1_000_000_000; // leave room for the mix and final MP4
const checksum = (key: string, data: Buffer) =>
  createHash("sha256").update(key).update(data).digest();

function complete({ frames: [first, last] }: ScenePart, samples: TextSample[]) {
  const start = Math.ceil(first / TEXTS_EVERY) * TEXTS_EVERY;
  return (
    samples.length === Math.floor((last - start) / TEXTS_EVERY) + 1 &&
    samples.every(
      (s, i) => s.frame === start + i * TEXTS_EVERY && Array.isArray(s.texts),
    )
  );
}

/** The worker runs one final at a time (its render lane has one place at most). Only its own private directory is usable. */
export async function openStore(dir: string, limit = MAX_BYTES) {
  try {
    await mkdir(dir, { mode: 0o700, recursive: true });
    const info = await lstat(dir);
    if (
      !info.isDirectory() ||
      info.uid !== process.getuid?.() ||
      (info.mode & 0o777) !== 0o700
    )
      return;
    const entries = [];
    const cutoff = Date.now() - MAX_AGE;
    for (const name of await readdir(dir)) {
      const file = join(dir, name);
      if (name.endsWith(".tmp")) {
        await rm(file, { force: true });
        continue;
      }
      if (!/^[a-f0-9]{64}$/.test(name)) continue;
      const { size, mtimeMs } = await lstat(file);
      if (mtimeMs <= cutoff) await rm(file);
      else entries.push({ file, size, mtimeMs });
    }
    const store = new PartStore(
      dir,
      limit,
      entries.sort((a, b) => a.mtimeMs - b.mtimeMs),
    );
    await store.makeRoom(0);
    return store;
  } catch {
    return;
  }
}

export class PartStore {
  private used: number;
  constructor(
    private readonly dir: string,
    private readonly limit: number,
    private readonly entries: { file: string; size: number }[],
  ) {
    this.used = entries.reduce((sum, e) => sum + e.size, 0);
  }

  async makeRoom(bytes: number) {
    while (this.used + bytes > this.limit) {
      const oldest = this.entries[0]!;
      await rm(oldest.file, { force: true });
      this.entries.shift();
      this.used -= oldest.size;
    }
  }

  /** One atomic record: SHA-256 over key + payload, then a JSON line and the unmodified TS. */
  async read(
    part: ScenePart,
    target: string,
  ): Promise<TextSample[] | undefined> {
    try {
      const data = await readFile(join(this.dir, part.key));
      const body = data.subarray(32);
      if (!checksum(part.key, body).equals(data.subarray(0, 32))) return;
      const split = body.indexOf(10);
      const samples = JSON.parse(
        body.toString("utf8", 0, split),
      ) as TextSample[];
      if (!complete(part, samples)) return;
      await writeFile(target, body.subarray(split + 1));
      return samples;
    } catch {
      return;
    }
  }

  async drop(parts: readonly ScenePart[]) {
    await Promise.all(
      parts.map((part) =>
        rm(join(this.dir, part.key), { force: true }).catch(() => undefined),
      ),
    );
  }

  async keep(part: ScenePart, source: string, samples: TextSample[]) {
    const temp = join(this.dir, randomUUID() + ".tmp");
    try {
      if (!complete(part, samples)) return;
      const film = await readFile(source);
      const body = Buffer.concat([
        Buffer.from(JSON.stringify(samples) + "\n"),
        film,
      ]);
      const size = body.length + 32;
      if (!film.length || size > this.limit) return;
      const disk = await statfs(this.dir);
      if (disk.bavail * disk.bsize < size + RESERVE) return;
      const file = join(this.dir, part.key);
      // A damaged record is still counted until it is removed.
      const previous = this.entries.findIndex((entry) => entry.file === file);
      if (previous >= 0) {
        await rm(file, { force: true });
        this.used -= this.entries.splice(previous, 1)[0]!.size;
      }
      await this.makeRoom(size);
      await writeFile(temp, Buffer.concat([checksum(part.key, body), body]), {
        mode: 0o600,
        flag: "wx",
      });
      await rename(temp, file);
      this.used += size;
      this.entries.push({ file, size });
    } catch {
      // The final already exists. Failing to save a copy cannot cost it.
      await rm(temp, { force: true }).catch(() => undefined);
    }
  }
}
