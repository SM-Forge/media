import type { PlacedSound } from "@media/schema";

// Which recording each sound of a preview plays (FR-SD-4): what the owner
// picked, else what the worker chose, and never one that is out.

/** By sound: the choice the owner picked, or null for silence. */
export type Picks = Readonly<Record<string, number | null>>;

export function playingSounds(
  sounds: readonly PlacedSound[],
  picks: Picks,
  out: ReadonlySet<string>,
): PlacedSound[] {
  return sounds.map((s) => {
    const wanted = Object.hasOwn(picks, s.id) ? picks[s.id]! : s.chosen;
    if (wanted === null || !out.has(s.choices[wanted]!.sound))
      return { ...s, chosen: wanted };
    const next = s.choices.findIndex((c) => !out.has(c.sound));
    return { ...s, chosen: next === -1 ? null : next };
  });
}

/** The owner's picks once these sounds are all silenced, or all heard again. */
export function pickAll(
  picks: Picks,
  sounds: readonly PlacedSound[],
  heard: boolean,
): Picks {
  return {
    ...picks,
    ...Object.fromEntries(
      sounds.map((s) => [s.id, heard ? (s.chosen ?? 0) : null]),
    ),
  };
}
