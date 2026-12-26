import { isDeepStrictEqual } from "node:util";
import { resolveScene } from "@media/scenes";
import {
  CLOSING_SOUND,
  composeStoryboard,
  type PlacedSound,
  type PreviewInput,
  type Storyboard,
} from "@media/schema";
import { closingWindow } from "./closing.js";

// V12-55: a preview made again keeps the sounds, and the owner's choices, of
// what did not change. Scenes are compared by content: their ids and places
// move when one is added. When in doubt, a sound is made anew.

/** A voice made again moves every time a little: a scene is as long as before within this, */
const SAME_LENGTH_MS = 400;
/** or within this share of it. */
const SAME_LENGTH = 0.1;
/** A scene's first words may start this much before it. */
const EARLY_MS = 80;
/** A sound this close to the start of its scene, or to a word, is on it. */
const ON_MS = 80;

export interface Kept {
  /** The agent's sounds that stay, on the new timing; the closing breath too. */
  moments: PlacedSound[];
  /** The movement sounds that may stay. One with no choices is silent. */
  movements: PlacedSound[];
  /** The ids of the scenes the agent is asked about. */
  open: string[];
  /** The breath is to be chosen anew. */
  askClosing: boolean;
}

/** The recording a sound holds in the video: none is used twice. */
export const playsOf = ({ choices, chosen }: PlacedSound): string =>
  choices[chosen ?? 0]?.sound ?? "";

const wordsOf = ({ captions }: Storyboard, i: number, all: Storyboard) =>
  captions.words.filter(
    (w) =>
      w.startMs >= all.scenes[i]!.startMs - EARLY_MS &&
      w.startMs < all.scenes[i]!.endMs - EARLY_MS,
  );

const content = (s: Storyboard, i: number) => {
  const { scene, props, side } = s.scenes[i]!;
  return { scene, props, side, said: wordsOf(s, i, s).map((w) => w.text) };
};
const lengthOf = (s: Storyboard, i: number) =>
  s.scenes[i]!.endMs - s.scenes[i]!.startMs;
const sceneAt = (s: Storyboard, ms: number) =>
  Math.max(
    0,
    s.scenes.findLastIndex((x) => x.startMs <= ms),
  );

/** For each new scene, the old one it is; undefined when it changed. */
function matched(was: Storyboard, now: Storyboard): (number | undefined)[] {
  const free = new Set(was.scenes.keys());
  let next = 0;
  return now.scenes.map((_, i) => {
    const wanted = content(now, i);
    const fits = (j: number) =>
      free.has(j) &&
      Math.abs(lengthOf(now, i) - lengthOf(was, j)) <=
        Math.max(SAME_LENGTH_MS, lengthOf(was, j) * SAME_LENGTH) &&
      isDeepStrictEqual(content(was, j), wanted);
    // The one after the last match first: two scenes may look alike.
    const j = fits(next) ? next : [...free].find(fits);
    if (j === undefined) return undefined;
    free.delete(j);
    next = j + 1;
    return j;
  });
}

/** Where a time of an old scene is in the new one: with its word, else with its start. */
function retimed(
  atMs: number,
  was: Storyboard,
  j: number,
  now: Storyboard,
  i: number,
): number {
  const from = was.scenes[j]!.startMs;
  const to = now.scenes[i]!.startMs;
  if (atMs - from > ON_MS) {
    const old = wordsOf(was, j, was);
    const k = old.findIndex((w) => Math.abs(w.startMs - atMs) <= ON_MS);
    if (k >= 0)
      return wordsOf(now, i, now)[k]!.startMs + atMs - old[k]!.startMs;
  }
  return to + atMs - from;
}

/**
 * The sounds of the last preview that stay in this one; undefined when
 * everything is placed anew.
 */
export function keptSounds(
  input: PreviewInput,
  now: Storyboard,
): Kept | undefined {
  const { before } = input;
  if (!before) return undefined;
  const composed = composeStoryboard(
    before.plan,
    before.script,
    before.voice,
    resolveScene,
  );
  const was = composed.storyboard;
  // What cannot be compared, or is held to other limits now.
  if (composed.issues.length > 0 || was.sober !== now.sober) return undefined;
  const commented = new Set(before.commented.map((ms) => sceneAt(was, ms)));
  const same = matched(was, now).map((j) =>
    j === undefined || commented.has(j) ? undefined : j,
  );
  const gone = new Set(before.gone);
  const banned = new Set(input.banned);
  const reopened = new Set<number>();

  /** Without what may not be heard again; undefined when what played is that. */
  const usable = (s: PlacedSound): PlacedSound | undefined => {
    const playing = s.chosen === null ? null : s.choices[s.chosen]!;
    const choices = s.choices.filter(
      (c) => !banned.has(c.sound) && !gone.has(c.assetId),
    );
    if (playing && !choices.includes(playing)) return undefined;
    return { ...s, choices, chosen: playing && choices.indexOf(playing) };
  };

  const moments: PlacedSound[] = [];
  const movements: PlacedSound[] = [];
  for (const sound of before.sounds) {
    if (sound.id === CLOSING_SOUND) continue;
    const j = sceneAt(was, sound.atMs);
    const i = same.indexOf(j);
    if (i < 0) continue;
    const atMs = Math.max(0, retimed(sound.atMs, was, j, now, i));
    if (atMs > now.audio.durationMs - 300) continue;
    const kept = usable(sound);
    if (sound.by === "movement") {
      // A shot that comes in depends on the one before it.
      const enters = sound.atMs - was.scenes[j]!.startMs <= 100;
      if (enters && (i === 0 ? j !== 0 : same[i - 1] !== j - 1)) continue;
      if (kept) movements.push({ ...kept, atMs });
    } else if (!kept) reopened.add(i);
    // Silenced, and nothing left to swap to: it goes, and nothing takes its place.
    else if (kept.choices.length > 0) moments.push({ ...kept, atMs });
  }

  // The breath stays when the scene it starts in, all after it, and the pause stay.
  const closing = closingWindow(input);
  const old = closingWindow(before);
  let unchanged = false;
  if (closing && old) {
    const i = sceneAt(now, closing.before);
    const j = sceneAt(was, old.before);
    unchanged =
      now.scenes.length - i === was.scenes.length - j &&
      now.scenes.slice(i).every((_, k) => same[i + k] === j + k) &&
      Math.abs(closing.end - closing.start - (old.end - old.start)) <= 300 &&
      Math.abs(closing.ending - closing.before - (old.ending - old.before)) <=
        200;
  }
  let askClosing = closing !== undefined && !unchanged;
  const breath = before.sounds.find((s) => s.id === CLOSING_SOUND);
  if (closing && unchanged && breath) {
    const kept = usable(breath);
    if (!kept) askClosing = true;
    else if (kept.choices.length > 0)
      moments.push({ ...kept, atMs: closing.start });
  }

  return {
    moments: moments.sort((a, b) => a.atMs - b.atMs),
    movements,
    open: now.scenes.flatMap((s, i) =>
      same[i] === undefined || reopened.has(i) ? [s.id] : [],
    ),
    askClosing,
  };
}
