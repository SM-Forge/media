import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { publishPrompt } from "../src/prompts/publish.js";
import { ClaudeCliRunner } from "@media/agents";
import { DEFAULT_BRAND_KIT } from "@media/scenes";
import {
  PublishPackOutput,
  type StepClaimedJob,
  type PublishPackInput,
  type PublishTexts,
  type JobPhase,
  type ScriptOutput,
} from "@media/schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  COVER,
  createHandlers,
  JobFailure,
  pngSize,
  PUBLISH_TIMEOUT_MS,
  publishPackHandler,
  type JobContext,
  type Still,
  type StillRequest,
  type StudioClient,
} from "../src/index.js";
import { claudeReplay, fixture } from "./helpers.js";
import { readZip } from "./zip.js";

// V1-21 Done when: zip contents and text limits tested (PRD FR-PP-1). The
// agent replays through the real ClaudeCliRunner, whose schema check is the
// text rules for the job's input; the cover is a real (blank) PNG.

/** A grey PNG of this size: IHDR, one IDAT, IEND. */
function png(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const out = Buffer.alloc(12 + data.byteLength);
    out.writeUInt32BE(data.byteLength, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), 8 + data.byteLength);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 0, 0, 0, 0], 8); // 8-bit greyscale
  const rows = Buffer.alloc(height * (width + 1), 0x80);
  for (let y = 0; y < height; y++) rows[y * (width + 1)] = 0; // filter: none
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const COVER_PNG = png(1080, 1920);

let script: ScriptOutput;
let workdir: string;
beforeAll(async () => {
  script = (await fixture("script/en-script")) as ScriptOutput;
  workdir = await mkdtemp(join(tmpdir(), "publish-job-"));
});
afterAll(() => rm(workdir, { recursive: true, force: true }));

const input = (over: Partial<PublishPackInput> = {}): PublishPackInput => ({
  language: "en",
  title: "Git aliases",
  script,
  platforms: ["instagram", "tiktok", "youtube_shorts"],
  ctaKeyword: "GIT",
  styleMd: "",
  agentOrder: ["claude-cli"],
  brandKit: DEFAULT_BRAND_KIT,
  zone: { top: 260, bottom: 420, left: 90, right: 150 },
  comment: null,
  credits: [],
  ...over,
});
const texts = (over: Partial<PublishTexts> = {}): PublishTexts => ({
  coverTitle: "Stop typing git twice",
  posts: {
    instagram: { caption: "Three aliases, hours saved. Comment GIT." },
    tiktok: { caption: "Comment GIT for the aliases" },
    youtube_shorts: {
      title: "Three git aliases that save hours",
      description: "The aliases from the video. Comment GIT for the list.",
    },
  },
  hashtags: ["#git", "#devtips", "#terminal"],
  ...over,
});
const job = (
  payload: unknown,
  over: Partial<StepClaimedJob> = {},
): StepClaimedJob => ({
  id: "6f1c1b7e-0000-4000-8000-000000000051",
  kind: "publish_pack",
  stepId: "6f1c1b7e-0000-4000-8000-000000000052",
  stepVersion: 1,
  attempt: 1,
  input: payload,
  ...over,
});

const ASSETS = [
  "6f1c1b7e-0000-4000-8000-000000000053",
  "6f1c1b7e-0000-4000-8000-000000000054",
];
function studio(files: Record<string, Buffer> = {}) {
  const created: {
    kind: string;
    mime: string;
    bytes: number;
    sha256: string;
  }[] = [];
  const uploaded: { url: string; body: Uint8Array; mime: string }[] = [];
  const client = {
    createAsset: async (r: (typeof created)[number]) => {
      created.push(r);
      const i = created.length - 1;
      return { assetId: ASSETS[i], uploadUrl: `http://storage/put/${i}` };
    },
    upload: async (url: string, body: Uint8Array, mime: string) => {
      uploaded.push({ url, body, mime });
    },
    assetUrl: async (id: string) => id,
    download: async (url: string) => new Uint8Array(files[url]!),
  } as unknown as StudioClient;
  return { client, created, uploaded };
}
function still(bytes: Uint8Array = COVER_PNG) {
  const calls: StillRequest[] = [];
  const fn: Still = async (request) => {
    calls.push(request);
    await writeFile(request.output, bytes);
  };
  return Object.assign(fn, { calls });
}
/** What the last job said it was doing (FR-PL-10). */
let phases: JobPhase[] = [];
const ctx = (client: StudioClient): JobContext => ({
  workdir,
  runtime: "linux-cpu",
  signal: new AbortController().signal,
  report: ({ phase }) => {
    if (phases.at(-1) !== phase) phases.push(phase);
  },
  studio: client,
});

