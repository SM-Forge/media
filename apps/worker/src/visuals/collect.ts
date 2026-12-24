import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Exec } from "@media/agents";
import { findLogo } from "@media/scenes/node";
import {
  VISUAL_LIMITS,
  type Visual,
  type VisualIdea,
  type VisualLeftOut,
} from "@media/schema";
import type { JobContext } from "../handlers.js";
import { mediaFile, type MediaFile } from "./files.js";
import { PAGE_VIEW } from "./licences.js";
import type { Photograph } from "./page.js";
import { VisualProblem } from "./problem.js";
import { sourceFile } from "./sources.js";
import { webAddress, type PublicWeb } from "./web.js";

export interface VisualTools {
  exec: Exec;
  web: PublicWeb;
  photograph: Photograph;
}

/** The research waits this long for its visuals; what is not there by then is left out. */
export const COLLECT_TIMEOUT_MS = 6 * 60 * 1000;
/** Fetched at the same time. */
const LANES = 3;

type Found = Omit<Visual, "assetId" | "kind" | "shows">;

const oneLine = (text: string, max: number) =>
  text.replaceAll(/\s+/g, " ").trim().slice(0, max).trim();

async function find(
  idea: VisualIdea,
  tools: VisualTools,
  cwd: string,
  name: string,
  signal: AbortSignal,
): Promise<{ found: Found; bytes: Uint8Array<ArrayBuffer>; mime: string }> {
  if (idea.kind === "logo") {
    const logo = await findLogo(idea.shows);
    if (!logo) throw new VisualProblem("we have no free logo of that name");
    return {
      bytes: new TextEncoder().encode(logo.svg),
      mime: "image/svg+xml",
      found: {
        source: webAddress(logo.source).href,
        licence: "Free drawing (CC0) of a trademark",
        credit: logo.title,
        width: logo.size,
        height: logo.size,
      },
    };
  }
  const address = idea.url ?? "";
  if (idea.kind === "page") {
    const quote = oneLine(idea.quote ?? "", 300);
    const picture = await tools.photograph({
      url: address,
      quote: quote || null,
      cwd,
      name,
      signal,
    });
    const url = webAddress(address);
    const { highlights } = picture;
    return {
      bytes: new Uint8Array(await readFile(picture.path)),
      mime: "image/jpeg",
      found: {
        source: url.href,
        licence: PAGE_VIEW,
        credit: url.hostname.replace(/^www\./, ""),
        width: picture.width,
        height: picture.height,
        ...(highlights.length > 0 ? { quote, highlights } : {}),
      },
    };
  }
  const { file, page, licence, credit } = await sourceFile(
    tools.web,
    address,
    signal,
  );
  const media: MediaFile = await mediaFile(
    tools,
    idea.kind,
    file,
    cwd,
    name,
    signal,
  );
  return {
    bytes: new Uint8Array(await readFile(media.path)),
    mime: media.mime,
    found: {
      source: webAddress(page).href,
      licence: licence.name,
      ...(licence.url ? { licenceUrl: licence.url } : {}),
      credit,
      width: media.width,
      height: media.height,
      ...(media.durationMs ? { durationMs: media.durationMs } : {}),
    },
  };
}

/** The ideas worth a try: each address once, and no more than the limits. */
export function worthTrying(ideas: readonly VisualIdea[]): VisualIdea[] {
  const seen = new Set<string>();
  const count = { page: 0, image: 0, video: 0, logo: 0 };
  const max = {
    page: VISUAL_LIMITS.pages,
    video: VISUAL_LIMITS.videos,
    image: Infinity,
    logo: Infinity,
  };
  return ideas
    .filter((idea) => {
      const key = `${idea.kind} ${idea.url ?? idea.shows.toLowerCase()} ${idea.quote ?? ""}`;
      if (!idea.shows.trim() || seen.has(key)) return false;
      seen.add(key);
      count[idea.kind] += 1;
      return count[idea.kind] <= max[idea.kind];
    })
    .slice(0, VISUAL_LIMITS.ideas);
}

/**
 * Fetches what the research would show (PRD FR-RS-2): each idea becomes a
 * stored file with its source and licence, or a line that says why not. It
 * never fails the brief; only a cancelled job stops it.
 */
export async function collectVisuals(
  ideas: readonly VisualIdea[],
  jobId: string,
  ctx: JobContext,
  tools: VisualTools,
): Promise<{ visuals: Visual[]; leftOut: VisualLeftOut[] }> {
  const queue = worthTrying(ideas).map((idea, at) => ({ idea, at }));
  const visuals: (Visual | undefined)[] = [];
  const leftOut: (VisualLeftOut | undefined)[] = [];
  const deadline = AbortSignal.timeout(COLLECT_TIMEOUT_MS);
  const signal = AbortSignal.any([ctx.signal, deadline]);

  const one = async ({ idea, at }: { idea: VisualIdea; at: number }) => {
    const about = { kind: idea.kind, shows: oneLine(idea.shows, 300) };
    try {
      signal.throwIfAborted();
      const { found, bytes, mime } = await find(
        idea,
        tools,
        ctx.workdir,
        `visual-${at}`,
        signal,
      );
      const { assetId, uploadUrl } = await ctx.studio.createAsset({
        kind: "visual",
        bytes: bytes.byteLength,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        mime,
        jobId,
      });
      await ctx.studio.upload(uploadUrl, bytes, mime);
      visuals[at] = { ...about, assetId, ...found };
    } catch (error) {
      ctx.signal.throwIfAborted();
      leftOut[at] = {
        ...about,
        why:
          error instanceof VisualProblem
            ? error.message
            : deadline.aborted
              ? "there was no time left for it"
              : "it could not be fetched",
      };
    }
  };
  await Promise.all(
    Array.from({ length: LANES }, async () => {
      for (let next = queue.shift(); next; next = queue.shift())
        await one(next);
    }),
  );
  return {
    visuals: visuals.filter((v) => v !== undefined),
    leftOut: leftOut.filter((v) => v !== undefined),
  };
}
