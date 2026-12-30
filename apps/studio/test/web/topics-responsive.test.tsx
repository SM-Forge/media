// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { Score } from "../../src/web/topic-card.js";

// #462: what a screen reader hears of the score ring. The layout itself needs a
// real browser: see test/phone/topics.test.ts.

test("the score ring says what its number is", () => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  const box = document.createElement("div");
  const root = createRoot(box);
  act(() => root.render(<Score score={92} />));
  expect(box.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe(
    "Score 92 out of 100",
  );
  act(() => root.unmount());
});
