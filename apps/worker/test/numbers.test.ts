import { describe, expect, test } from "vitest";
import { numberWords, spokenNumbers } from "../src/audio/numbers.js";

describe("numbers as a directed voice reads them (V12-21)", () => {
  test.each([
    [0, "zero"],
    [15, "fifteen"],
    [40, "forty"],
    [45, "forty-five"],
    [100, "one hundred"],
    [342, "three hundred forty-two"],
    [28_500, "twenty-eight thousand five hundred"],
    [1_000_001, "one million one"],
    [2_000_000_000, "two billion"],
  ])("%d", (n, words) => {
    expect(numberWords(n)).toBe(words);
  });

  test.each([
    ["They waited 45 hours.", "They waited forty-five hours."],
    ["15 billion miles", "fifteen billion miles"],
    [
      "1,250 people, 40% of them",
      "one thousand two hundred fifty people, forty percent of them",
    ],
    [
      "It takes 22.5 hours, 3.5% more.",
      "It takes twenty-two point five hours, three point five percent more.",
    ],
    [
      "April 18th, the 21st, the 3rd, the 20th",
      "April eighteenth, the twenty-first, the third, the twentieth",
    ],
  ])("%s", (text, spoken) => {
    expect(spokenNumbers(text)).toBe(spoken);
  });

  test.each([
    "It left Earth in 1977.",
    "It costs $1,250, or €30.",
    "Python 3.11 and v2.5, node 22.15.0",
    "3-5 days, 24/7, 16:9, 10x, 5G, 007",
  ])("another reading is possible, so it stays: %s", (text) => {
    expect(spokenNumbers(text)).toBe(text);
  });
});
