import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface ReadEntry {
  name: string;
  /** 0 stored, 8 deflated. */
  method: number;
  data: Buffer;
}

const READER = `
import json, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    print(json.dumps({
        "bad": z.testzip(),
        "entries": [
            {"name": i.filename, "method": i.compress_type, "utf8": bool(i.flag_bits & 0x800),
             "data": z.read(i).hex()}
            for i in z.infolist()
        ],
    }))
`;

/**
 * Reads a zip with Python's `zipfile` (an independent reader, present on the
 * CI runner and on macOS): every entry's CRC is checked, names must be
 * flagged UTF-8.
 */
export function readZip(bytes: Uint8Array): ReadEntry[] {
  const dir = mkdtempSync(join(tmpdir(), "zip-read-"));
  try {
    const file = join(dir, "pack.zip");
    writeFileSync(file, bytes);
    const out = JSON.parse(
      execFileSync("python3", ["-I", "-c", READER, file], { encoding: "utf8" }),
    ) as {
      bad: string | null;
      entries: { name: string; method: number; utf8: boolean; data: string }[];
    };
    if (out.bad !== null) throw new Error(`bad CRC in ${out.bad}`);
    return out.entries.map((e) => {
      if (!e.utf8) throw new Error(`${e.name} is not flagged UTF-8`);
      return {
        name: e.name,
        method: e.method,
        data: Buffer.from(e.data, "hex"),
      };
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
