import { z } from "zod";

// PRD FR-UI-7: what a new owner still has to set up, and the sample workspace.

/** `GET /api/setup`: what is really there. The sample workspace never counts. */
export const Setup = z.strictObject({
  /** A channel of the owner's own. */
  channel: z.boolean(),
  /** One of them speaks with a voice saved in Voices. */
  voice: z.boolean(),
  /** One of them has an approved avatar. */
  avatar: z.boolean(),
  /** A worker is connected now. */
  worker: z.boolean(),
  telegram: z.boolean(),
  /** A video is finished. */
  video: z.boolean(),
  /** One is marked as posted. */
  posted: z.boolean(),
  /** The sample workspace is there. */
  sample: z.boolean(),
});
export type Setup = z.infer<typeof Setup>;
