import type { PlacedSound, SoundChoice } from "@media/schema";

/** A recording cut for a preview. */
export const soundChoice = (
  sound: string,
  over: Partial<SoundChoice> = {},
): SoundChoice => ({
  sound,
  title: `Title of ${sound}`,
  collection: "A set",
  source: "Sonniss GDC",
  licence: "Sonniss-GDC",
  credit: null,
  page: null,
  assetId: "6f1c1b7e-0000-4000-8000-0000000000e1",
  durationMs: 900,
  leadMs: 50,
  ...over,
});

/** A sound of a preview, with these recordings to choose from. */
export const placedSound = (
  id: string,
  sounds: readonly (string | SoundChoice)[],
  over: Partial<PlacedSound> = {},
): PlacedSound => ({
  id,
  by: "moment",
  atMs: 4_000,
  hear: "a door shuts",
  why: "",
  gainDb: -8,
  choices: sounds.map((s) => (typeof s === "string" ? soundChoice(s) : s)),
  chosen: 0,
  ...over,
});
