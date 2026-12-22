import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import {
  readTar,
  tarHeader,
  TarError,
  writeTar,
  type TarEntry,
} from "../src/channels/tar.js";

const dir = mkdtempSync(join(tmpdir(), "media-tar-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function bytes(source: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of source) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks);
}
async function entries(
  archive: Buffer,
  max = 1 << 20,
  chunk = 7_000,
): Promise<TarEntry[]> {
  async function* pieces() {
    for (let i = 0; i < archive.length; i += chunk)
      yield archive.subarray(i, i + chunk);
  }
  const out: TarEntry[] = [];
  for await (const e of readTar(pieces(), max)) out.push(e);
  return out;
}
async function* streamed(...parts: string[]) {
  for (const p of parts) yield Buffer.from(p);
}

const big = Buffer.alloc(1300, 7);

describe("writeTar → readTar", () => {
  test("round-trips files of any size, from buffers and streams", async () => {
    const archive = await bytes(
      writeTar([
        { name: "manifest.json", size: 2, body: Buffer.from("{}") },
        { name: "assets/a", size: 1300, body: big },
        { name: "assets/b", size: 6, body: streamed("abc", "def") },
        { name: "empty", size: 0, body: Buffer.alloc(0) },
      ]),
    );
    expect(archive.length % 512).toBe(0);
    const out = await entries(archive);
    expect(out.map((e) => [e.name, e.body.toString("latin1")])).toEqual([
      ["manifest.json", "{}"],
      ["assets/a", big.toString("latin1")],
      ["assets/b", "abcdef"],
      ["empty", ""],
    ]);
  });

  test("is a real tar: the system tar lists and extracts it", async () => {
    const path = join(dir, "ours.tar");
    writeFileSync(
      path,
      await bytes(
        writeTar(
          [
            { name: "manifest.json", size: 2, body: Buffer.from("{}") },
            { name: "assets/a", size: 1300, body: big },
          ],
          1_766_400_000,
        ),
      ),
    );
    expect(execFileSync("tar", ["-tf", path], { encoding: "utf8" })).toBe(
      "manifest.json\nassets/a\n",
    );
    const out = join(dir, "out");
    execFileSync("mkdir", ["-p", out]);
    execFileSync("tar", ["-xf", path, "-C", out]);
    expect(readFileSync(join(out, "assets/a"))).toEqual(big);
  });

  test("reads a ustar archive made by the system tar", async () => {
    const src = join(dir, "src");
    execFileSync("mkdir", ["-p", join(src, "assets")]);
    writeFileSync(join(src, "manifest.json"), '{"a":1}');
    writeFileSync(join(src, "assets", "x"), big);
    const path = join(dir, "theirs.tar");
    execFileSync("tar", [
      "--format=ustar",
      "-cf",
      path,
      "-C",
      src,
      "manifest.json",
      "assets/x",
    ]);
    const out = await entries(readFileSync(path));
    expect(out.map((e) => e.name)).toEqual(["manifest.json", "assets/x"]);
    expect(out[1]!.body).toEqual(big);
  });
});

describe("writeTar refuses", () => {
  test("a body longer or shorter than declared", async () => {
    await expect(
      bytes(writeTar([{ name: "a", size: 2, body: streamed("abc") }])),
    ).rejects.toThrow(/longer than 2 bytes/);
    await expect(
      bytes(writeTar([{ name: "a", size: 5, body: streamed("abc") }])),
    ).rejects.toThrow(/3 bytes, 5 declared/);
  });
  test("a name of 100 bytes or more", () => {
    expect(() => tarHeader("x".repeat(100), 1, 0)).toThrow(TarError);
  });
});

describe("readTar refuses", () => {
  const good = () => bytes(writeTar([{ name: "a", size: 1300, body: big }]));

  test("an archive cut short, anywhere", async () => {
    const archive = await good();
    await expect(entries(archive.subarray(0, 100))).rejects.toThrow(
      /ends early/,
    );
    await expect(entries(archive.subarray(0, 900))).rejects.toThrow(
      /ends inside a/,
    );
    await expect(entries(archive.subarray(0, 512 + 1300))).rejects.toThrow(
      /ends inside a/,
    );
    await expect(entries(archive.subarray(0, 1024 + 1024))).rejects.toThrow(
      /ends early/,
    );
  });
  test("a corrupted header", async () => {
    const archive = await good();
    archive[0] = "b".charCodeAt(0);
    await expect(entries(archive)).rejects.toThrow(/bad checksum/);
  });
  test("an entry over the size cap", async () => {
    await expect(entries(await good(), 1000)).rejects.toThrow(
      /larger than 1000 bytes/,
    );
  });
  test("anything but regular files", async () => {
    const header = tarHeader("link", 0, 0);
    header.write("2", 156, "ascii"); // symlink
    let sum = 0;
    header.write("        ", 148, "ascii");
    for (const b of header) sum += b;
    header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "ascii");
    await expect(
      entries(Buffer.concat([header, Buffer.alloc(1024)])),
    ).rejects.toThrow(/regular files only/);
  });
  test("a size field that is not a number", async () => {
    const header = tarHeader("a", 0, 0);
    header.write("zzzzzzzzzzz\0", 124, "ascii");
    let sum = 0;
    header.write("        ", 148, "ascii");
    for (const b of header) sum += b;
    header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "ascii");
    await expect(
      entries(Buffer.concat([header, Buffer.alloc(1024)])),
    ).rejects.toThrow(/bad size/);
  });
});
