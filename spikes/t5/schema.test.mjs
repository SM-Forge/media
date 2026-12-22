// Offline checks that the validator judges storyboards correctly (no CLI calls).
import assert from "node:assert/strict";
import { test } from "node:test";
import { Storyboard } from "./schema.mjs";
import { assemble, sectionTimings } from "./timing.mjs";

const { durationMs, words } = sectionTimings([
  {
    kind: "hook",
    text: "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen",
  },
]);
const good = [
  {
    id: "s1",
    scene: "title-card@1",
    startMs: 0,
    endMs: 2000,
    props: { title: "Git", subtitle: null },
  },
  {
    id: "s2",
    scene: "cta-end@1",
    startMs: 2000,
    endMs: durationMs,
    props: { keyword: "GIT", line: "Comment GIT" },
  },
];
const ch = { id: "sandbox", language: "en" };

test("a contiguous storyboard with valid props passes", () => {
  assert.equal(
    Storyboard.safeParse(assemble(good, durationMs, words, ch)).success,
    true,
  );
});
test("a gap, a bad duration, unknown scenes and bad props fail", () => {
  const bad = structuredClone(good);
  bad[1].startMs = 2100;
  bad[0].props.title = "";
  bad.push({
    id: "s3",
    scene: "nope@1",
    startMs: durationMs,
    endMs: durationMs + 10,
    props: {},
  });
  const r = Storyboard.safeParse(assemble(bad, durationMs, words, ch));
  assert.equal(r.success, false);
  const msg = r.error.issues.map((i) => i.message).join("\n");
  for (const m of [
    "contiguous",
    "props invalid",
    "unknown scene",
    "expected audio.durationMs",
  ])
    assert.match(msg, new RegExp(m));
});
