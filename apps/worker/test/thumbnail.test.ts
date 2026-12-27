import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Exec } from "@media/agents";
import {
  DEFAULT_BRAND_KIT,
  drawnThumbnail,
  EXAMPLE_DRAWING,
} from "@media/scenes";
import {
  ThumbnailOutput,
  type AssetKind,
  type ScriptOutput,
  type StepClaimedJob,
  type ThumbnailIdea,
  type ThumbnailInput,
  type Visual,
} from "@media/schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { GROUND, unreadable } from "../src/checks/thumbnail.js";
import {
  createHandlers,
  thumbnailHandler,
  type JobContext,
  type StudioClient,
  type ThumbnailAnswer,
  type ThumbnailReport,
  type ThumbnailRequest,
} from "../src/index.js";
import { artist, fixture, type Answer } from "./helpers.js";

// V12-100 (FR-PL-1, FR-PL-8): three options from the agent, seen drawn,
// corrected and chosen; and changed words, drawn with no agent. The agent and
// the renderer are stand-ins (TS-4): the drawing itself has its snapshots.

const ID = (n: number) => `6f1c1b7e-0000-4000-8000-0000000000${n}`;
const PHOTO = ID(11);
const CLIP = ID(12);
const PAGE = ID(13);
const visual = (over: Partial<Visual>): Visual => ({
  kind: "image",
  assetId: PHOTO,
  shows: "A keyboard",
  source: "https://example.org/photo",
  licence: "CC BY 4.0",
  credit: "A. Painter",
  width: 1600,
  height: 1200,
  ...over,
});

let script: ScriptOutput;
let workdir: string;
beforeAll(async () => {
  script = (await fixture("script/en-script")) as ScriptOutput;
  workdir = await mkdtemp(join(tmpdir(), "thumbnail-job-"));
});
afterAll(() => rm(workdir, { recursive: true, force: true }));

const input = (over: Partial<ThumbnailInput> = {}): ThumbnailInput => ({
  task: { type: "ideas" },
  language: "en",
  title: "Git aliases",
  script,
  plan: {
    schemaVersion: 1,
    channelId: ID(10),
    language: "en",
    captions: { style: "pop" },
    look: "night",
    scenes: [
      {
        id: "s1",
        scene: "drawing@1",
        section: 0,
        durationMs: 5000,
        side: "dark",
        props: {
          brief: "A lighthouse finds a boat.",
          instead: null,
          drawing: EXAMPLE_DRAWING,
        },
      },
      {
        id: "s2",
        scene: "kinetic-text@1",
        section: 1,
        durationMs: 3000,
        side: "light",
        props: { words: "Two letters", emphasis: "Two" },
      },
    ],
  },
  visuals: [
    visual({ kind: "page", assetId: PAGE, licence: "Short view" }),
    visual({}),
    visual({ kind: "video", assetId: CLIP, durationMs: 6000 }),
  ],
  facts: ["Git was first released in 2005.", "An alias is a short name."],
  brandKit: DEFAULT_BRAND_KIT,
  avatar: null,
  styleMd: "",
  agentOrder: ["claude-cli"],
  comment: null,
  recent: [],
  ...over,
});

type Option = ThumbnailAnswer["options"][number];
const NONE: Option["settings"] = {
  side: null,
  paint: null,
  place: null,
  font: null,
  shade: null,
  grey: null,
  tight: null,
  glyph: null,
  signs: null,
  keys: null,
  note: null,
  moment: null,
};
const WHOLE = { x: 0, y: 0, width: 1, height: 1 };
const picture = (name: string, at: number | null = null) => ({
  name,
  at,
  crop: WHOLE,
});
const option = (over: Partial<Option>): Option => ({
  idea: "An idea",
  why: "It stops one.",
  layout: "plain-card",
  words: ["Again?"],
  pictures: [],
  settings: NONE,
  facts: [],
  lines: [],
  scenes: [],
  ...over,
});
const answer = (
  options: Partial<Option>[] = [],
  over: Partial<ThumbnailAnswer> = {},
): ThumbnailAnswer => ({
  options: [
    option({
      layout: "banner",
      words: ["Stop!"],
      pictures: [picture("v1")],
      facts: [1, 9],
      lines: [1],
      ...options[0],
    }),
    option({
      layout: "close-up",
      words: ["Here"],
      pictures: [picture("drawing s1")],
      ...options[1],
    }),
    option({ settings: { ...NONE, keys: "l g" }, ...options[2] }),
  ],
  choice: 1,
  reason: "It is the clearest.",
  ...over,
});

