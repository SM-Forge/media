import { describe, expect, test } from "vitest";
import {
  filmFaults,
  isBroken,
  lettersIn,
  sourceDoubt,
  type FilmFinding,
} from "../src/index.js";

// V14-7 (FR-RD-4, FR-AP-3, ADR-M26): what a check decides.

const found = (redo?: FilmFinding["redo"]): FilmFinding => ({
  check: "text",
  atMs: 100,
  what: "“X” is cut off.",
  ...(redo && { redo }),
});
const checks = (...redo: FilmFinding["redo"][]) => ({
  checks: { ran: [], findings: redo.map(found) },
});

describe("the faults of a film", () => {
  test("a film nobody measured, a whole one and one with remarks have none", () => {
    for (const film of [{}, { broken: [] }, checks(undefined, undefined)]) {
      expect(filmFaults(film)).toBeNull();
      expect(isBroken(film)).toBe(false);
    }
    expect(isBroken(undefined)).toBe(false);
  });
  test("each step once, in the order of the pipeline; none that follows another of them", () => {
    const redo = (...r: FilmFinding["redo"][]) =>
      filmFaults(checks(...r))!.redo;
    expect(redo("voice", undefined, "voice")).toEqual(["voice"]);
    expect(redo("voice", "storyboard")).toEqual(["storyboard", "voice"]);
    expect(redo("final", "preview")).toEqual(["preview"]);
    expect(redo("preview", "storyboard")).toEqual(["storyboard"]);
  });
  test("a broken film is drawn again, whatever else was found", () => {
    expect(
      filmFaults({ ...checks("voice"), broken: [{ what: "black", atMs: 5 }] }),
    ).toEqual({
      redo: ["final"],
      found: [{ atMs: 5, what: "The picture is black.", redo: "final" }],
    });
  });
});

test("the owner decides on a contradiction, and on whatever is not clear or not said", () => {
  const says = (verdict: "agree" | "one_source" | "contradict" | "unclear") =>
    sourceDoubt({ facts: [], sources: { point: "p", verdict, sides: [] } });
  expect(says("one_source")).toBeNull();
  expect(says("contradict")).toBe("contradict");
  for (const doubt of [
    says("unclear"),
    sourceDoubt({ facts: [], sources: null }),
    sourceDoubt({ facts: [] }),
    sourceDoubt(undefined),
  ])
    expect(doubt).toBe("unclear");
});

test("only two different pages of the brief agree", () => {
  const facts = ["https://a.example/x", "https://b.example/y?id=2"].map(
    (source) => ({ claim: "c", source }),
  );
  const agree = (...pages: string[]) =>
    sourceDoubt({
      facts,
      sources: {
        point: "p",
        verdict: "agree",
        sides: pages.map((source, i) => ({ says: String(i), source })),
      },
    });
  expect(agree("https://a.example/x", "https://b.example/y?id=2")).toBeNull();
  // Written another way, it is the same page.
  expect(
    agree("http://www.a.example/x/", "https://b.example/y?id=2&utm_source=n#z"),
  ).toBeNull();
  for (const pages of [
    [],
    ["https://a.example/x"],
    ["https://a.example/x", "https://a.example/x"],
    ["https://a.example/x", "https://www.a.example/x/#part"],
    // One it never worked with.
    ["https://a.example/x", "https://c.example/"],
    ["https://b.example/y", "https://a.example/x"],
  ])
    expect(agree(...pages), pages.join()).toBe("unclear");
  // Where a reader came from does not make it another page; what names the page does.
  for (const more of [
    ...["fbclid=abc", "gclid=123", "msclkid=1", "dclid=1", "igshid=1"],
    ...["mc_cid=1", "mc_eid=1", "ref_src=x", "utm_source=n&fbclid=2"],
  ]) {
    const source = `https://a.example/x?${more}`;
    expect(
      sourceDoubt({
        facts: [...facts, { claim: "c", source }],
        sources: {
          point: "p",
          verdict: "agree",
          sides: [
            { says: "a", source: "https://a.example/x" },
            { says: "a", source },
          ],
        },
      }),
      more,
    ).toBe("unclear");
  }
  for (const key of ["id", "v"]) {
    const its = [1, 2].map((n) => ({
      claim: "c",
      source: `https://a.example/w?${key}=${n}`,
    }));
    const sides = its.map(({ source }) => ({
      says: "s",
      source: `${source}&gclid=9`,
    }));
    expect(
      sourceDoubt({
        facts: its,
        sources: { point: "p", verdict: "agree", sides },
      }),
      key,
    ).toBeNull();
  }
  expect(
    sourceDoubt({
      facts: [
        { claim: "c", source: "repo:README.md" },
        { claim: "c", source: "repo:src/a.ts" },
      ],
      sources: {
        point: "p",
        verdict: "agree",
        sides: [
          { says: "a", source: "repo:README.md" },
          { says: "a", source: "repo:src/a.ts" },
        ],
      },
    }),
  ).toBeNull();
});

test.each<[string, number[]]>([
  ["a hundred and fifty people", [150]],
  ["a thousand two hundred", [1200]],
  ["a thousand and forty", [1040]],
  ["one point five million", [1_500_000]],
  ["three point eight billion", [3_800_000_000]],
  ["one point one million", [1_100_000]],
  ["twenty point oh five percent", [20.05]],
  ["one point five", []],
  ["the twenty-first century", []],
  ["the nineteen eighties", []],
  ["in nineteen oh five", [1905]],
  ["in nineteen hundred and five", [1905]],
  ["in twenty twenty", [2020]],
  ["fifty-fifty", []],
  ["fifteen-twenty minutes", []],
  ["twenty-four seven", []],
  ["at nine eleven", []],
  ["ninety-nine point nine percent", [99.9]],
  ["two million three hundred thousand and sixteen", [2_300_016]],
  ["two hundred and fifty thousand", [250_000]],
  ["twenty and a half", []],
  ["one and a half million", []],
  ["half a million", []],
  ["hundreds of thousands", []],
  ["two thirds of thirty", [30]],
  ["at this point fifty left", [50]],
  ["between twenty and thirty", [20, 30]],
  ["fifty to sixty thousand", [60_000]],
  ["fifty or sixty of them", [50, 60]],
  ["a hundred million stars", []],
  ["of the fifty one could see", []],
  ["a nineteen-year-old", [19]],
  ["sixty, seventy, eighty", [60, 70, 80]],
])("%s", (text, values) => {
  expect(lettersIn(text).map((n) => n.value)).toEqual(values);
});

test("a fact is read for all it could mean", () => {
  const loose = (text: string) => lettersIn(text, true).map((n) => n.value);
  expect(loose("a hundred million stars")).toEqual([100_000_000]);
  expect(loose("fifty to sixty thousand")).toEqual([50, 50_000, 60_000]);
  expect(loose("fifty one people")).toEqual([51]);
});

test("numbers in letters, from thirteen on, with their value", () => {
  const values = (text: string) => lettersIn(text).map((n) => n.value);
  expect(values("Fifty-seven thousand people in nineteen sixty-two.")).toEqual([
    57_000, 1962,
  ]);
  expect(values("two hundred and fifty, three million, twenty-one")).toEqual([
    250, 3_000_000, 21,
  ]);
  expect(lettersIn("It has two hundred and more.")).toEqual([
    { value: 200, words: "two hundred" },
  ]);
  // Not a figure: a few of them, a manner of speaking, a list.
  expect(values("one or two of a hundred ways, in a million years")).toEqual(
    [],
  );
  expect(values("Three, two, one. Twelve of them.")).toEqual([]);
});
