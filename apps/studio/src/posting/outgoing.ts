import { createHash } from "node:crypto";
import {
  obstacles,
  Posts,
  postTexts,
  type FilmBreak,
  type PostingPlatform,
} from "@media/schema";
import { and, desc, eq, isNotNull, or } from "drizzle-orm";
import { z } from "zod";
import { asset, step } from "../db/schema.js";
import type { Tx } from "../pipeline/steps.js";
import { chosenImages } from "../pipeline/thumbnail.js";
import { filmOf } from "../storage/space.js";

const Texts = z.object({ posts: Posts, hashtags: z.array(z.string()) });

export interface Outgoing {
  /** Empty: no approved text for this platform. */
  texts: Record<string, string>;
  /** Tells two versions of the texts apart. The first character is the AI label. */
  hash: string;
  /** A text the platform would refuse. */
  bad: boolean;
  film: { id: string; bytes: number } | null;
  /** What is wrong with the film: with anything here it does not go out (V14-7). A film from before was not measured, and does. */
  broken: FilmBreak[];
  cover: { id: string; bytes: number; mime: string } | null;
}

/**
 * What goes out now: the texts of the newest pack the owner approved, never of
 * one that still waits for them, the approved film and the chosen thumbnail.
 */
export async function outgoing(
  tx: Tx,
  videoId: string,
  platform: PostingPlatform,
  aiLabel: boolean,
): Promise<Outgoing> {
  const [pack] = await tx
    .select({ output: step.output })
    .from(step)
    .where(
      and(
        eq(step.videoId, videoId),
        eq(step.kind, "publish_pack"),
        or(eq(step.status, "approved"), step.keepable),
        isNotNull(step.output),
      ),
    )
    .orderBy(desc(step.version))
    .limit(1);
  const read = Texts.safeParse(pack?.output).data;
  const its = (read ? postTexts(read.posts, read.hashtags) : []).filter(
    (t) => t.platform === platform,
  );
  const texts = Object.fromEntries(its.map((t) => [t.field, t.file.text]));
  const final = await filmOf(tx, videoId);
  const film = final?.row;
  const coverId = (await chosenImages(tx, [videoId])).get(videoId);
  const [cover] = coverId
    ? await tx
        .select({ id: asset.id, bytes: asset.bytes, mime: asset.mime })
        .from(asset)
        .where(and(eq(asset.id, coverId), isNotNull(asset.verifiedAt)))
    : [];
  return {
    texts,
    hash: `${aiLabel ? 1 : 0}${createHash("sha256").update(JSON.stringify(texts)).digest("hex")}`,
    bad:
      obstacles(platform, {
        account: undefined,
        durationMs: null,
        texts: its,
      }).length > 0,
    film: film ? { id: film.id, bytes: film.bytes } : null,
    broken: final?.broken ?? [],
    cover: cover ?? null,
  };
}