/** As large as asked, and no picture in it: only the header is read. */
function png(width = 1080, height = 1920): Buffer {
  const file = Buffer.alloc(33);
  file.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  file.writeUInt32BE(13, 8);
  file.write("IHDR", 12, "ascii");
  file.writeUInt32BE(width, 16);
  file.writeUInt32BE(height, 20);
  return file;
}
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);

interface Setup {
  answers?: Answer[];
  /** The brightness behind the words. */
  grey?: number;
  files?: { png?: Buffer; jpeg?: Buffer };
  /** The first drawing, the one of the film's scenes, fails. */
  noFilm?: boolean;
  lastFailure?: string;
}
async function run(over: Partial<ThumbnailInput> = {}, setup: Setup = {}) {
  const { answers = [], grey = 0, files = {}, noFilm } = setup;
  const { runners, tasks } = artist(...answers);
  const drawn: ThumbnailRequest[] = [];
  const phases: string[] = [];
  const reports: ThumbnailReport[] = [];
  const assets: { kind: AssetKind; mime: string }[] = [];
  let failed = false;
  const exec: Exec = async ({ args }) => {
    if (args.includes("rawvideo"))
      await writeFile(
        args.at(-1)!,
        Buffer.alloc(GROUND.width * GROUND.height * 3, grey),
      );
    return { code: 0, stdout: "", stderr: "", timedOut: false, durationMs: 1 };
  };
  const studio = {
    assetUrl: async (id: string) => `https://storage.example/${id}`,
    download: async () => new Uint8Array([1]),
    createAsset: async ({ kind, mime }: { kind: AssetKind; mime: string }) => {
      assets.push({ kind, mime });
      return { assetId: ID(20 + assets.length), uploadUrl: "https://up" };
    },
    upload: async () => undefined,
  } as unknown as StudioClient;
  const ctx: JobContext = {
    workdir,
    runtime: "linux-cpu",
    signal: new AbortController().signal,
    report: ({ phase }) => phases.push(phase),
    studio,
  };
  const handler = thumbnailHandler(runners, {
    exec,
    thumbnails: async (requests) => {
      if (noFilm && !failed) {
        failed = true;
        throw new Error("no browser");
      }
      for (const r of requests) {
        drawn.push(r);
        await writeFile(
          r.output,
          r.output.endsWith(".png")
            ? (files.png ?? png())
            : (files.jpeg ?? JPEG),
        );
      }
    },
    say: (r) => reports.push(r),
  });
  const job = {
    id: ID(50),
    kind: "thumbnail",
    attempt: 1,
    input: input(over),
    ...(setup.lastFailure && { lastFailure: setup.lastFailure }),
  } as unknown as StepClaimedJob;
  const done = handler(job, ctx).then((r) => ({
    ...r,
    output: ThumbnailOutput.parse(r.output) as Extract<
      ThumbnailOutput,
      { type: "options" }
    >,
  }));
  return { done, tasks, drawn, phases, reports, assets };
}

