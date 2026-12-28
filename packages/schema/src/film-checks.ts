import { z } from "zod";
import type { StepKind } from "./common.js";
import { stepsBefore } from "./step-order.js";

// V12-46 (FR-RD-4): what a viewer would notice in the finished film, and
// V14-7 (ADR-M26): when a film is broken, and what of the rest is a fault.

export const FilmCheck = z.enum(["words", "picture", "text", "sound"]);
export type FilmCheck = z.infer<typeof FilmCheck>;

/** The steps that can put a fault in a film: made again, they can take it out. */
export const FilmRedo = z.enum(["storyboard", "voice", "preview", "final"]);
export type FilmRedo = z.infer<typeof FilmRedo>;

export const FilmFinding = z.strictObject({
  check: FilmCheck,
  atMs: z.number().int().min(0),
  /** What is wrong, in a sentence for the owner. */
  what: z.string().min(1).max(300),
  /** A fault, and the step that caused it. Absent: only a remark, as in every film from before V14-7. */
  redo: FilmRedo.optional(),
});
export type FilmFinding = z.infer<typeof FilmFinding>;

/** A check with more than this to say has a cause that the first ones show. */
export const MAX_FINDINGS = 12;

export const FilmChecks = z.strictObject({
  /** The checks that ran; one that could not is not here. */
  ran: z.array(FilmCheck),
  /** In the order of the film. */
  findings: z.array(FilmFinding).max(MAX_FINDINGS * FilmCheck.options.length),
});
export type FilmChecks = z.infer<typeof FilmChecks>;

/** What makes a film broken: it is never posted, in no mode, and no yes gets past it. */
export const FILM_BREAKS = {
  unreadable: "The file cannot be read to its end.",
  black: "The picture is black.",
  silent: "There is no sound while the voice speaks.",
  cut_off: "It stops too early.",
  length: "It has the wrong length.",
  missing_scene: "A scene is missing.",
} as const;
export const BrokenFilm = z.enum(
  Object.keys(FILM_BREAKS) as [keyof typeof FILM_BREAKS],
);
export type BrokenFilm = z.infer<typeof BrokenFilm>;

export const FilmBreak = z.strictObject({
  what: BrokenFilm,
  /** Where it begins; 0 for what is wrong with the whole file. */
  atMs: z.number().int().min(0),
});
export type FilmBreak = z.infer<typeof FilmBreak>;

/** What a final says of itself. */
export interface CheckedFilm {
  /** Absent: a film from before V14-7, which was not measured. It is not taken for broken. */
  broken?: readonly FilmBreak[] | undefined;
  checks?: FilmChecks | undefined;
}

export const isBroken = (film: CheckedFilm | undefined): boolean =>
  (film?.broken?.length ?? 0) > 0;

export interface FilmFaults {
  /** The steps to make again, in the order of the pipeline. Never empty. */
  redo: FilmRedo[];
  found: { atMs: number; what: string; redo: FilmRedo }[];
}

/**
 * What is wrong enough to act on, or null. A broken film is drawn again, and
 * nothing else that was found in it counts. A step that follows another one
 * of the list is left out: it is made again anyway when what it uses changes.
 */
export function filmFaults(film: CheckedFilm): FilmFaults | null {
  if (film.broken?.length)
    return {
      redo: ["final"],
      found: film.broken.map(({ what, atMs }) => ({
        atMs,
        what: FILM_BREAKS[what],
        redo: "final",
      })),
    };
  const found = (film.checks?.findings ?? []).filter((f) => f.redo);
  if (found.length === 0) return null;
  const causes = new Set<StepKind>(found.map((f) => f.redo!));
  return {
    redo: FilmRedo.options.filter(
      (kind) =>
        causes.has(kind) && !stepsBefore(kind).some((k) => causes.has(k)),
    ),
    found: found.map(({ atMs, what, redo }) => ({ atMs, what, redo: redo! })),
  };
}
