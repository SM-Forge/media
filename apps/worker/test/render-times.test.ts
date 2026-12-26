import { expect, test } from "vitest";
import { PartWatch, stopwatch } from "../src/index.js";

// V12-42: where the time of a render went, with a clock the test moves.
let now = 0;
const clock = () => now;

test("a part: its time, its first frame, and the frames that kept it waiting", () => {
  now = 1_000;
  const watch = new PartWatch([300, 302], clock);
  now += 2_500;
  watch.progress(0); // nothing is drawn yet
  watch.progress(1);
  now += 10_000; // not more than the limit
  watch.progress(2);
  now += 64_250;
  watch.progress(2); // the same frame told again is no news
  watch.progress(3);
  now += 30_000; // the encoder ends: no frame is waited for
  expect(watch.end()).toEqual({
    frames: [300, 302],
    seconds: 106.8,
    firstFrame: 2.5,
    drawn: 3,
  });
  expect(watch.gaps).toEqual([{ frame: 302, seconds: 64.3 }]);
});

test("a part that stopped on a frame names it", () => {
  now = 0;
  const watch = new PartWatch([0, 99], clock);
  now += 120_000;
  expect(watch.end()).toMatchObject({ firstFrame: null, drawn: 0 });
  expect(watch.gaps).toEqual([{ frame: 0, seconds: 120 }]);
});

test("a stopwatch says the seconds since its start", () => {
  now = 5_000;
  const time = stopwatch(clock);
  now += 1_234;
  expect(time()).toBe(1.2);
});
