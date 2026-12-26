import {
  commentLine,
  PreviewInput,
  PreviewOutput,
  SoundMemory,
  type LibraryItemInput,
  type PlacedSound,
  type PreviewBefore,
  type SoundAbout,
} from "@media/schema";
import {
  and,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
} from "drizzle-orm";
import { recordEvent } from "../activity/events.js";
import type { Db } from "../db/client.js";
import { asset, event, libraryItem, step, videoComment } from "../db/schema.js";
import { licenceProblem } from "../domain/index.js";
import { ConflictError, RejectedError } from "../errors.js";
import type { InputContext } from "./inputs.js";
import { KEPT_FILES_LAST_MS, type StepRow, type Tx } from "./steps.js";

// What the owner's choices teach the Studio about sounds (FR-SD-4): one
// global library item of the kind `sfx` per recording, whose key is its id.
// The recordings themselves stay in the worker's library.

/** The approved sounds an agent is told about, the last ones first. */
const KEPT = 200;
const HEARD_AS = 5;

const isSound = (key: string) =>
  and(
    eq(libraryItem.scope, "global"),
    eq(libraryItem.kind, "sfx"),
    eq(libraryItem.key, key),
  );

/** The library item of a recording. */
const itemOf = (
  { sound, licence, source, ...about }: SoundAbout,
  heardAs: string[],
  banned: boolean,
): LibraryItemInput => ({
  scope: "global",
  channelId: null,
  kind: "sfx",
  key: sound,
  version: 1,
  meta: {
    title: about.title,
    collection: about.collection,
    credit: about.credit,
    page: about.page,
    heardAs,
    banned,
  } satisfies SoundMemory,
  assetId: null,
  licence,
  source,
});

/** The recording a sound plays; undefined when it is silent. */
const playing = ({ choices, chosen }: PlacedSound) =>
  chosen === null ? undefined : choices[chosen];

/** Once the owner approves the finished video, its sounds join the library, with what they were heard as. */
export async function keepSounds(
  tx: Tx,
  video: { id: string; channelId: string; title: string },
  approved: InputContext["approved"],
): Promise<void> {
  const sounds =
    PreviewOutput.safeParse(approved.preview?.output).data?.sounds ?? [];
  let added = 0;
  // Always in the same order: two videos that share sounds lock them alike.
  const heardIn = sounds
    .flatMap((placed) => {
      const heard = playing(placed);
      return heard ? [{ placed, heard }] : [];
    })
    .sort((a, b) => a.heard.sound.localeCompare(b.heard.sound));
  for (const { placed, heard } of heardIn) {
    if (licenceProblem("sfx", heard.licence)) continue;
    // A movement's sound was not asked for in words.
    const hear = placed.by === "moment" ? [placed.hear] : [];
    // Another video may be adding the same one now: this waits for it, then reads it.
    const { rowCount } = await tx
      .insert(libraryItem)
      .values(itemOf(heard, hear, false))
      .onConflictDoNothing();
    if (rowCount) {
      added += 1;
      continue;
    }
    const [row] = await tx
      .select({ id: libraryItem.id, meta: libraryItem.meta })
      .from(libraryItem)
      .where(isSound(heard.sound))
      .for("update");
    if (!row) continue; // The owner took it out at this very moment.
    const known = SoundMemory.safeParse(row.meta).data;
    // The owner's own item, or approved before with these words.
    if (!known || hear.every((h) => known.heardAs.includes(h))) continue;
    const heardAs = [...hear, ...known.heardAs].slice(0, HEARD_AS);
    await tx
      .update(libraryItem)
      .set({ meta: { ...known, heardAs } })
      .where(eq(libraryItem.id, row.id));
  }
  if (added > 0)
    await recordEvent(tx, {
      type: "library_item_added",
      actor: "system",
      channelId: video.channelId,
      data: { name: `${added} ${added === 1 ? "sound" : "sounds"}` },
    });
}

/** The owner never wants to hear this recording again, or takes that back. */
export async function banSound(
  db: Db,
  about: SoundAbout,
  banned: boolean,
): Promise<void> {
  const problem = licenceProblem("sfx", about.licence);
  if (problem) throw new RejectedError(problem);
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: libraryItem.id, meta: libraryItem.meta })
      .from(libraryItem)
      .where(isSound(about.sound))
      .for("update");
    const known = SoundMemory.safeParse(row?.meta).data;
    if (row && !known)
      throw new ConflictError(
        `the library has another item with the key ${about.sound}`,
      );
    if ((known?.banned ?? false) === banned) return;
    if (!row) await tx.insert(libraryItem).values(itemOf(about, [], true));
    else if (!banned && known!.heardAs.length === 0)
      await tx.delete(libraryItem).where(eq(libraryItem.id, row.id));
    else
      await tx
        .update(libraryItem)
        .set({ meta: { ...known, banned } })
        .where(eq(libraryItem.id, row.id));
    await recordEvent(tx, {
      type: banned ? "sound_banned" : "sound_unbanned",
      actor: "owner",
      data: { name: about.title },
    });
  });
}

