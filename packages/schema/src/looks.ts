import { z } from "zod";

// V12-25: a video has one look, and each scene a dark or a light side of it.
// The colours are the scene library's (packages/scenes/src/looks.ts).

export const LOOK_NAMES = ["night", "paper", "bold", "print"] as const;
export const LookName = z.enum(LOOK_NAMES);
export type LookName = z.infer<typeof LookName>;

export const Side = z.enum(["dark", "light"]);
export type Side = z.infer<typeof Side>;

/** Scenes in a row that may stay on the same side. */
export const MAX_SAME_SIDE = 3;
