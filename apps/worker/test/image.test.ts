import { readFile } from "node:fs/promises";
import { describe, expect, test } from "vitest";

const file = (path: string) =>
  readFile(new URL(`../${path}`, import.meta.url), "utf8");

/** Each package of a uv lock file, with every version it locks. */
async function locked(path: string) {
  const found = new Map<string, Set<string>>();
  const text = await file(path);
  for (const [, name, version] of text.matchAll(
    /^name = "([^"]+)"\nversion = "([^"]+)"/gm,
  ))
    found.set(name!, (found.get(name!) ?? new Set()).add(version!));
  return found;
}

describe("the worker image (POC-5)", () => {
  // The image runs the sound library in the voice's environment: what it asks
  // for by name is there, at the version its own lock file holds.
  test("the voice's lock holds what the sound library asks for", async () => {
    const voice = await locked("voice/uv.lock");
    const sounds = await locked("sounds/uv.lock");
    const asked = /^dependencies = \[(.*)\]/m.exec(
      await file("sounds/pyproject.toml"),
    )![1]!;
    const names = [...asked.matchAll(/"([a-z0-9-]+)/g)].map((m) => m[1]!);
    expect(names).toContain("torch");
    const releases = (versions?: Set<string>) =>
      new Set([...(versions ?? [])].map((v) => v.replace(/\+cpu$/, "")));
    for (const name of names)
      expect(releases(voice.get(name)), name).toEqual(
        releases(sounds.get(name)),
      );
  });

  test.each([
    ["cli", "@openai/codex"],
    ["cli-claude", "@anthropic-ai/claude-code"],
  ])("%s pins %s to an exact, locked version", async (folder, program) => {
    const { dependencies } = JSON.parse(
      await file(`${folder}/package.json`),
    ) as { dependencies: Record<string, string> };
    const lock = JSON.parse(await file(`${folder}/package-lock.json`)) as {
      packages: Record<string, { version?: string; integrity?: string }>;
    };
    expect(Object.keys(dependencies)).toEqual([program]);
    const version = dependencies[program]!;
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(lock.packages[`node_modules/${program}`]).toMatchObject({
      version,
    });
    for (const [path, entry] of Object.entries(lock.packages))
      if (path) expect(entry.integrity).toMatch(/^sha512-/);
  });

  // Its licence grants no redistribution, and the image is public.
  test("no step of the image installs claude", async () => {
    const steps = (await file("Dockerfile"))
      .replace(/\\\n/g, " ")
      .split("\n")
      .filter((line) => /^(RUN|COPY|ADD)\b/.test(line));
    for (const step of steps.filter((line) => line.includes("cli-claude")))
      expect(step).toMatch(/^COPY /);
    expect(steps.join("\n")).not.toMatch(
      /@anthropic-ai|npm [^\n]*claude-lock|sh [^\n]*install\.sh/,
    );
  });
});
