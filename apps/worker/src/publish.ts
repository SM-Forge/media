import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  refOf,
  resolveScene,
  SCENES,
  type StoryboardVideoProps,
} from "@media/scenes";
import {
  packTexts,
  PublishPackInput,
  PublishPackOutput,
  publishTextsFor,
  savedPosts,
  storyboardSchema,
  withCredits,
  type AssetKind,
  type ClaimedJob,
  type CompleteRequest,
  type Posts,
} from "@media/schema";
import { runAgent, withLastFailure, type Runners } from "./agent.js";
import { JobFailure, validInput, type JobContext } from "./handlers.js";
import { publishPrompt } from "./prompts/publish.js";
import type { Still } from "./render.js";
import { zip } from "./zip.js";

export const PUBLISH_TIMEOUT_MS = 10 * 60 * 1000;

/** The cover: one title card of 2 s, taken at 1.5 s, once its entrance has settled. */
export const COVER = { durationMs: 2000, frame: 45, width: 1080, height: 1920 };

const NO_POSTS: Posts = { instagram: null, tiktok: null, youtube_shorts: null };

const COVER_SCENE = refOf(SCENES.filter((s) => s.key === "title-card").at(-1)!);

/** The cover as a one-scene Storyboard, with the channel's brand kit and safe zone. */
export function coverProps(
  input: PublishPackInput,
  title: string,
): StoryboardVideoProps {
  const storyboard = storyboardSchema(resolveScene).parse({
    schemaVersion: 1,
    channelId: "cover",
    language: input.language,
    width: COVER.width,
    height: COVER.height,
    fps: 30,
    audio: { assetId: "none", durationMs: COVER.durationMs },
    captions: { style: "pop", words: [] },
    scenes: [
      {
        id: "cover",
        scene: COVER_SCENE,
        startMs: 0,
        endMs: COVER.durationMs,
        props: { title, subtitle: null },
      },
    ],
  });
  return {
    storyboard,
    brandKit: input.brandKit,
    zone: input.zone,
    audioSrc: null,
  };
}

/** Width and height from a PNG's IHDR chunk, or undefined if it is not a PNG. */
export function pngSize(
  png: Uint8Array,
): { width: number; height: number } | undefined {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (png.byteLength < 24 || signature.some((b, i) => png[i] !== b))
    return undefined;
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  if (view.getUint32(12) !== 0x49484452) return undefined; // "IHDR"
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/** Registers a file of the job and uploads it. */
export async function upload(
  ctx: JobContext,
  job: Pick<ClaimedJob, "id">,
  kind: AssetKind,
  bytes: Uint8Array<ArrayBuffer>,
  mime: string,
): Promise<string> {
  const { assetId, uploadUrl } = await ctx.studio.createAsset({
    kind,
    bytes: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    mime,
    jobId: job.id,
  });
  await ctx.studio.upload(uploadUrl, bytes, mime);
  return assetId;
}

/** The cover the job draws itself: for a video without a chosen thumbnail. */
async function titleCard(
  input: PublishPackInput,
  title: string,
  still: Still,
  ctx: JobContext,
): Promise<Uint8Array<ArrayBuffer>> {
  const output = join(ctx.workdir, "cover.png");
  await still({
    inputProps: coverProps(input, title),
    frame: COVER.frame,
    output,
  });
  return new Uint8Array(await readFile(output));
}

/** V12-99: the chosen thumbnail, as both files the step made. */
async function chosenCover(
  { pngAssetId, jpegAssetId }: NonNullable<PublishPackInput["cover"]>,
  { studio }: JobContext,
) {
  const file = async (id: string) =>
    new Uint8Array(await studio.download(await studio.assetUrl(id)));
  const [cover, jpeg] = await Promise.all([
    file(pngAssetId),
    file(jpegAssetId),
  ]);
  return { cover, jpeg };
}

/**
 * The `publish_pack` job (TRD §7, PRD FR-PP-1): the agent writes the cover
 * title, a post per platform within its limits and the hashtags; the cover
 * is the chosen thumbnail (V12-99), or a still of the scene library's title card
 * with the channel's brand kit; the zip holds the cover and the texts, never the MP4 (the owner
 * downloads that from the final step).
 */
export function publishPackHandler(runners: Runners, still: Still) {
  return async (job: ClaimedJob, ctx: JobContext): Promise<CompleteRequest> => {
    const input = validInput(
      PublishPackInput.safeParse(job.input),
      "publish_pack",
    );
    // V12-99: with only a new cover, the texts stay as they are. V13-3: an
    // agent may write what a platform lacks, and only that is taken from it.
    const answer =
      (!input.kept || input.write) &&
      (
        await runAgent(runners, input.agentOrder, ctx, {
          kind: "publish_pack",
          prompt: withLastFailure(publishPrompt(input), job),
          cwd: ctx.workdir,
          outputSchema: publishTextsFor(input),
          timeoutMs: PUBLISH_TIMEOUT_MS,
        })
      ).output;

    const written = !answer
      ? input.kept!.texts
      : input.kept
        ? {
            ...input.kept.texts,
            posts: savedPosts(input.kept.texts.posts, answer.posts),
          }
        : // As `Posts` stores it: without a text for Facebook, no key.
          { ...answer, posts: savedPosts(NO_POSTS, answer.posts) };
    const texts = {
      ...written,
      posts: withCredits(written.posts, written.hashtags, input.credits),
    };

    ctx.report({ phase: "cover" });
    const { cover, jpeg } = input.cover
      ? await chosenCover(input.cover, ctx)
      : { cover: await titleCard(input, texts.coverTitle, still, ctx) };
    const size = pngSize(cover);
    if (size?.width !== COVER.width || size.height !== COVER.height)
      throw new JobFailure(
        "invalid_output",
        `the cover is ${size ? `${size.width}×${size.height}` : "not a PNG"}; it must be a ${COVER.width}×${COVER.height} PNG`,
      );

    const files = [
      { path: "cover.png", data: cover },
      ...(jpeg ? [{ path: "cover.jpg", data: jpeg }] : []),
      ...packTexts({ ...texts, ctaKeyword: input.ctaKeyword }).map((t) => ({
        path: t.path,
        data: new Uint8Array(Buffer.from(`${t.text}\n`, "utf8")),
      })),
    ];
    const archive = new Uint8Array(zip(files, new Date()));
    ctx.report({ phase: "uploading" });
    const coverAssetId = await upload(
      ctx,
      job,
      "publish_pack",
      cover,
      "image/png",
    );
    const zipAssetId = await upload(
      ctx,
      job,
      "publish_pack",
      archive,
      "application/zip",
    );
    const output = PublishPackOutput.parse({
      ...texts,
      ctaKeyword: input.ctaKeyword,
      coverAssetId,
      zipAssetId,
    });
    return { output, assetIds: [coverAssetId, zipAssetId] };
  };
}
