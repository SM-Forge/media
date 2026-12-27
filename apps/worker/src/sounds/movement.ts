import { cueTime, transitions } from "@media/scenes";
import { cuesOf, MOVEMENT_DB, type Storyboard } from "@media/schema";
import type { MovementKind } from "./library.js";

// The small sounds of what moves on screen follow fixed rules, not the agent
// (FR-SD-2): a scene that comes in, something that lands on its word. The
// owner on the pilot: one sound per moment, fewer of the small ones.

export interface Movement {
  atMs: number;
  kind: MovementKind;
  gainDb: number;
  hear: string;
}

/** Two sounds closer than this are heard as one muddle. */
export const APART_MS = 1_200;
/** A minute has this many movement sounds at most. */
const PER_MINUTE = 9;
/** Nothing starts in the last moments: it would be cut off. */
const END_MS = 700;

const ENTERS = {
  whip: { kind: "whip", hear: "The next shot whips in" },
  zoom: { kind: "zoom", hear: "The next shot zooms in" },
  up: { kind: "slide", hear: "The next shot slides up" },
  flash: { kind: "zoom", hear: "A flash to the next shot" },
} as const;

/** Where the movement sounds go, around the moments that have a sound already. */
export function movements(
  storyboard: Storyboard,
  taken: readonly number[],
  breaths: readonly { start: number; end: number }[] = [],
): Movement[] {
  const { scenes, captions, audio, look, sober = false } = storyboard;
  // Without a look, scenes only cut; a sober video has no effects of style.
  if (sober || !look) return [];
  const into = transitions(scenes, sober);
  const enters = scenes.flatMap((s, i): Movement[] => {
    const how = ENTERS[into[i] as keyof typeof ENTERS];
    // Its peak falls as the shot arrives, not as it starts to move.
    return how
      ? [{ atMs: s.startMs + 80, gainDb: MOVEMENT_DB.enters, ...how }]
      : [];
  });
  const lands = scenes.flatMap((s): Movement[] => {
    if (s.scene.startsWith("silence@")) return [];
    const times = cuesOf(s.props)
      .map((cue) => cueTime(captions.words, cue, s.startMs, s.endMs))
      .filter((at) => at !== null && at > 0.3)
      .map((at) => s.startMs + Math.round(at! * 1000));
    // The first thing that lands in a scene: the others are seen, not heard.
    return times.length === 0
      ? []
      : [
          {
            atMs: Math.min(...times),
            kind: "land",
            gainDb: MOVEMENT_DB.lands,
            hear: "Something lands on screen",
          },
        ];
  });
  const most = Math.round((audio.durationMs / 60_000) * PER_MINUTE);
  const kept: Movement[] = [];
  // A shot that comes in matters more than a word that lands.
  for (const m of [...spread(enters, most), ...lands]) {
    if (kept.length >= most) break;
    const free = [...taken, ...kept.map((k) => k.atMs)].every(
      (at) => Math.abs(at - m.atMs) >= APART_MS,
    );
    const nearBreath = breaths.some(
      (b) => m.atMs > b.start - APART_MS && m.atMs < b.end + APART_MS,
    );
    if (free && !nearBreath && m.atMs < audio.durationMs - END_MS) kept.push(m);
  }
  return kept.sort((a, b) => a.atMs - b.atMs);
}

/** At most `most` of them, taken evenly over the video. */
function spread<T>(all: readonly T[], most: number): T[] {
  if (all.length <= most) return [...all];
  return Array.from(
    { length: most },
    (_, i) => all[Math.floor((i * all.length) / most)]!,
  );
}

/**
 * A sound for each movement: another one each time, in an order that is the
 * video's own, so that two videos do not sound alike. The sets are small: the
 * ones of the last videos come last, a banned one never.
 */
export function pickMovements(
  moves: readonly Movement[],
  sets: Readonly<Record<MovementKind, readonly string[]>>,
  seed: string,
  {
    banned = [],
    recent = [],
  }: { banned?: readonly string[]; recent?: readonly string[] } = {},
  each = 3,
): string[][] {
  const orders = Object.fromEntries(
    Object.entries(sets).map(([kind, ids]) => {
      const order = shuffled(
        ids.filter((id) => !banned.includes(id)),
        `${seed}${kind}`,
      );
      return [
        kind,
        [
          ...order.filter((id) => !recent.includes(id)),
          ...order.filter((id) => recent.includes(id)),
        ],
      ];
    }),
  ) as Record<MovementKind, string[]>;
  const used: Partial<Record<MovementKind, number>> = {};
  return moves.map(({ kind }) => {
    const order = orders[kind];
    const n = used[kind] ?? 0;
    used[kind] = n + 1;
    return Array.from(
      { length: Math.min(each, order.length) },
      (_, k) => order[(n + k) % order.length]!,
    );
  });
}

function shuffled(ids: readonly string[], seed: string): string[] {
  let state = 2_166_136_261;
  for (const c of seed)
    state = Math.imul(state ^ c.codePointAt(0)!, 16_777_619);
  return ids
    .map((id) => {
      state = Math.imul(state ^ (state >>> 15), 2_246_822_507);
      return { id, at: state >>> 0 };
    })
    .sort((a, b) => a.at - b.at)
    .map(({ id }) => id);
}