async function run(
  answer: unknown,
  payload: unknown,
  over: {
    still?: ReturnType<typeof still>;
    job?: Partial<StepClaimedJob>;
    files?: Record<string, Buffer>;
  } = {},
) {
  phases = [];
  const exec = claudeReplay(answer);
  const s = over.still ?? still();
  const st = studio(over.files);
  const result = await publishPackHandler(
    { "claude-cli": new ClaudeCliRunner(exec) },
    s,
  )(job(payload, over.job), ctx(st.client)).then(
    (r) => ({ ok: true as const, r }),
    (e: unknown) => ({ ok: false as const, e: e as JobFailure }),
  );
  return { result, exec, still: s, studio: st };
}

describe("the publish_pack job (FR-PP-1)", () => {
  test("writes the texts, renders the cover, zips them without the MP4, then uploads both", async () => {
    const { result, exec, still: s, studio: st } = await run(texts(), input());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const [coverId, zipId] = ASSETS;
    expect(result.r).toEqual({
      output: {
        ...texts(),
        ctaKeyword: "GIT",
        coverAssetId: coverId,
        zipAssetId: zipId,
      },
      assetIds: [coverId, zipId],
    });
    expect(PublishPackOutput.safeParse(result.r.output).success).toBe(true);

    expect(phases).toEqual(["working", "checking", "cover", "uploading"]);

    // The agent: no tools, the channel's platforms and keyword.
    const call = exec.calls[0]!;
    expect(call.timeoutMs).toBe(PUBLISH_TIMEOUT_MS);
    expect(call.args[call.args.indexOf("--tools") + 1]).toBe("");
    expect(call.stdin).toContain(
      "Write a post only for these platforms: instagram, tiktok, youtube_shorts.",
    );
    expect(call.stdin).toContain("names the keyword GIT");

    // The cover: the title card with the cover title, brand kit and safe zone.
    expect(s.calls).toHaveLength(1);
    const { inputProps, frame, output } = s.calls[0]!;
    expect(frame).toBe(COVER.frame);
    expect(output).toBe(join(workdir, "cover.png"));
    expect(inputProps.brandKit).toEqual(DEFAULT_BRAND_KIT);
    expect(inputProps.zone).toEqual(input().zone);
    expect(inputProps.audioSrc).toBeNull();
    expect(inputProps.storyboard.scenes).toEqual([
      {
        id: "cover",
        scene: "title-card@1",
        startMs: 0,
        endMs: COVER.durationMs,
        props: { title: "Stop typing git twice", subtitle: null },
      },
    ]);
    expect(inputProps.storyboard.captions.words).toEqual([]);

    // Two assets of kind publish_pack, as declared.
    expect(st.created.map((c) => [c.kind, c.mime])).toEqual([
      ["publish_pack", "image/png"],
      ["publish_pack", "application/zip"],
    ]);
    st.uploaded.forEach((u, i) => {
      expect(u.mime).toBe(st.created[i]!.mime);
      expect(u.body.byteLength).toBe(st.created[i]!.bytes);
      expect(createHash("sha256").update(u.body).digest("hex")).toBe(
        st.created[i]!.sha256,
      );
    });
    expect(Buffer.from(st.uploaded[0]!.body).equals(COVER_PNG)).toBe(true);

    // The zip: the cover, each paste-ready text, the hashtags, the CTA.
    const entries = readZip(st.uploaded[1]!.body);
    const files = Object.fromEntries(
      entries.map((e) => [e.name, e.data.toString("utf8")]),
    );
    expect(entries.map((e) => e.name)).toEqual([
      "cover.png",
      "instagram/caption.txt",
      "tiktok/caption.txt",
      "youtube_shorts/title.txt",
      "youtube_shorts/description.txt",
      "hashtags.txt",
      "cta.txt",
    ]);
    expect(entries[0]!.data.equals(COVER_PNG)).toBe(true);
    expect(files["tiktok/caption.txt"]).toBe(
      "Comment GIT for the aliases\n\n#git #devtips #terminal\n",
    );
    expect(files["youtube_shorts/title.txt"]).toBe(
      "Three git aliases that save hours\n",
    );
    expect(files["hashtags.txt"]).toBe("#git #devtips #terminal\n");
    expect(files["cta.txt"]).toBe("GIT\n");
    expect(entries.some((e) => /\.(mp4|mov|m4a|wav)$/i.test(e.name))).toBe(
      false,
    );
  });

  test("the chosen thumbnail is the cover, as PNG and as JPEG: nothing is rendered (V12-99)", async () => {
    const [pngAssetId, jpegAssetId] = [ASSETS[0]!, ASSETS[1]!];
    const jpeg = Buffer.from("the same as JPEG");
    const files = { [pngAssetId]: COVER_PNG, [jpegAssetId]: jpeg };
    const {
      result,
      still: s,
      studio: st,
    } = await run(texts(), input({ cover: { pngAssetId, jpegAssetId } }), {
      files,
    });
    expect(result.ok && result.r.output).toMatchObject({
      coverAssetId: ASSETS[0],
    });
    expect(s.calls).toEqual([]);
    expect(Buffer.from(st.uploaded[0]!.body).equals(COVER_PNG)).toBe(true);
    const zipped = readZip(st.uploaded[1]!.body);
    expect(zipped.slice(0, 2).map((e) => e.name)).toEqual([
      "cover.png",
      "cover.jpg",
    ]);
    expect(zipped[0]!.data.equals(COVER_PNG)).toBe(true);
    expect(zipped[1]!.data.equals(jpeg)).toBe(true);
  });

  test("a pack with a new cover only keeps its texts, and no agent runs (V12-99)", async () => {
    const [pngAssetId, jpegAssetId] = [ASSETS[0]!, ASSETS[1]!];
    const kept = { approved: true, texts: texts() as PublishTexts };
    const { result, exec } = await run(
      texts({ coverTitle: "Written again" }),
      input({ cover: { pngAssetId, jpegAssetId }, kept }),
      { files: { [pngAssetId]: COVER_PNG, [jpegAssetId]: Buffer.from("j") } },
    );
    expect(exec.calls).toEqual([]);
    expect(result.ok && result.r.output).toMatchObject(kept.texts);
  });

  test("a video that asks for no keyword gets none in its texts or its zip (FR-SC-5)", async () => {
    const plain = texts({
      posts: {
        instagram: null,
        tiktok: { caption: "Which one would you type first?" },
        youtube_shorts: null,
      },
    });
    const {
      result,
      exec,
      studio: st,
    } = await run(plain, input({ platforms: ["tiktok"], ctaKeyword: null }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.r.output).toMatchObject({ ctaKeyword: null });
    expect(exec.calls[0]!.stdin).toContain("The video has nothing to send");
    // V12-81
    expect(exec.calls[0]!.stdin).toContain("no text gives it away");
    expect(exec.calls[0]!.stdin).not.toContain("names the keyword");
    expect(readZip(st.uploaded[1]!.body).map((e) => e.name)).toEqual([
      "cover.png",
      "tiktok/caption.txt",
      "hashtags.txt",
    ]);
  });

  test("the makers of its sounds are named under each text (FR-SD-5)", async () => {
    const credit = "Sound: “Door creak”, Ann Foley, CC BY 4.0";
    const { result, studio: st } = await run(
      texts(),
      input({ credits: [credit] }),
    );
    expect(result).toMatchObject({
      r: {
        output: {
          posts: {
            tiktok: { caption: `Comment GIT for the aliases\n\n${credit}` },
          },
        },
      },
    });
    const zipped = readZip(st.uploaded[1]!.body);
    for (const name of [
      "instagram/caption.txt",
      "youtube_shorts/description.txt",
    ])
      expect(
        zipped.find((e) => e.name === name)!.data.toString("utf8"),
      ).toContain(`\n\n${credit}\n\n#git`);
  });

  test("texts off the rules are invalid output, before any render or upload", async () => {
    const tooLong = "Comment GIT. " + "x".repeat(2200);
    const {
      result,
      still: s,
      studio: st,
    } = await run(
      texts({
        posts: { ...texts().posts, instagram: { caption: tooLong } },
      }),
      input({ platforms: ["tiktok", "youtube_shorts"] }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.e.reason).toBe("invalid_output");
    expect(result.e.message).toContain(
      "instagram is not one of the channel's platforms",
    );
    expect(result.e.message).toContain(
      "the instagram caption is 2238 characters with the hashtags; at most 2200",
    );
    expect(s.calls).toEqual([]);
    expect(st.created).toEqual([]);
  });

  test("a cover that is not a 1080×1920 PNG fails, and nothing is uploaded", async () => {
    for (const [bytes, why] of [
      [png(1080, 1080), "the cover is 1080×1080"],
      [Buffer.from("not a png"), "the cover is not a PNG"],
    ] as const) {
      const { result, studio: st } = await run(texts(), input(), {
        still: still(bytes),
      });
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.e.reason).toBe("invalid_output");
      expect(result.e.message).toBe(`${why}; it must be a 1080×1920 PNG`);
      expect(st.created).toEqual([]);
    }
  });

  test("the retry tells the agent why; the owner's comment and STYLE.md reach it", async () => {
    const { result, exec } = await run(
      texts({
        posts: { ...texts().posts, instagram: null, youtube_shorts: null },
      }),
      input({
        platforms: ["tiktok"],
        language: "fr",
        styleMd: "# Style\nTutoiement.",
        comment: "Plus court",
      }),
      {
        job: {
          attempt: 2,
          lastFailure: "the tiktok caption must name the CTA keyword GIT",
        },
      },
    );
    expect(result.ok).toBe(true);
    const prompt = exec.calls[0]!.stdin!;
    expect(prompt).toContain("write everything in French, and only in French");
    expect(prompt).toContain("Tutoiement.");
    expect(prompt).toContain("Plus court");
    expect(prompt).toContain(
      "Your previous answer was refused for this reason; fix it:\nthe tiktok caption must name the CTA keyword GIT",
    );
    expect(prompt).toContain("posts.tiktok.caption");
    expect(prompt).not.toContain("posts.instagram.caption");
  });

  test("bad input fails before the agent runs", async () => {
    const { result, exec } = await run(texts(), { ...input(), platforms: [] });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.e.reason).toBe("error");
    expect(result.e.message).toMatch(/^invalid publish_pack input/);
    expect(exec.calls).toEqual([]);
  });

  test("pngSize reads the IHDR chunk only", () => {
    expect(pngSize(COVER_PNG)).toEqual({ width: 1080, height: 1920 });
    const broken = Buffer.from(COVER_PNG);
    broken.write("IXXX", 12, "ascii");
    expect(pngSize(broken)).toBeUndefined();
    expect(pngSize(new Uint8Array(8))).toBeUndefined();
  });

  test("the registry has the publish_pack job only with a still renderer", () => {
    expect(createHandlers({})).not.toHaveProperty("publish_pack");
    expect(createHandlers({}, undefined, undefined, still())).toHaveProperty(
      "publish_pack",
    );
  });
});

