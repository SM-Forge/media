import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Exec } from "@media/agents";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { inJob, jsonLog, soundLibrary } from "../src/index.js";
import type { Download } from "../src/sounds/library.js";

// V12-61: what jobs that run side by side share in the worker.
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "shared-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe("the sound library, used by two previews at once", () => {
  /** Plays `sounds.py`: it remembers what it was asked, and how many ran at once. */
  function library(fails?: string) {
    const asked: { what: string; given: Record<string, unknown> }[] = [];
    let running = 0;
    let most = 0;
    const exec: Exec = async ({ args, cwd }) => {
      const [what, ask, answer] = args.slice(-3) as [string, string, string];
      most = Math.max(most, (running += 1));
      asked.push({
        what,
        given: JSON.parse(await readFile(join(cwd, ask), "utf8")),
      });
      await new Promise((r) => setTimeout(r, 5));
      await writeFile(
        join(cwd, answer),
        JSON.stringify(what === "add" ? { found: {}, refused: {} } : {}),
      );
      running -= 1;
      const code = what === fails ? 1 : 0;
      return { code, stdout: "", stderr: "", timedOut: false, durationMs: 1 };
    };
    const forJob = async () =>
      soundLibrary({ exec, folder: root }, await mkdtemp(join(root, "job-")));
    return { asked, forJob, most: () => most };
  }
  const download = (sound: string) => ({ sound }) as Download;
  const settled = { kept: [], banned: ["b"], unused: ["x", "y"] };

  test("one command at a time, and one that fails does not stop the line", async () => {
    const { asked, forJob, most } = library("settle");
    const [a, b] = [await forJob(), await forJob()];
    const results = await Promise.allSettled([
      a.settle(settled),
      b.about([]),
      a.about([]),
      b.find([], { without: [], kept: [] }),
    ]);
    expect(results.map((r) => r.status)).toEqual([
      "rejected",
      "fulfilled",
      "fulfilled",
      "fulfilled",
    ]);
    expect(most()).toBe(1);
    expect(asked.map((c) => c.what)).toEqual([
      "settle",
      "about",
      "about",
      "find",
    ]);
  });

  test("a download another job may still choose is not deleted until that job ends", async () => {
    const { asked, forJob } = library();
    const [a, b] = [await forJob(), await forJob()];
    await a.add([], [download("x"), download("y")]);
    await b.add([], [download("x")]);
    await a.settle(settled);
    expect(asked.at(-1)!.given).toEqual({ ...settled, unused: ["y"] });
    b.done();
    await a.settle(settled);
    expect(asked.at(-1)!.given).toEqual(settled);
  });
});

test("each log line says which job it is about, also with jobs side by side", async () => {
  const lines: string[] = [];
  const out = vi.spyOn(process.stdout, "write").mockImplementation((line) => {
    lines.push(String(line));
    return true;
  });
  try {
    const work = async (msg: string) => {
      await new Promise((r) => setTimeout(r, 1));
      jsonLog("info", msg);
    };
    await Promise.all([
      inJob("j1", () => work("one")),
      inJob("j2", () => work("two")),
      work("none"),
    ]);
  } finally {
    out.mockRestore();
  }
  const said = lines
    .filter((l) => l.startsWith('{"level"'))
    .map((l) => JSON.parse(l) as { msg: string; jobId?: string });
  expect(Object.fromEntries(said.map((l) => [l.msg, l.jobId]))).toEqual({
    one: "j1",
    two: "j2",
    none: undefined,
  });
});