/** What a preview must know when it starts: the bans, the approved sounds, and what the channel's last videos played. */
export async function soundMemory(
  tx: Tx,
  lastPreviews: readonly unknown[],
): Promise<Pick<PreviewInput, "banned" | "kept" | "recent">> {
  const rows = await tx
    .select({ key: libraryItem.key, meta: libraryItem.meta })
    .from(libraryItem)
    .where(and(eq(libraryItem.scope, "global"), eq(libraryItem.kind, "sfx")))
    .orderBy(desc(libraryItem.createdAt));
  const known = rows.flatMap(({ key, meta }) => {
    const memory = SoundMemory.safeParse(meta).data;
    return memory ? [{ sound: key, ...memory }] : [];
  });
  const recent = lastPreviews.flatMap(
    (output) =>
      PreviewOutput.safeParse(output).data?.sounds?.flatMap(
        (s) => playing(s)?.sound ?? [],
      ) ?? [],
  );
  return {
    banned: known.filter((s) => s.banned).map((s) => s.sound),
    kept: known
      .filter((s) => !s.banned && s.heardAs.length > 0)
      .slice(0, KEPT)
      .map((s) => ({ sound: s.sound, heardAs: s.heardAs.join("; ") })),
    recent: [...new Set(recent)],
  };
}

/** An edit of a preview only says which of its recordings plays: anything else would not be in the store. */
export function samePreview(before: unknown, after: unknown): boolean {
  const bare = (output: unknown) => {
    const { sounds, ...rest } = PreviewOutput.parse(output);
    return JSON.stringify([rest, sounds?.map((s) => ({ ...s, chosen: null }))]);
  };
  return bare(before) === bare(after);
}

/**
 * V12-55: the sounds of the last preview that has some, with what it was
 * composed of, so that the worker keeps those of what did not change. None
 * when the owner asked for this version: then everything is placed anew.
 */
export async function soundsBefore(
  tx: Tx,
  row: StepRow,
): Promise<PreviewBefore | undefined> {
  const [asked] = await tx
    .select({ id: event.id })
    .from(event)
    .where(
      and(
        eq(event.type, "step_regenerated"),
        eq(event.videoId, row.videoId),
        eq(event.stepKind, "preview"),
        eq(event.stepVersion, row.version),
      ),
    )
    .limit(1);
  if (asked) return undefined;
  const made = await tx
    .select({
      input: step.input,
      output: step.output,
      createdAt: step.createdAt,
    })
    .from(step)
    .where(
      and(
        eq(step.videoId, row.videoId),
        eq(step.kind, "preview"),
        lt(step.version, row.version),
        isNotNull(step.output),
      ),
    )
    .orderBy(desc(step.version));
  const last = made.find((m) => PreviewOutput.safeParse(m.output).data?.sounds);
  const input = PreviewInput.safeParse(last?.input).data;
  if (!last || !input) return undefined;
  const sounds = PreviewOutput.parse(last.output).sounds!;
  const ids = [
    ...new Set(sounds.flatMap((s) => s.choices.map((c) => c.assetId))),
  ];
  const there = new Set(
    ids.length === 0
      ? []
      : (
          await tx
            .select({ id: asset.id })
            .from(asset)
            .where(
              and(
                inArray(asset.id, ids),
                or(
                  isNull(asset.expiresAt),
                  gt(
                    asset.expiresAt,
                    new Date(Date.now() + KEPT_FILES_LAST_MS),
                  ),
                ),
              ),
            )
        ).map((a) => a.id),
  );
  const left = await tx
    .select({
      atMs: videoComment.atMs,
      text: videoComment.text,
      context: videoComment.context,
    })
    .from(videoComment)
    .where(
      and(
        eq(videoComment.videoId, row.videoId),
        or(
          isNull(videoComment.resolvedAt),
          gt(videoComment.resolvedAt, last.createdAt),
        ),
      ),
    );
  const read = new Set(input.comment?.split("\n"));
  return {
    plan: input.plan,
    script: input.script,
    voice: input.voice,
    sounds,
    commented: left.filter((c) => !read.has(commentLine(c))).map((c) => c.atMs),
    gone: ids.filter((id) => !there.has(id)),
  };
}
