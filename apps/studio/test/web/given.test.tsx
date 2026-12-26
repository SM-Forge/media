import { expect, test } from "vitest";
import { withoutDrawings } from "../../src/web/details.js";

test("what a storyboard was given is shown without its earlier drawings (V12-52)", () => {
  const drawn = [{ drawing: { svg: "<svg/>" }, madeFrom: {}, answered: [] }];
  expect(withoutDrawings({ comment: "x", drawn })).toEqual({
    comment: "x",
    drawn: "1 not shown",
  });
  expect(withoutDrawings({ comment: "x" })).toEqual({ comment: "x" });
  expect(withoutDrawings(null)).toBeNull();
});
