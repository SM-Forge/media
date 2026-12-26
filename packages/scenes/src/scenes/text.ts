import { z } from "zod";
import type { Written } from "../scene.js";

/** A non-empty string of at most `max` characters (props travel through agents). */
export const text = (max: number) => z.string().min(1).max(max);

/** What the parts of a scene write, each once its word is spoken; the first is there as the scene opens. */
export const inTurn = (
  parts: readonly { text: string; on: string | null }[],
): Written[] =>
  parts.map(({ text, on }, i) => ({ text, on: i === 0 ? null : on }));
