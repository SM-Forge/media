import { execFileSync } from "node:child_process";
import { expect, test } from "vitest";

// R0-01 / TRD TC-2: media and personal files can never be committed.
const mustBeIgnored = [
  "dummy.mp4",
  "apps/studio/out/render.mov",
  "voice/take.wav",
  "voice/take.mp3",
  "references/ref.txt",
  "video-references/clip.mp4",
  "exports/channel.zip",
  ".env",
  ".env.local",
];

function isIgnored(path: string): boolean {
  try {
    execFileSync("git", ["check-ignore", "-q", "--no-index", path], {
      env: { ...process.env, GIT_CONFIG_COUNT: "0" },
    });
    return true;
  } catch {
    return false;
  }
}

test.each(mustBeIgnored)("%s is git-ignored", (path) => {
  expect(isIgnored(path)).toBe(true);
});

test("source files are not ignored", () => {
  expect(isIgnored("docs/PRD.md")).toBe(false);
  expect(isIgnored("src/app.ts")).toBe(false);
});
