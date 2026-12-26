import { z } from "zod";

// V12-46 (FR-RD-4): what a viewer would notice in the finished film. Only
// said, never a reason to refuse it: what a film must be is `FINAL_SPEC`.

export const FilmCheck = z.enum(["words", "picture", "text", "sound"]);
export type FilmCheck = z.infer<typeof FilmCheck>;

export const FilmFinding = z.strictObject({
  check: FilmCheck,
  atMs: z.number().int().min(0),
  /** What is wrong, in a sentence for the owner. */
  what: z.string().min(1).max(300),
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