describe("three ideas", () => {
  test("written, seen drawn, chosen: each option has its PNG and its JPEG", async () => {
    const r = await run({}, { answers: [answer(), answer()] });
    const { output, assetIds } = await r.done;
    expect(r.tasks).toHaveLength(2);
    expect(output.options.map((o) => o.layout)).toEqual([
      "banner",
      "close-up",
      "plain-card",
    ]);
    expect(output.tip).toEqual({ option: 0, reason: "It is the clearest." });
    expect(output.choice).toEqual({ option: 0, by: "agent" });
    expect(new Set(assetIds).size).toBe(6);
    expect(r.assets.map((a) => `${a.kind} ${a.mime}`).sort()).toEqual([
      ...Array(3).fill("thumbnail image/png"),
      ...Array(3).fill("thumbnail_jpeg image/jpeg"),
    ]);
    expect(r.phases).toEqual(
      expect.arrayContaining(["collecting", "reviewing", "cover", "uploading"]),
    );
    expect(r.reports).toEqual([
      expect.objectContaining({ task: "ideas", runs: 2 }),
    ]);
    expect(r.reports[0]).not.toHaveProperty("corrected");
  });

  test("names become ids, numbers the exact words, and the licence's credit is written by code", async () => {
    const r = await run({}, { answers: [answer(), answer()] });
    const [first, second, third] = (await r.done).output.options;
    expect(first!.pictures).toEqual([
      { from: { type: "visual", visual: PHOTO }, crop: WHOLE },
    ]);
    expect(first!.credit).toBe("Photo: A. Painter, CC BY 4.0");
    expect(first!.uses.facts).toEqual(["Git was first released in 2005."]);
    expect(script.sections[0]!.text).toContain(first!.uses.lines[0]);
    expect(second!.pictures[0]!.from).toEqual({ type: "drawing", scene: "s1" });
    expect(second!.credit).toBeNull();
    expect(third!.settings).toEqual({ keys: "l g" });
    expect(third!.firstWords).toBeNull();
  });

  test("the agent sees the pictures it may use, then its options large and small", async () => {
    const r = await run({}, { answers: [answer(), answer()] });
    await r.done;
    const [first, second] = r.tasks;
    // Photo, clip, drawing, the film's scenes; the page is no picture.
    expect(first!.images).toHaveLength(4);
    expect(second!.images).toHaveLength(6);
    expect(first!.kind).toBe("thumbnail");
    expect(first!.prompt).toContain(
      "`v1` (photo or picture, 1600×1200; image 1)",
    );
    expect(first!.prompt).toContain("`v2` (clip");
    expect(first!.prompt).not.toContain("`v3` (");
    expect(first!.prompt).toContain("`drawing s1` (image 3)");
    expect(first!.prompt).toContain(script.sections.at(-1)!.text);
    expect(first!.prompt).toContain("real child can be recognised");
    expect(first!.prompt).not.toContain("storage.example");
    expect(second!.prompt).toContain("Image 5: options 1, 2 and 3");
    expect(second!.prompt).toContain("Image 6: the same at 120 px");
  });

  test("a sober video is told so, a comment and the last videos are passed on", async () => {
    const recent = [{ title: "Before", layout: "quote", words: ["Never."] }];
    const plan = { ...input().plan, sober: true };
    const r = await run(
      { recent, plan, comment: "Quieter, please", styleMd: "Dry humour." },
      { answers: [answer(), answer()], lastFailure: "no JPEG" },
    );
    await r.done;
    const { prompt } = r.tasks[0]!;
    expect(prompt).toContain("This video is SOBER");
    expect(prompt).toContain('Before: `quote`, "Never."');
    expect(prompt).toContain("Quieter, please");
    expect(prompt).toContain("Dry humour.");
    expect(prompt).toContain("refused for this reason; fix it:\nno JPEG");
  });

  test("without pictures, or when they cannot be had, it still works", async () => {
    const plain = answer([
      { layout: "message", pictures: [] },
      { layout: "pattern", pictures: [] },
    ]);
    const none = await run(
      { visuals: [] },
      { answers: [plain, plain], noFilm: true },
    );
    await none.done;
    expect(none.tasks[0]!.prompt).toContain("this video has no picture");
    expect(none.phases).not.toContain("collecting");
    expect(none.tasks[0]!.images).toEqual([]);
  });
});

