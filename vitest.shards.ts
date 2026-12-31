import { relative } from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";

// How CI spreads the test files over its runners (`vitest --shard=1/10`), and in
// which order one runner takes them. Vitest's own way splits by the number of
// files, but eleven of them take half of the time. Every file is in exactly one
// part, also a new one that has no number here: it counts as `USUAL`.

/** Seconds on GitHub's runner (median of 8 runs, 2026-12-28), for files above 8 s. */
const SECONDS: Record<string, number> = {
  // 2026-12-31: every page in every window, in eight tabs. It takes the whole
  // runner, and what ran beside it ran out of time: so much that it is alone.
  "apps/studio/test/layout/layout.test.ts": 350,
  "packages/scenes/test/snapshots-1.test.ts": 130,
  "packages/scenes/test/snapshots-2.test.ts": 130,
  "packages/scenes/test/snapshots-3.test.ts": 130,
  "packages/scenes/test/snapshots-4.test.ts": 130,
  "apps/studio/test/sending-slow-crashes-youtube.test.ts": 154,
  "apps/studio/test/sending-slow-crashes-instagram.test.ts": 147,
  "apps/studio/test/sending-faults-youtube.test.ts": 134,
  "apps/studio/test/sending-crashes-youtube.test.ts": 112,
  "apps/studio/test/sending-faults-instagram.test.ts": 109,
  "apps/studio/test/sending-owner-youtube.test.ts": 104,
  "apps/studio/test/sending-left-youtube.test.ts": 100,
  "apps/studio/test/sending-owner-instagram.test.ts": 90,
  "apps/studio/test/sending-crashes-instagram.test.ts": 87,
  "apps/studio/test/sending-left-instagram.test.ts": 86,
  "apps/studio/test/sending.test.ts": 77,
  "packages/scenes/test/clear.test.ts": 75,
  "apps/studio/test/autopilot-yes-acts.test.ts": 71,
  "apps/studio/test/autopilot-planner-weeks.test.ts": 67,
  "apps/studio/test/web/review.test.tsx": 59,
  "apps/studio/test/autopilot-checks.test.ts": 48,
  "apps/studio/test/phone/pages.test.ts": 36,
  "apps/studio/test/autopilot-stop-posts.test.ts": 34,
  "apps/studio/test/post-messages.test.ts": 29,
  "apps/studio/test/web/inbox.test.tsx": 27,
  "apps/studio/test/nothing-lost.test.ts": 26,
  "apps/studio/test/autopilot-yes.test.ts": 23,
  "apps/studio/test/late-reports.test.ts": 22,
  "apps/studio/test/jobs.test.ts": 22,
  "apps/studio/test/autopilot-day.test.ts": 21,
  "apps/studio/test/redo.test.ts": 20,
  "apps/studio/test/real-sending.test.ts": 19,
  "apps/studio/test/thumbnail-step.test.ts": 19,
  "apps/studio/test/web/references.test.tsx": 18,
  "apps/studio/test/numbers.test.ts": 18,
  "apps/studio/test/autopilot-yes-again.test.ts": 17,
  "apps/studio/test/drawing-jobs.test.ts": 15,
  "apps/studio/test/voice.test.ts": 14,
  "apps/studio/test/web/channel-pages.test.tsx": 13,
  "apps/worker/test/visuals-page.test.ts": 13,
  "apps/studio/test/autopilot-stop.test.ts": 12,
  "packages/scenes/test/other-scenes.test.tsx": 12,
  "apps/studio/test/web/autopilot-channel.test.tsx": 12,
  "apps/studio/test/autopilot-week.test.ts": 12,
  "apps/studio/test/web/shell.test.tsx": 12,
  "apps/studio/test/web/making.test.tsx": 11,
  "apps/studio/test/web/phone-video.test.tsx": 10,
  "apps/studio/test/web/thumbnail.test.tsx": 10,
  "packages/scenes/test/render.test.tsx": 10,
  "apps/studio/test/web/voices.test.tsx": 9,
  "apps/studio/test/trends.test.ts": 9,
  "apps/studio/test/web/autopilot.test.tsx": 9,
  "apps/worker/test/preview.test.ts": 9,
  "apps/studio/test/web/posting-hours.test.tsx": 9,
  "apps/studio/test/styles.test.ts": 8,
  "apps/studio/test/migrate.test.ts": 8,
  "apps/studio/test/web/library-page.test.tsx": 8,
};
const USUAL = 2;

const nameOf = (spec: TestSpecification) =>
  relative(process.cwd(), spec.moduleId).replaceAll("\\", "/");
const secondsOf = (spec: TestSpecification) => SECONDS[nameOf(spec)] ?? USUAL;
/** The longest first; the name decides between equals, so every runner sees the same order. */
const longestFirst = (a: TestSpecification, b: TestSpecification) =>
  secondsOf(b) - secondsOf(a) || (nameOf(a) < nameOf(b) ? -1 : 1);

/** Each file, the longest first, goes to the part with the least to do. */
export function split<T>(files: T[], count: number, seconds: (f: T) => number) {
  const parts = Array.from({ length: count }, () => ({
    files: [] as T[],
    seconds: 0,
  }));
  for (const file of files) {
    const least = parts.reduce((a, b) => (b.seconds < a.seconds ? b : a));
    least.files.push(file);
    least.seconds += seconds(file);
  }
  return parts.map((p) => p.files);
}

export class ByTime extends BaseSequencer {
  override shard(files: TestSpecification[]) {
    const { index, count } = this.ctx.config.shard!;
    const all = [...files].sort(longestFirst);
    return Promise.resolve(split(all, count, secondsOf)[index - 1]!);
  }

  override sort(files: TestSpecification[]) {
    return Promise.resolve([...files].sort(longestFirst));
  }
}
