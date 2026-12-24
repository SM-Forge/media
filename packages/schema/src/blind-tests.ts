import { z } from "zod";
import { VoiceConfig } from "./channel.js";
import { Id, Language } from "./common.js";
import { TEST_TEXT_MAX_LENGTH } from "./voices.js";

// PRD FR-VO-9: two voices say the same sentences, and the owner votes without
// knowing which one speaks.

/** A version of a saved voice, or a library voice as it is. */
export const BlindTestEntry = z.union([
  z.strictObject({ versionId: Id }),
  z.strictObject({ libraryVoice: z.string().min(1) }),
]);
export type BlindTestEntry = z.infer<typeof BlindTestEntry>;

export const BLIND_TEST_MAX_SENTENCES = 8;
/** `POST /api/blind-tests`: one round per sentence. */
export const BlindTestCreate = z.strictObject({
  language: Language,
  entries: z.tuple([BlindTestEntry, BlindTestEntry]),
  sentences: z
    .array(z.string().trim().min(1).max(TEST_TEXT_MAX_LENGTH))
    .min(1)
    .max(BLIND_TEST_MAX_SENTENCES),
});
export type BlindTestCreate = z.infer<typeof BlindTestCreate>;

export const BlindVote = z.enum(["a", "b", "none"]);
export type BlindVote = z.infer<typeof BlindVote>;
/** `POST /api/blind-tests/:id/votes`: the rounds are voted in their order. */
export const BlindVoteCreate = z.strictObject({
  round: z.number().int().min(0),
  vote: BlindVote,
});
export type BlindVoteCreate = z.infer<typeof BlindVoteCreate>;

export const BlindTest = z.strictObject({
  id: Id,
  language: Language,
  createdAt: z.iso.datetime(),
  /** `failed`: a sound is missing, so the vote cannot go on. */
  state: z.enum(["running", "failed", "done"]),
  /** The sounds made so far, and how many it takes. */
  made: z.number().int().min(0),
  total: z.number().int().min(2),
  rounds: z.array(
    z.strictObject({
      text: z.string(),
      /** The assets of A and B; null until both are there, or once they are gone. */
      sounds: z.strictObject({ a: Id, b: Id }).nullable(),
      vote: BlindVote.nullable(),
      /** Which entry A was; null until the last vote. */
      a: z.union([z.literal(0), z.literal(1)]).nullable(),
    }),
  ),
  /** Who spoke, and how many rounds each one won; null until the last vote. */
  entries: z
    .array(
      z.strictObject({
        name: z.string(),
        voice: VoiceConfig,
        /** The saved version; null for a library voice as it is. */
        versionId: Id.nullable(),
        wins: z.number().int().min(0),
      }),
    )
    .length(2)
    .nullable(),
});
export type BlindTest = z.infer<typeof BlindTest>;
export const BlindTestList = z.array(BlindTest);