describe("the rules (issue #360)", () => {
  test.each<[string, ThumbnailAnswer, Partial<ThumbnailInput>]>([
    ["have the same layout", answer([{}, { layout: "banner" }]), {}],
    [
      "show the same picture",
      answer([
        {},
        { pictures: [picture("frame s1")] },
        {
          layout: "film-frame",
          pictures: [picture("v1")],
        },
      ]),
      {},
    ],
    ["have the same words", answer([{}, { words: ["stop"] }]), {}],
    [
      "characters; 16 fit there",
      answer([{ words: ["This is far too long"] }]),
      {},
    ],
    ['there is no picture "v7"', answer([{ pictures: [picture("v7")] }]), {}],
    [
      'there is no picture "frame s9"',
      answer([{ pictures: [picture("frame s9")] }]),
      {},
    ],
    ["77 is a number the video does not say", answer([{ words: ["77!"] }]), {}],
    [
      "the choice has the layout banner",
      answer(),
      { recent: [{ title: "Before", layout: "banner", words: ["Sold"] }] },
    ],
  ])("an answer that breaks one is told: %s", async (why, bad, over) => {
    const good = answer([], { choice: 2 });
    const r = await run(over, { answers: [bad, good] });
    await r.done;
    expect(r.tasks[1]!.prompt).toContain(why);
    expect(r.reports[0]!.corrected!.join()).toContain(why);
  });

  test("words that do not stand out from the picture are found on the image", async () => {
    const over = answer([
      { layout: "full-picture", settings: { ...NONE, side: "dark" } },
    ]);
    const r = await run({}, { answers: [over, answer()], grey: 235 });
    await r.done;
    expect(r.tasks[1]!.prompt).toContain(
      "option 1: “Stop!” does not stand out from the picture",
    );
  });

  test("a third run corrects what is still broken; after it the attempt fails, and says why", async () => {
    const bad = answer([{ words: ["77!"] }]);
    const saved = await run({}, { answers: [bad, bad, answer()] });
    expect((await saved.done).output.options[0]!.words).toEqual(["Stop!"]);
    const lost = await run({}, { answers: [bad, bad, bad] });
    await expect(lost.done).rejects.toMatchObject({
      reason: "invalid_output",
      message: expect.stringContaining("77 is a number"),
    });
    expect(lost.assets).toEqual([]);
  });

  test("a limit during the second look keeps three good options, and pauses otherwise", async () => {
    const kept = await run({}, { answers: [answer(), "limit"] });
    expect((await kept.done).output.options).toHaveLength(3);
    const bad = answer([{ words: ["77!"] }]);
    const paused = await run({}, { answers: [bad, "limit"] });
    await expect(paused.done).rejects.toMatchObject({ reason: "usage_limit" });
  });

  test("a second look that breaks a rule does not take the place of what was good", async () => {
    const r = await run(
      {},
      { answers: [answer(), answer([{ words: ["77!"] }])] },
    );
    expect((await r.done).output.options[0]!.words).toEqual(["Stop!"]);
  });
});

const idea = (over: Partial<ThumbnailIdea> = {}): ThumbnailIdea => ({
  idea: "An idea",
  why: "It stops one.",
  layout: "banner",
  settings: {},
  pictures: [{ from: { type: "visual", visual: PHOTO }, crop: WHOLE }],
  words: ["Stop!"],
  credit: "Photo: A. Painter, CC BY 4.0",
  uses: { facts: [], lines: [], scenes: [] },
  ...over,
});

