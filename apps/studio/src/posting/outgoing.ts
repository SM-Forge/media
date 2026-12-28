import { createHash } from "node:crypto";
import {
  obstacles,
  Posts,
  postTexts,
  type FilmBreak,
  type Platform,
  type PostingPlatform,
} from "@media/schema";
import { and, desc, eq, isNotNull, or } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { account, asset, step, video } from "../db/schema.js";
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

/** All that goes out of a video, for every platform: read once, however many ask. */
export type Pieces = Awaited<ReturnType<typeof allPieces>>;

/**
 * The film, the cover, the texts, the account and the hour of one platform as one
 * hash (#401, ADR-M27): a yes, or a message with the Stop, is about exactly this.
 */
export function seenIn(
  all: Pieces,
  platform: Platform,
  hour: Date | null,
): string {
  const { film, cover, texts } = piecesIn(all, platform);
  return hashOf([
    film?.id,
    cover?.id,
    texts,
    all.accounts.get(platform)?.externalId ?? null,
    hour?.toISOString() ?? null,
  ]);
}
export const seenOf = async (
  tx: Db | Tx,
  videoId: string,
  platform: Platform,
  hour: Date | null,
): Promise<string> => seenIn(await allPieces(tx, videoId), platform, hour);
export const hashOf = (what: unknown): string =>
  createHash("sha256").update(JSON.stringify(what)).digest("hex").slice(0, 16);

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
  const { its, texts, film, broken, cover } = piecesIn(
    await allPieces(tx, videoId),
    platform,
  );
  return {
    texts,
    hash: `${aiLabel ? 1 : 0}${createHash("sha256").update(JSON.stringify(texts)).digest("hex")}`,
    bad:
      obstacles(platform, {
        account: undefined,
        durationMs: null,
        texts: its,
      }).length > 0,
    film,
    broken,
    cover,
  };
}

export async function allPieces(tx: Db | Tx, videoId: string) {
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
  const final = await filmOf(tx, videoId);
  const coverId = (await chosenImages(tx, [videoId])).get(videoId);
  const [cover] = coverId
    ? await tx
        .select({ id: asset.id, bytes: asset.bytes, mime: asset.mime })
        .from(asset)
        .where(and(eq(asset.id, coverId), isNotNull(asset.verifiedAt)))
    : [];
  const accounts = await tx
    .select({
      platform: account.platform,
      externalId: account.externalId,
      name: account.name,
    })
    .from(account)
    .innerJoin(video, eq(video.channelId, account.channelId))
    .where(eq(video.id, videoId));
  return {
    pack: Texts.safeParse(pack?.output).data,
    final,
    cover: cover ?? null,
    accounts: new Map<Platform, (typeof accounts)[number]>(
      accounts.map((a) => [a.platform, a]),
    ),
  };
}

/** Of one platform, also of one the owner posts to by hand. */
export function piecesIn({ pack, final, cover }: Pieces, platform: Platform) {
  const its = (pack ? postTexts(pack.posts, pack.hashtags) : []).filter(
    (t) => t.platform === platform,
  );
  const film = final?.row;
  return {
    its,
    texts: Object.fromEntries(its.map((t) => [t.field, t.file.text])),
    film: film ? { id: film.id, bytes: film.bytes } : null,
    broken: final?.broken ?? [],
    cover,
  };
}
