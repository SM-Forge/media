import { describe, expect, test } from "vitest";
import { outOfSilences } from "../src/index.js";

// V12-35, FR-VO-5: whisper stretches words into the pause after a phrase; the
// silences measured in the take say where they really end.

/** `Boston.@2050-2780` */
const words = (...list: string[]) =>
  list.map((w) => {
    const [, text, start, end] = /^(.+)@(\d+)-(\d+)$/.exec(w)!;
    return {
      text: text!,
      startMs: Number(start),
      endMs: Number(end),
      highlight: false,
    };
  });
const shown = (list: ReturnType<typeof words>) =>
  list.map((w) => `${w.text}@${w.startMs}-${w.endMs}`);
const silence = (startMs: number, endMs: number) => ({ startMs, endMs });

describe("words are never timed inside a silence (FR-VO-5)", () => {
  test("a last word that only runs over ends where the silence starts", () => {
    expect(
      shown(
        outOfSilences(words("Boston.@2050-2780", "At@2780-2910"), [
          silence(2414, 2717),
        ]),
      ),
    ).toEqual(["Boston.@2050-2414", "At@2780-2910"]);
  });

  test("a phrase heard too late is said before the silence, not in it", () => {
    // Measured on a real take: "leaks." was shown 1.3 s late.
    const heard = words(
      ...["was@32590-32960", "meant@32960-33580", "to@33580-33810"],
      ...["hide@33810-34310", "the@34310-34680", "leaks.@34680-35700"],
      "Long@35700-36010",
    );
    const timed = outOfSilences(heard, [silence(33407, 35664)]);
    expect(timed.at(-2)).toMatchObject({ text: "leaks.", endMs: 33407 });
    expect(timed.at(-1)).toMatchObject({ text: "Long", startMs: 35700 });
    timed.forEach((w, i) => {
      expect(w.endMs).toBeGreaterThan(w.startMs);
      if (i > 0) expect(w.startMs).toBeGreaterThanOrEqual(timed[i - 1]!.endMs);
    });
  });

  test("a word heard too early waits for the end of the silence", () => {
    expect(
      shown(
        outOfSilences(
          words("back.@1000-1500", "They@1600-2300", "could@2300-2500"),
          [silence(1500, 2100)],
        ),
      ),
    ).toEqual(["back.@1000-1500", "They@2100-2300", "could@2300-2500"]);
    // A sentence of one word belongs after the pause it is heard at the end of.
    expect(
      shown(
        outOfSilences(words("back.@1000-1700", "Never.@2000-2400"), [
          silence(1500, 2100),
        ]),
      ),
    ).toEqual(["back.@1000-1500", "Never.@2100-2400"]);
  });

  test("the pause is after the sentence, not after the comma that follows (V12-43)", () => {
    // A real take: "Okay," was shown before the pause, 1.4 s too early.
    const timed = outOfSilences(
      words(
        ...["wanted@53060-53500", "somebody@53500-54100", "there.@54100-54680"],
        ...["Okay,@54680-55370", "be@55370-55600"],
      ),
      [silence(53843, 55244)],
    );
    expect(timed[2]).toMatchObject({ text: "there.", endMs: 53843 });
    expect(shown(timed.slice(3))).toEqual([
      "Okay,@55244-55370",
      "be@55370-55600",
    ]);
  });

  test("a short opening said before the pause stays before it", () => {
    expect(
      shown(
        outOfSilences(
          words("back.@1000-1500", "Then,@1520-2600", "days@2650-2900"),
          [silence(1480, 1490), silence(1800, 2640)],
        ),
      ),
    ).toEqual(["back.@1000-1500", "Then,@1520-1800", "days@2650-2900"]);
  });

  test("every word heard in the silence gets its time after it", () => {
    const timed = outOfSilences(
      words(
        ...["sense.@55170-55820", "So,@55830-56480", "what@56480-57140"],
        ...["about@57140-57970", "you?@57970-58980"],
      ),
      [silence(55819, 57225)],
    );
    expect(timed[1]).toMatchObject({ text: "So,", startMs: 57225 });
    timed.forEach((w) => expect(w.endMs).toBeGreaterThan(w.startMs));
    expect(timed[3]!.endMs).toBe(57970);
  });

  test("a pause in the middle of a phrase", () => {
    expect(
      shown(
        outOfSilences(words("one@1000-1700", "chip@2050-2400"), [
          silence(1400, 2000),
        ]),
      ),
    ).toEqual(["one@1000-1400", "chip@2050-2400"]);
  });

  test("short breaths, and silences without a word, change nothing", () => {
    const heard = words("one@0-900", "two@900-1500");
    expect(
      outOfSilences(heard, [silence(800, 1000), silence(1600, 2400)]),
    ).toEqual(heard);
  });

  test("a phrase never goes back over the silence before it", () => {
    const timed = outOfSilences(
      words("Yes.@0-600", "Indeed.@1000-1900", "So@2300-2500"),
      [silence(500, 1000), silence(1050, 2200)],
    );
    expect(shown(timed)).toEqual([
      "Yes.@0-500",
      "Indeed.@1000-1050",
      "So@2300-2500",
    ]);
  });
});
