import { randomBytes } from "node:crypto";
import { describe, expect, test } from "vitest";
import { zip } from "../src/index.js";
import { readZip } from "./zip.js";

const when = new Date(2026, 11, 22, 10, 30, 14);
const text = (s: string) => new Uint8Array(Buffer.from(s, "utf8"));

describe("zip", () => {
  test("another reader gets every entry back, CRCs checked", () => {
    const noise = new Uint8Array(randomBytes(4096));
    const entries = [
      { path: "cover.png", data: noise },
      { path: "instagram/caption.txt", data: text("Comment GIT\n".repeat(40)) },
      { path: "fr/légende.txt", data: text("Commentez GIT\n".repeat(20)) },
      { path: "empty.txt", data: new Uint8Array() },
    ];
    const read = readZip(zip(entries, when));
    expect(read.map((e) => e.name)).toEqual(entries.map((e) => e.path));
    read.forEach((e, i) =>
      expect(new Uint8Array(e.data)).toEqual(entries[i]!.data),
    );
    // Incompressible data is stored, text is deflated.
    expect(read.map((e) => e.method)).toEqual([0, 8, 8, 0]);
  });

  test("the same entries and date give the same bytes", () => {
    const entries = [{ path: "a.txt", data: text("a") }];
    expect(zip(entries, when).equals(zip(entries, when))).toBe(true);
    expect(zip([], when).byteLength).toBe(22);
  });

  test("refuses paths that could leave the folder, and duplicates", () => {
    for (const path of [
      "",
      "/abs",
      "../up",
      "a/../../b",
      "a//b",
      "a\\b",
      "./a",
    ])
      expect(() => zip([{ path, data: text("x") }], when)).toThrow(
        /refused entry path/,
      );
    expect(() =>
      zip(
        [
          { path: "a.txt", data: text("1") },
          { path: "a.txt", data: text("2") },
        ],
        when,
      ),
    ).toThrow(/duplicate entry "a.txt"/);
  });
});