describe("Facebook's text (V13-3, FR-PP-2)", () => {
  const facebook = { text: "Most of us type git far too often. Say GIT." };
  const paths = (r: { studio: ReturnType<typeof studio> }) =>
    Buffer.from(r.studio.uploaded.at(-1)!.body).toString("latin1");

  test("a channel that posts there gets one, asked for in its own right", async () => {
    const r = await run(
      texts({ posts: { ...texts().posts, tiktok: null, facebook } }),
      input({ platforms: ["instagram", "facebook", "youtube_shorts"] }),
    );
    if (!r.result.ok) throw r.result.e;
    expect(r.result.r.output).toMatchObject({ posts: { facebook } });
    expect(paths(r)).toContain("facebook/text.txt");
    const prompt = publishPrompt(input({ platforms: ["facebook"] }));
    expect(prompt).toContain("never the Instagram caption again");
    expect(prompt).toContain("never on Facebook");
    expect(prompt).toContain("Facebook text names the keyword");
    expect(publishPrompt(input())).not.toContain("Facebook");
  });

  test("a channel that does not has no key for it: a Studio from before reads the pack", async () => {
    const r = await run(
      { ...texts(), posts: { ...texts().posts, facebook: null } },
      input(),
    );
    if (!r.result.ok) throw r.result.e;
    const { posts } = r.result.r.output as { posts: object };
    expect(posts).not.toHaveProperty("facebook");
  });

  test("asked to write only that one, the others stay word for word", async () => {
    const kept = { approved: true, texts: texts() };
    const task = input({ kept, write: ["facebook"] });
    const r = await run(
      {
        coverTitle: "Another title",
        posts: {
          instagram: null,
          facebook,
          tiktok: null,
          youtube_shorts: null,
        },
        hashtags: ["#other", "#tags", "#here"],
      },
      task,
    );
    if (!r.result.ok) throw r.result.e;
    expect(r.result.r.output).toMatchObject({
      ...texts(),
      posts: { ...texts().posts, facebook },
    });
    const prompt = publishPrompt(task);
    expect(prompt).toContain("write only `posts.facebook`");
    expect(prompt).toContain(texts().posts.instagram!.caption);
    expect(prompt).not.toContain("`posts.tiktok.caption`: a TikTok");
  });
});
