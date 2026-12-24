import { randomInt } from "node:crypto";
import {
  libraryVoice,
  sameVoice,
  type BlindTest,
  type BlindTestCreate,
  type BlindTestEntry,
  type BlindVoteCreate,
  type Language,
  type VoiceConfig,
} from "@media/schema";
import { desc, eq, inArray } from "drizzle-orm";
import { recordEvent } from "../activity/events.js";
import type { Db } from "../db/client.js";
import { blindTest, voice, voiceTake, voiceVersion } from "../db/schema.js";
import { ConflictError, NotFoundError, RejectedError } from "../errors.js";
import type { VoiceService } from "./service.js";

type Row = typeof blindTest.$inferSelect;
type Take = Pick<
  typeof voiceTake.$inferSelect,
  "id" | "blindTestId" | "round" | "entry" | "status" | "audioAssetId"
>;
/** The tests the page lists. */
const TEST_LIMIT = 50;

/** How many rounds each entry won. */
const winsOf = ({ rounds }: Row): [number, number] => {
  const wins: [number, number] = [0, 0];
  for (const { vote, a } of rounds)
    if (vote === "a" || vote === "b")
      wins[vote === "a" ? a : a === 0 ? 1 : 0] += 1;
  return wins;
};

/** What the page may know: nothing says who speaks until the last vote. */
function toBlindTest(row: Row, takes: readonly Take[]): BlindTest {
  const own = takes.filter((t) => t.blindTestId === row.id);
  const done = row.finishedAt !== null;
  const wins = winsOf(row);
  const soundOf = (round: number, entry: number) =>
    own.find((t) => t.round === round && t.entry === entry);
  const lost = row.rounds.some(
    ({ vote }, round) =>
      vote === null &&
      [0, 1].some((entry) => {
        const take = soundOf(round, entry);
        return !take || take.status === "failed";
      }),
  );
  return {
    id: row.id,
    language: row.language,
    createdAt: row.createdAt.toISOString(),
    state: done ? "done" : lost ? "failed" : "running",
    made: own.filter((t) => t.status === "done").length,
    total: row.rounds.length * 2,
    rounds: row.rounds.map(({ text, vote, a }, round) => {
      const first = soundOf(round, a)?.audioAssetId;
      const second = soundOf(round, 1 - a)?.audioAssetId;
      return {
        text,
        vote,
        sounds: first && second ? { a: first, b: second } : null,
        a: done ? a : null,
      };
    }),
    entries: done
      ? row.entries.map((e, i) => ({ ...e, wins: wins[i as 0 | 1] }))
      : null,
  };
}

/**
 * The blind listening test (PRD FR-VO-9). Only the server knows which voice
 * is A and which is B; it draws that again for every round, and says it once
 * the last vote is in.
 */
export class BlindTestService {
  constructor(
    private readonly db: Db,
    private readonly voices: VoiceService,
  ) {}

  /** The newest first. */
  async list(): Promise<BlindTest[]> {
    const rows = await this.db
      .select()
      .from(blindTest)
      .orderBy(desc(blindTest.createdAt), desc(blindTest.id))
      .limit(TEST_LIMIT);
    const takes = await this.takesOf(rows.map((r) => r.id));
    return rows.map((r) => toBlindTest(r, takes));
  }

  async get(id: string): Promise<BlindTest> {
    const [row] = await this.db
      .select()
      .from(blindTest)
      .where(eq(blindTest.id, id));
    if (!row) throw new NotFoundError(`unknown blind test ${id}`);
    return toBlindTest(row, await this.takesOf([id]));
  }

