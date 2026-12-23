import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";

// R0-03: a change touching only apps/studio runs only the studio image job.
const script = new URL(
  "../.github/scripts/changed-services.sh",
  import.meta.url,
).pathname;
const env = {
  ...process.env,
  GIT_CONFIG_COUNT: "0",
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};
let repo = "";

const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: repo, env, encoding: "utf8" }).trim();

function write(path: string, content = "x") {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
}

function commit(...paths: string[]): string {
  for (const p of paths) write(p, `${p} ${Math.random()}`);
  git("add", "-A");
  git("commit", "-q", "-m", "change");
  return git("rev-parse", "HEAD");
}

function changed(base: string, head = "HEAD"): Record<string, string> {
  const out = execFileSync(
    "bash",
    [join(repo, "changed-services.sh"), base, head],
    {
      cwd: repo,
      env,
      encoding: "utf8",
    },
  );
  return Object.fromEntries(
    out
      .trim()
      .split("\n")
      .map((l) => l.split("=")),
  );
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "changed-services-"));
  git("init", "-q");
  cpSync(script, join(repo, "changed-services.sh"));
  commit("apps/studio/Dockerfile", "apps/worker/Dockerfile", "README.md");
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

test("only apps/studio changed → only the studio image", () => {
  const base = git("rev-parse", "HEAD");
  commit("apps/studio/src/app.ts");
  expect(changed(base)).toEqual({
    "media-studio": "true",
    "media-worker": "false",
  });
});

test("only apps/worker changed → only the worker image", () => {
  const base = git("rev-parse", "HEAD");
  commit("apps/worker/src/index.ts");
  expect(changed(base)).toEqual({
    "media-studio": "false",
    "media-worker": "true",
  });
});

test.each([
  "packages/schema/src/index.ts",
  "package-lock.json",
  ".github/workflows/pr.yml",
])("a shared input (%s) → both images", (path) => {
  const base = git("rev-parse", "HEAD");
  commit(path);
  expect(changed(base)).toEqual({
    "media-studio": "true",
    "media-worker": "true",
  });
});

test("docs only → no image", () => {
  const base = git("rev-parse", "HEAD");
  commit("docs/ROADMAP.md");
  expect(changed(base)).toEqual({
    "media-studio": "false",
    "media-worker": "false",
  });
});

test("no usable base (new branch, zero sha) → every service with a Dockerfile", () => {
  expect(changed("0000000000000000000000000000000000000000")).toEqual({
    "media-studio": "true",
    "media-worker": "true",
  });
  expect(changed("")).toEqual({
    "media-studio": "true",
    "media-worker": "true",
  });
});

test("a workspace without a Dockerfile never builds an image", () => {
  git("rm", "-q", "apps/worker/Dockerfile");
  git("commit", "-q", "-m", "drop");
  const base = git("rev-parse", "HEAD");
  commit("apps/worker/src/index.ts", "packages/schema/src/index.ts");
  expect(changed(base)).toEqual({
    "media-studio": "true",
    "media-worker": "false",
  });
});
