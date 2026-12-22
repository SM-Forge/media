import { z } from "zod";

/** A non-empty string of at most `max` characters (props travel through agents). */
export const text = (max: number) => z.string().min(1).max(max);