  /** Draws the order and asks the worker for every sound, round by round. */
  async create({
    language,
    entries,
    sentences,
  }: BlindTestCreate): Promise<BlindTest> {
    const first = await this.resolve(entries[0], language);
    const second = await this.resolve(entries[1], language);
    if (sameVoice(first.voice, second.voice, language))
      throw new RejectedError("the two voices are the same");
    // One pace for both: a faster voice would give itself away.
    const pace = await this.voices.paceOf(first.voiceId ?? second.voiceId);
    const pair = [first, second];
    const [row] = await this.db
      .insert(blindTest)
      .values({
        language,
        entries: pair.map(({ name, voice, versionId }) => ({
          name,
          voice,
          versionId,
        })),
        rounds: sentences.map((text) => ({
          text,
          vote: null,
          a: randomInt(2) as 0 | 1,
        })),
      })
      .returning();
    const { id } = row!;
    try {
      for (const [round, text] of sentences.entries())
        for (const [entry, { voice, voiceId }] of pair.entries())
          await this.voices.startTake(
            { language, text, voice, voiceId },
            { blindTestId: id, round, entry, pace },
          );
    } catch (error) {
      await this.remove(id);
      throw error;
    }
    return this.get(id);
  }

  /** The rounds are voted in their order; the last vote ends the test. */
  async vote(id: string, { round, vote }: BlindVoteCreate): Promise<BlindTest> {
    await this.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(blindTest)
        .where(eq(blindTest.id, id))
        .for("update");
      if (!row) throw new NotFoundError(`unknown blind test ${id}`);
      const next = row.rounds.findIndex((r) => r.vote === null);
      if (round !== next)
        throw new ConflictError(
          next < 0 ? "the test is over" : `the next vote is for round ${next}`,
        );
      const heard = toBlindTest(row, await this.takesOf([id])).rounds[round]!;
      if (!heard.sounds)
        throw new ConflictError("this round has no sounds to compare yet");
      const rounds = row.rounds.map((r, i) =>
        i === round ? { ...r, vote } : r,
      );
      const last = round === rounds.length - 1;
      await tx
        .update(blindTest)
        .set({ rounds, ...(last ? { finishedAt: new Date() } : {}) })
        .where(eq(blindTest.id, id));
      if (!last) return;
      const [x, y] = winsOf({ ...row, rounds });
      const winner = x === y ? undefined : row.entries[x > y ? 0 : 1]!.name;
      await recordEvent(tx, {
        type: "voice_test_done",
        actor: "owner",
        data: winner === undefined ? {} : { name: winner },
      });
    });
    return this.get(id);
  }

  /** Deletes a test with its sounds; what the worker has not made is stopped. */
  async remove(id: string): Promise<void> {
    for (const take of await this.takesOf([id]))
      await this.voices.removeTake(take.id);
    const rows = await this.db
      .delete(blindTest)
      .where(eq(blindTest.id, id))
      .returning({ id: blindTest.id });
    if (rows.length === 0) throw new NotFoundError(`unknown blind test ${id}`);
  }

  private async takesOf(ids: string[]): Promise<Take[]> {
    return this.db
      .select({
        id: voiceTake.id,
        blindTestId: voiceTake.blindTestId,
        round: voiceTake.round,
        entry: voiceTake.entry,
        status: voiceTake.status,
        audioAssetId: voiceTake.audioAssetId,
      })
      .from(voiceTake)
      .where(inArray(voiceTake.blindTestId, ids));
  }

  private async resolve(
    entry: BlindTestEntry,
    language: Language,
  ): Promise<{
    name: string;
    voice: VoiceConfig;
    versionId: string | null;
    voiceId: string | null;
  }> {
    if ("libraryVoice" in entry) {
      const known = libraryVoice(entry.libraryVoice);
      if (known?.language !== language)
        throw new RejectedError(
          `${entry.libraryVoice} is not a library voice in ${language}`,
        );
      return {
        name: known.name,
        voice: { source: "library", engine: "kokoro", voice: known.id },
        versionId: null,
        voiceId: null,
      };
    }
    const [saved] = await this.db
      .select({ v: voiceVersion, name: voice.name, language: voice.language })
      .from(voiceVersion)
      .innerJoin(voice, eq(voice.id, voiceVersion.voiceId))
      .where(eq(voiceVersion.id, entry.versionId));
    if (saved?.language !== language)
      throw new RejectedError(
        `${entry.versionId} is not a saved voice in ${language}`,
      );
    return {
      name: `${saved.name} v${saved.v.version}`,
      voice: saved.v.config,
      versionId: saved.v.id,
      voiceId: saved.v.voiceId,
    };
  }
}
