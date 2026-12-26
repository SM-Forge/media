import { describe, expect, test } from "vitest";
import {
  calculate,
  quantitiesIn,
  sumIssues,
  sumsSaid,
  type Sum,
} from "../src/index.js";

// V12-35, PRD FR-SC-6: a script may work a number out, and the Studio checks it.

const sum = (over: Partial<Sum> = {}): Sum => ({
  number: "28,500 years",
  how: "15,000,000,000 / 60 / 24 / 365",
  assumes: "driving at 60 miles an hour",
  ...over,
});
const facts = [
  "Voyager 1 was over 15 billion miles from Earth.",
  "A penny costs 3.69 cents, and the Mint lost 85.3 million dollars.",
  "The reply took two days.",
];
const messages = (s: Sum) => sumIssues([s], facts).map((i) => i.message);

test("the amounts of a text, with its thousands, decimals and scales", () => {
  expect(quantitiesIn("15 billion miles, 3,200,000 coins, 22.5 h")).toEqual([
    15e9, 3_200_000, 22.5,
  ]);
  expect(quantitiesIn("2,5 millions, 1.250.000 et 3 milliards")).toEqual([
    2_500_000, 1_250_000, 3e9,
  ]);
  expect(quantitiesIn("nothing to count")).toEqual([]);
});

test("a calculation, or nothing when it is not one", () => {
  expect(calculate("(22.5 + 22.5) / 24")).toBe(1.875);
  expect(calculate("2 × 3 − 4 ÷ 2")).toBe(4);
  expect(calculate("15 billion / 3 billion")).toBe(5);
  for (const wrong of [
    "",
    "about 5",
    "5 +",
    "(5 + 2",
    "5 5",
    "1 / 0",
    "process.exit()",
  ])
    expect(calculate(wrong), wrong).toBeNull();
});

describe("the checks of a sum (FR-SC-6)", () => {
  test("right, rounded as people speak, in figures or in words", () => {
    expect(messages(sum())).toEqual([]);
    expect(
      messages(
        sum({
          number: "about 230,000 dollars",
          how: "85,300,000 / 365",
          assumes: null,
        }),
      ),
    ).toEqual([]);
    expect(
      messages(
        sum({ number: "nearly four days", how: "2 * 2", assumes: null }),
      ),
    ).toEqual([]);
  });

  test("a wrong result, and one with no number in it", () => {
    expect(messages(sum({ number: "2,850 years" }))).toEqual([
      '"2,850 years" is not what 15,000,000,000 / 60 / 24 / 365 gives: 28540',
    ]);
    expect(messages(sum({ number: "ages" }))).toHaveLength(1);
  });

  test("a number from nowhere, and one that starts from no fact", () => {
    expect(
      messages(
        sum({ how: "15,000,000,000 / 61 / 24 / 365", assumes: "driving" }),
      ),
    ).toEqual([
      '61 in "15,000,000,000 / 61 / 24 / 365" is in no fact of the brief, nor in what the calculation assumes',
    ]);
    expect(
      messages(sum({ number: "3,600", how: "60 * 60", assumes: null })),
    ).toEqual(['"60 * 60" starts from no number of the facts']);
  });

  test("not a calculation at all", () => {
    expect(messages(sum({ how: "miles by speed" }))[0]).toContain(
      "is not a calculation",
    );
  });
});

test("only the calculations the script says aloud are kept", () => {
  const sections = [
    { kind: "point" as const, text: "You would drive for 28,500 years." },
    { kind: "point" as const, text: "It takes over a century." },
  ];
  const sums = [
    sum(),
    sum({ number: "over a century", assumes: null }),
    sum({ number: "nearly four cents", assumes: null }),
    sum({ number: "a lifetime", assumes: null }),
  ];
  expect(sumsSaid({ sections, sums }).map((s) => s.number)).toEqual([
    "28,500 years",
    "over a century",
  ]);
  expect(sumsSaid({ sections })).toEqual([]);
});
