import { describe, expect, test } from "vitest";
import {
  fromDb,
  levelOver,
  heardSounds,
  PlacedSound,
  PreviewOutput,
  SOUND_LEVELS,
  soundCredits,
  SoundId,
  spokenSpans,
  underVoice,
  type SoundChoice,
} from "../src/index.js";
import { uuid } from "./fixtures.js";

// V12-31 (FR-SD-1…3): the preview and the final film read the same sounds.
const choice = (n: number, over: Partial<SoundChoice> = {}): SoundChoice => ({
  sound: `sonniss-${n}`,
  title: "Door, heavy",
  collection: "Doors",
  source: "Sonniss GDC",
  licence: "Sonniss-GDC",
  credit: null,
  page: null,
  assetId: uuid(n),
  durationMs: 900,
  leadMs: 50,
  ...over,
});
const placed = (over: Partial<PlacedSound> = {}): PlacedSound => ({
  id: "m1",
  by: "moment",
  atMs: 4_000,
  hear: "a heavy door shuts",
  why: "",
  gainDb: -8,
  choices: [choice(1), choice(2, { leadMs: 200 })],
  chosen: 0,
  ...over,
});

describe("the sounds of a preview", () => {
  test("a sound's id names its source, and never a path", () => {
    expect(SoundId.safeParse("sonniss-01ab").success).toBe(true);
    for (const wrong of ["sonniss", "../a-b", "Sonniss-1", "a-b/c", "a-b.wav"])
      expect(SoundId.safeParse(wrong).success).toBe(false);
  });

  test("only a sound that plays under CC BY has its maker named, once (FR-SD-5)", () => {
    const by = { credit: "Ann Foley", licence: "CC-BY-4.0" };
    const ann = placed({ choices: [choice(1, by)] });
    expect(
      soundCredits([
        ann,
        placed({ ...ann, id: "m2" }),
        placed({ ...ann, id: "m3", chosen: null }),
        placed({ choices: [choice(2, { ...by, licence: "public-domain" })] }),
        placed(),
      ]),
    ).toEqual(["Sound: “Door, heavy”, Ann Foley, CC BY 4.0"]);
    expect(soundCredits(undefined)).toEqual([]);
  });

  test("the chosen one is one of the choices, or silence", () => {
    expect(PlacedSound.safeParse(placed({ chosen: 1 })).success).toBe(true);
    expect(PlacedSound.safeParse(placed({ chosen: null })).success).toBe(true);
    expect(PlacedSound.safeParse(placed({ chosen: 2 })).success).toBe(false);
    // Files are at the reference level: a gain only turns them down.
    expect(PlacedSound.safeParse(placed({ gainDb: 3 })).success).toBe(false);
  });

  test("a preview from before the sounds still reads", () => {
    const old = { storyboardStepVersion: 1, voiceStepVersion: 2 };
    expect(PreviewOutput.parse(old)).toEqual(old);
    expect(heardSounds(PreviewOutput.parse(old).sounds)).toEqual([]);
  });

  test("what plays: each attack on its moment, in order, silence left out", () => {
    expect(
      heardSounds([
        placed({ id: "m2", atMs: 9_000, chosen: 1 }),
        placed({ id: "m3", chosen: null }),
        placed({ atMs: 20 }),
      ]),
    ).toEqual([
      { assetId: uuid(1), startMs: -30, durationMs: 900, gainDb: -8 },
      { assetId: uuid(2), startMs: 8_800, durationMs: 900, gainDb: -8 },
    ]);
  });
});

describe("under the voice (FR-SD-3)", () => {
  const said = (...times: [number, number][]) =>
    spokenSpans(times.map(([startMs, endMs]) => ({ startMs, endMs })));

  test("a breath is still the voice; a pause is not", () => {
    expect(said([0, 300], [550, 900], [1_400, 1_600])).toEqual([
      { startMs: 0, endMs: 900 },
      { startMs: 1_400, endMs: 1_600 },
    ]);
  });

  test("the effects step back while it speaks, and return without a jump", () => {
    const spans = said([1_000, 2_000]);
    expect(underVoice(spans, 1_500)).toBeCloseTo(0.58);
    expect(underVoice(spans, 2_045)).toBeCloseTo(0.79);
    expect(underVoice(spans, 2_500)).toBe(1);
    expect(underVoice([], 1_500)).toBe(1);
  });

  // V12-39: the owner on a team that claps while the voice still speaks.
  test("a sound that goes on stays low until the voice stops, then comes up", () => {
    const words = [
      { startMs: 1_000, endMs: 2_000 },
      { startMs: 2_600, endMs: 4_000 },
      { startMs: 7_000, endMs: 8_000 },
    ];
    const level = levelOver(words);
    const crowd = { gainDb: SOUND_LEVELS.strong, goesOn: true };
    // As low as an ordinary sound, though it is a strong one.
    const low = fromDb(SOUND_LEVELS.normal) * 0.58;
    expect(level(crowd, 1_500)).toBeCloseTo(low);
    // Not between two sentences: it would pump.
    expect(level(crowd, 2_300)).toBeCloseTo(low);
    const rising = [4_050, 4_150, 4_250, 4_350].map((ms) => level(crowd, ms));
    expect(rising).toEqual(rising.toSorted((a, b) => a - b));
    expect(rising[0]).toBeLessThan(low * 1.5);
    expect(level(crowd, 5_500)).toBeCloseTo(fromDb(SOUND_LEVELS.strong));
    expect(level(crowd, 7_500)).toBeCloseTo(low);
  });

  test("a hit, and a quiet sound that goes on, are as loud as before", () => {
    const level = levelOver([{ startMs: 1_000, endMs: 2_000 }]);
    expect(level({ gainDb: -4 }, 1_500)).toBeCloseTo(fromDb(-4) * 0.58);
    expect(level({ gainDb: -14, goesOn: true }, 1_500)).toBeCloseTo(
      fromDb(-14) * 0.58,
    );
    expect(level({ gainDb: -14, goesOn: true }, 3_000)).toBeCloseTo(
      fromDb(-14),
    );
  });

  test("the film is told which sounds go on", () => {
    const [door, crowd] = heardSounds([
      placed(),
      placed({ id: "m2", atMs: 9_000, goesOn: true }),
    ]);
    expect(door).not.toHaveProperty("goesOn");
    expect(crowd).toMatchObject({ goesOn: true });
  });

  test("decibels as a factor", () => {
    expect(fromDb(0)).toBe(1);
    expect(fromDb(-20)).toBeCloseTo(0.1);
  });
});