describe("variants of one option", () => {
  const same: Partial<Option> = {
    layout: "banner",
    words: ["Stop!"],
    pictures: [picture("v1")],
  };
  test("may share its layout and its picture, but no two are the same", async () => {
    const three = answer([
      same,
      { ...same, words: ["Sold"] },
      { ...same, words: ["No!"] },
    ]);
    const twice = answer([same, same, { ...same, words: ["No!"] }]);
    const r = await run(
      {
        task: { type: "variants", of: idea() },
        comment: "Shorter",
        recent: [{ title: "Before", layout: "banner", words: ["Sold"] }],
      },
      { answers: [twice, three] },
    );
    const { output } = await r.done;
    expect(output.options.map((o) => o.words)).toEqual([
      ["Stop!"],
      ["Sold"],
      ["No!"],
    ]);
    expect(r.tasks[0]!.prompt).toContain("Write three VARIANTS");
    expect(r.tasks[0]!.prompt).toContain('"name":"v1"');
    expect(r.tasks[1]!.prompt).toContain("two variants are the same");
  });

  test("of an option with a drawing, or with a picture that is gone", async () => {
    const of = (from: ThumbnailIdea["pictures"][number]["from"]) =>
      run(
        {
          task: {
            type: "variants",
            of: idea({ pictures: [{ from, crop: WHOLE }] }),
          },
        },
        { answers: [answer(), answer()] },
      );
    const drawing = await of({ type: "drawing", scene: "s1" });
    await drawing.done;
    expect(drawing.tasks[0]!.prompt).toContain('"name":"drawing s1"');
    const gone = await of({ type: "visual", visual: ID(99) });
    await gone.done;
    expect(gone.tasks[0]!.prompt).toContain("a picture that is gone");
  });
});

describe("changed words", () => {
  const redraw = (): ThumbnailInput["task"] => ({
    type: "redraw",
    options: [
      { ...idea({ words: ["Sold out"] }), firstWords: ["Stop!"] },
      { ...idea({ layout: "poster" }), firstWords: null },
      { ...idea({ layout: "quote" }), firstWords: null },
    ],
    tip: { option: 1, reason: "It is clear." },
    choice: { option: 0, by: "owner" },
    approve: true,
  });

  test("are drawn with no agent, and the owner's choice stays", async () => {
    const r = await run({ task: redraw() });
    const { output, assetIds } = await r.done;
    expect(r.tasks).toEqual([]);
    expect(output.options[0]).toMatchObject({
      words: ["Sold out"],
      firstWords: ["Stop!"],
    });
    expect(output.choice).toEqual({ option: 0, by: "owner" });
    expect(output.tip.option).toBe(1);
    expect(assetIds).toHaveLength(6);
    expect(r.drawn).toHaveLength(6);
    expect(r.drawn[0]!.props.visuals[1]!.url).toBe(
      `https://storage.example/${PHOTO}`,
    );
  });

  test.each([
    ["not a 1080×1920 PNG", { png: png(540, 960) }],
    ["has no JPEG", { jpeg: Buffer.from("no") }],
    [
      "larger than 8 MB",
      { png: Buffer.concat([png(), Buffer.alloc(8_000_000)]) },
    ],
  ])("an image that is wrong fails the job: %s", async (why, files) => {
    const r = await run({ task: redraw() }, { files });
    await expect(r.done).rejects.toMatchObject({
      reason: "invalid_output",
      message: expect.stringContaining(why),
    });
    expect(r.assets).toEqual([]);
  });

  test("an input that is not one is refused for good", async () => {
    const r = await run({ title: "" });
    await expect(r.done).rejects.toMatchObject({ lasting: "bad_input" });
  });
});

test("words on a picture are measured where they stand", () => {
  const { blocks } = drawnThumbnail(
    idea({ layout: "full-picture" }),
    input().plan,
    DEFAULT_BRAND_KIT,
  );
  const ground = (grey: number) =>
    new Uint8Array(GROUND.width * GROUND.height * 3).fill(grey);
  expect(unreadable(blocks, ground(0))).toEqual([]);
  expect(unreadable(blocks, ground(240))).toHaveLength(1);
  // Bright only where no word is: the top of the image.
  const top = ground(0).fill(255, 0, GROUND.width * 100 * 3);
  expect(unreadable(blocks, top)).toEqual([]);
});

test("the worker has the handler only with a renderer for it", () => {
  const tools = {
    exec: (async () => undefined) as never,
    thumbnails: async () => {},
  };
  const none = Array(7).fill(undefined) as [];
  expect(createHandlers({}, ...none).thumbnail).toBeUndefined();
  expect(
    createHandlers({}, ...([...none, tools] as unknown as [])).thumbnail,
  ).toBeDefined();
});
