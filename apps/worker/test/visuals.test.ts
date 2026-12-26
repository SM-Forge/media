import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeCliRunner, execProcess, type Exec } from "@media/agents";
import {
  ResearchBrief,
  isSmallPicture,
  VISUAL_LIMITS,
  type AssetCreateRequest,
  type JobProgress,
  type VisualIdea,
} from "@media/schema";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  researchHandler,
  researchPrompt,
  scriptPrompt,
  type JobContext,
  type StudioClient,
} from "../src/index.js";
import {
  collectVisuals,
  worthTrying,
  type VisualTools,
} from "../src/visuals/collect.js";
import { freeLicence } from "../src/visuals/licences.js";
import { VisualProblem } from "../src/visuals/problem.js";
import type { PublicWeb } from "../src/visuals/web.js";
import { claudeReplay, fixture } from "./helpers.js";

// V12-22, PRD FR-RS-2: real things to show, with a licence read at the source.

const idea = (over: Partial<VisualIdea>): VisualIdea => ({
  kind: "image",
  shows: "A tank",
  url: "https://commons.wikimedia.org/wiki/File:Tank.jpg",
  quote: null,
  ...over,
});

describe("licences", () => {
  test.each([
    ["pd", "Public domain"],
    ["PD-USGov", "Public domain"],
    ["pdm 1.0", "Public domain"],
    ["cc0", "CC0"],
    ["cc-zero", "CC0"],
    ["CC BY 4.0", "CC BY 4.0"],
    ["by 2.0", "CC BY 2.0"],
    ["cc-by-3.0-de", "CC BY 3.0 DE"],
  ])("%s is free", (code, name) => expect(freeLicence(code)?.name).toBe(name));
  test.each([
    "cc-by-sa-4.0",
    "by-sa 2.0",
    "cc-by-sa-3.0-de",
    "by-nc 2.0",
    "cc-by-nd-4.0",
    "cc-by-nc-sa-4.0",
    "gfdl",
    "",
    "fair use",
  ])("%s is not", (code) => expect(freeLicence(code)).toBeUndefined());
});

let workdir: string;
let created: AssetCreateRequest[];
let uploads: Uint8Array[];
let phases: JobProgress[];
const ctx = (signal = new AbortController().signal): JobContext => ({
  workdir,
  runtime: "linux-cpu",
  signal,
  report: (p) => void phases.push(p),
  studio: {
    createAsset: async (request: AssetCreateRequest) => {
      created.push(request);
      return {
        assetId: `6f1c1b7e-0000-4000-8000-${String(created.length).padStart(12, "0")}`,
        uploadUrl: "https://r2.example/put",
      };
    },
    upload: async (_url: string, bytes: Uint8Array) => void uploads.push(bytes),
  } as unknown as StudioClient,
});
beforeEach(async () => {
  workdir = await mkdtemp(join(tmpdir(), "visuals-"));
  created = [];
  uploads = [];
  phases = [];
});
afterEach(() => rm(workdir, { recursive: true, force: true }));

const JPEG = Buffer.from("ffd8ffe000104a464946000101000001", "hex");
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const MP4 = Buffer.from("0000001c667479706d70343200000000", "hex");

const commons = (license: string, over = {}) => ({
  query: {
    pages: [
      {
        imageinfo: [
          {
            url: "https://upload.wikimedia.org/Tank.tif",
            thumburl: "https://upload.wikimedia.org/1920px-Tank.jpg",
            mime: "image/tiff",
            descriptionurl: "https://commons.wikimedia.org/wiki/File:Tank.jpg",
            extmetadata: {
              License: { value: license },
              Artist: { value: '<a href="x">Ann &amp; Co</a>' },
            },
            ...over,
          },
        ],
      },
    ],
  },
});
const nasa = (
  over = {},
  files = ["~orig.jpg", "~large.jpg", "~thumb.jpg"],
) => ({
  "images-api.nasa.gov/search": {
    collection: {
      items: [
        {
          data: [
            { nasa_id: "PIA1", title: "Mars", photographer: "JPL", ...over },
          ],
        },
      ],
    },
  },
  "images-api.nasa.gov/asset": {
    collection: {
      items: files.map((f) => ({
        href: `http://images-assets.nasa.gov/PIA1${f}`,
      })),
    },
  },
});

/** The web as `answers` (by the start of the address) and one file; ffmpeg as a copy of a given size. */
function tools(
  answers: Record<string, unknown>,
  {
    file = JPEG as Buffer,
    size = [1920, 1080],
    photograph = undefined as VisualTools["photograph"] | undefined,
  } = {},
) {
  const saved: string[] = [];
  const commands: string[][] = [];
  const web = {
    json: async (url: string) => {
      const key = Object.keys(answers).find((k) =>
        url.startsWith(`https://${k}`),
      );
      if (!key) throw new VisualProblem("the site was not found");
      return answers[key];
    },
    save: async (url: string, path: string) => {
      saved.push(url);
      await writeFile(path, file);
    },
  } as unknown as PublicWeb;
  const exec: Exec = async ({ command, args, cwd }) => {
    commands.push([command, ...args]);
    if (command === "ffmpeg") await writeFile(join(cwd, args.at(-1)!), "clean");
    return {
      code: 0,
      stdout: JSON.stringify({
        streams: [{ width: size[0], height: size[1] }],
        format: { duration: "12.5" },
      }),
      stderr: "",
      timedOut: false,
      durationMs: 1,
    };
  };
  const value: VisualTools = {
    exec,
    web,
    photograph:
      photograph ??
      (async () => {
        throw new Error("no browser");
      }),
  };
  return { value, saved, commands };
}
const collect = (ideas: VisualIdea[], t: { value: VisualTools }) =>
  collectVisuals(ideas, "6f1c1b7e-0000-4000-8000-000000000001", ctx(), t.value);

describe("collecting", () => {
  test("a Commons image: its licence and author from the source, a clean copy stored", async () => {
    const t = tools({ "commons.wikimedia.org": commons("cc-by-4.0") });
    const { visuals, leftOut } = await collect([idea({})], t);
    expect(leftOut).toEqual([]);
    expect(visuals).toEqual([
      {
        kind: "image",
        shows: "A tank",
        assetId: "6f1c1b7e-0000-4000-8000-000000000001",
        source: "https://commons.wikimedia.org/wiki/File:Tank.jpg",
        licence: "CC BY 4.0",
        licenceUrl: "https://creativecommons.org/licenses/by/4.0/",
        credit: "Ann & Co",
        width: 1920,
        height: 1080,
      },
    ]);
    // The usable copy, not the TIFF.
    expect(t.saved).toEqual(["https://upload.wikimedia.org/1920px-Tank.jpg"]);
    expect(created[0]).toMatchObject({ kind: "visual", mime: "image/jpeg" });
    // ffmpeg may open that one file only.
    for (const command of t.commands)
      expect(command.join(" ")).toContain("-protocol_whitelist file");
  });

  test.each([
    ["cc-by-nc-4.0", {}],
    ["", {}],
    [
      "cc-by-4.0",
      {
        extmetadata: {
          NonFree: { value: "true" },
          License: { value: "cc-by-4.0" },
        },
      },
    ],
  ])("a Commons file under %j %j is left out", async (license, over) => {
    const t = tools({ "commons.wikimedia.org": commons(license, over) });
    const { visuals, leftOut } = await collect([idea({})], t);
    expect(visuals).toEqual([]);
    expect(leftOut).toEqual([
      { kind: "image", shows: "A tank", why: "its licence does not allow it" },
    ]);
    expect(t.saved).toEqual([]);
  });

  test.each([
    [
      "<span>Unknown author</span><span>Unknown author</span>",
      "Unknown author",
    ],
    [
      '" Joe Smith " (Uploader of original was Jo at en.wikipedia)',
      "Joe Smith",
    ],
    ["Ann Lee", "Ann Lee"],
  ])("the author %s is credited as %s", async (value, name) => {
    const t = tools({
      "commons.wikimedia.org": commons("pd", {
        extmetadata: { License: { value: "pd" }, Artist: { value } },
      }),
    });
    expect((await collect([idea({})], t)).visuals[0]!.credit).toBe(name);
  });

  test("Commons is known by its other addresses too", async () => {
    const t = tools({ "commons.wikimedia.org": commons("pd") });
    const { visuals } = await collect(
      [
        "https://en.wikipedia.org/wiki/File:Tank.jpg",
        "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Tank.jpg/800px-Tank.jpg",
      ].map((url) => idea({ url })),
      t,
    );
    expect(visuals.map((v) => v.licence)).toEqual([
      "Public domain",
      "Public domain",
    ]);
  });

  test("NASA: the large file, credited; a claim of others leaves it out", async () => {
    const url = "https://images.nasa.gov/details/PIA1";
    const t = tools(nasa());
    const { visuals } = await collect([idea({ url })], t);
    expect(visuals[0]).toMatchObject({ credit: "NASA, JPL", source: url });
    expect(t.saved[0]).toContain("~large.jpg");
    const claimed = await collect(
      [idea({ url })],
      tools(nasa({ description: "Copyright 2020 Somebody" })),
    );
    expect(claimed.leftOut[0]!.why).toBe("its licence does not allow it");
    const empty = await collect(
      [idea({ url })],
      tools(nasa({}, ["~thumb.jpg"])),
    );
    expect(empty.leftOut[0]!.why).toContain("does not exist");
  });

  test("Openverse: the licence of its record", async () => {
    const id = "f59376d2-7ced-4329-9688-444ad6481758";
    const record = (license: string) => ({
      "api.openverse.org": {
        url: "https://live.staticflickr.com/1.jpg",
        license,
        license_version: "2.0",
        creator: "Bo",
        foreign_landing_url: "https://www.flickr.com/photos/1",
      },
    });
    const url = `https://openverse.org/image/${id}`;
    const { visuals } = await collect([idea({ url })], tools(record("by")));
    expect(visuals[0]).toMatchObject({
      licence: "CC BY 2.0",
      credit: "Bo",
      source: "https://www.flickr.com/photos/1",
    });
    const no = await collect([idea({ url })], tools(record("by-nc")));
    expect(no.visuals).toEqual([]);
  });

  test("a clip is cut, silent and measured", async () => {
    const t = tools(nasa({}, ["~large.mp4"]), { file: MP4 });
    const { visuals } = await collect(
      [idea({ kind: "video", url: "https://images.nasa.gov/details/PIA1" })],
      t,
    );
    expect(visuals[0]).toMatchObject({ kind: "video", durationMs: 12_500 });
    expect(created[0]!.mime).toBe("video/mp4");
    const ffmpeg = t.commands.find(([c]) => c === "ffmpeg")!.join(" ");
    expect(ffmpeg).toContain("-t 30 -an");
  });

  test.each([
    [{ file: Buffer.from("<html>not a picture") }, "not a picture"],
    [{ file: MP4 }, "not a picture"],
    [{ size: [500, 300] }, "too small"],
  ])("%j is left out", async (over, why) => {
    const t = tools({ "commons.wikimedia.org": commons("pd") }, over);
    expect((await collect([idea({})], t)).leftOut[0]!.why).toContain(why);
  });

  test("a small picture is kept, for a card (V12-36)", async () => {
    const t = tools(
      { "commons.wikimedia.org": commons("pd") },
      { size: [500, 400] },
    );
    const { visuals } = await collect([idea({})], t);
    expect(isSmallPicture(visuals[0]!)).toBe(true);
  });

  test("a PNG stays one; a logo is a free drawing by its exact name", async () => {
    const t = tools({ "commons.wikimedia.org": commons("pd") }, { file: PNG });
    const { visuals, leftOut } = await collect(
      [
        idea({}),
        idea({ kind: "logo", shows: "The PostgreSQL logo", url: null }),
        idea({ kind: "logo", shows: "Nobody Corp", url: null }),
        idea({ kind: "logo", shows: "the logo", url: null }),
      ],
      t,
    );
    expect(created.map((c) => c.mime).sort()).toEqual([
      "image/png",
      "image/svg+xml",
    ]);
    expect(visuals[1]).toMatchObject({ kind: "logo", credit: "PostgreSQL" });
    const svg = uploads.map((u) => new TextDecoder().decode(u));
    expect(svg.some((s) => s.startsWith("<svg"))).toBe(true);
    expect(leftOut).toHaveLength(2);
  });

  test("a page: its picture, the words and their place", async () => {
    const place = { x: 0.1, y: 0.3, width: 0.5, height: 0.02 };
    const asked: (string | null)[] = [];
    const t = tools(
      {},
      {
        photograph: async ({ cwd, name, quote }) => {
          asked.push(quote);
          const path = join(cwd, `${name}.jpg`);
          await writeFile(path, "picture");
          return {
            path,
            width: 1290,
            height: 2580,
            highlights: quote ? [place] : [],
          };
        },
      },
    );
    const { visuals } = await collect(
      [
        idea({
          kind: "page",
          url: "https://www.a.test/x",
          quote: " two  words ",
        }),
        idea({ kind: "page", url: "https://b.test/" }),
      ],
      t,
    );
    expect(asked).toEqual(["two words", null]);
    expect(visuals[0]).toMatchObject({
      credit: "a.test",
      licence: "Short view of the source page",
      quote: "two words",
      highlights: [place],
    });
    expect(visuals[1]).not.toHaveProperty("quote");
  });

  test("whatever fails is left out in plain words, and the rest goes on", async () => {
    const t = tools({ "commons.wikimedia.org": commons("pd") });
    const { visuals, leftOut } = await collect(
      [
        idea({ kind: "page", url: "https://a.test/" }),
        idea({ url: "https://press.example/photo", shows: "A press photo" }),
        idea({ url: null, shows: "No address" }),
        idea({
          url: "https://en.wikipedia.org/wiki/File:%E0%A4%A",
          shows: "Bad",
        }),
        idea({}),
      ],
      t,
    );
    expect(visuals).toHaveLength(1);
    expect(leftOut.map((l) => l.why)).toEqual([
      "it could not be fetched",
      "nothing there states a licence we can check",
      "it has no web address",
      "the file does not exist there",
    ]);
  });

  test("each idea once, within the limits", () => {
    const pages = Array.from({ length: 8 }, (_, i) =>
      idea({ kind: "page", url: `https://a.test/${i}` }),
    );
    expect(worthTrying(pages)).toHaveLength(VISUAL_LIMITS.pages);
    expect(
      worthTrying([idea({}), idea({}), idea({ shows: " " })]),
    ).toHaveLength(1);
    const many = Array.from({ length: 30 }, (_, i) =>
      idea({ url: `https://a.test/${i}` }),
    );
    expect(worthTrying(many)).toHaveLength(VISUAL_LIMITS.ideas);
  });

  test("a cancelled job stops", async () => {
    const stop = new AbortController();
    stop.abort(new Error("cancelled"));
    await expect(
      collectVisuals([idea({})], "j", ctx(stop.signal), tools({}).value),
    ).rejects.toThrow("cancelled");
  });
});

describe("the research with what it would show", () => {
  const input = {
    title: "Git aliases",
    topic: { type: "text", text: "git aliases that save typing" },
    language: "en",
    agentOrder: ["claude-cli"],
    comment: null,
  } as const;
  const job = {
    id: "6f1c1b7e-0000-4000-8000-000000000001",
    kind: "research",
    stepId: "6f1c1b7e-0000-4000-8000-000000000002",
    stepVersion: 1,
    attempt: 1,
    input,
  } as const;

  test("the brief carries the visuals, not the ideas; its files belong to the job", async () => {
    const brief = (await fixture("research/text-brief")) as object;
    const runner = new ClaudeCliRunner(
      claudeReplay({
        ...brief,
        visualIdeas: [idea({}), idea({ url: "https://press.example/1" })],
      }),
    );
    const t = tools({ "commons.wikimedia.org": commons("pd") });
    const result = await researchHandler({ "claude-cli": runner }, t.value)(
      { ...job, input: { ...input, agentOrder: ["claude-cli"] } },
      ctx(),
    );
    const out = ResearchBrief.parse(result.output);
    expect(out.visuals).toHaveLength(1);
    expect(out.leftOut).toHaveLength(1);
    expect(out).not.toHaveProperty("visualIdeas");
    expect(result.assetIds).toEqual([out.visuals![0]!.assetId]);
    expect(phases.at(-1)).toEqual({ phase: "collecting" });
    expect((await readdir(workdir)).length).toBeGreaterThan(0);
  });

  test("no footage with a recognisable child is proposed, a kept one neither (V12-53)", () => {
    const prompt = researchPrompt({ ...input, agentOrder: ["claude-cli"] });
    expect(prompt).toContain("in which a real child can be recognised");
    expect(prompt).toContain("when in doubt, it counts");
    expect(prompt).toContain("not even one your previous version had");
    expect(prompt).toContain(
      "(the object, the place, hands, people from behind)",
    );
    expect(prompt).toContain("A subject about children (school, toys, health)");
  });

  test("the agent is told where free files are; the script does not read them yet", async () => {
    const prompt = researchPrompt({ ...input, agentOrder: ["claude-cli"] });
    for (const place of [
      "commons.wikimedia.org",
      "openverse",
      "images.nasa.gov",
    ])
      expect(prompt).toContain(place);
    const brief = ResearchBrief.parse({
      ...((await fixture("research/text-brief")) as object),
      visuals: [],
      leftOut: [{ kind: "image", shows: "A press photo", why: "no licence" }],
    });
    expect(
      scriptPrompt({
        title: "t",
        language: "en",
        brief,
        styleMd: "",
        ctaKeyword: "GIT",
        agentOrder: ["claude-cli"],
        comment: null,
      }),
    ).not.toContain("press photo");
  });
});

// The real ffmpeg, where it is installed: the filters have to be right.
const ffmpeg = await execProcess({
  command: "ffmpeg",
  args: ["-version"],
  stdin: "",
  cwd: tmpdir(),
  timeoutMs: 10_000,
  env: { PATH: process.env.PATH ?? "" },
}).then(
  (r) => r.code === 0,
  () => false,
);
test.skipIf(!ffmpeg)("the real ffmpeg shrinks a large picture", async () => {
  const { mediaFile } = await import("../src/visuals/files.js");
  const make = join(workdir, "big.jpg");
  await execProcess({
    command: "ffmpeg",
    args: [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=red:s=4000x3001",
      "-frames:v",
      "1",
      make,
    ],
    stdin: "",
    cwd: workdir,
    timeoutMs: 20_000,
    env: { PATH: process.env.PATH ?? "" },
  });
  const { copyFile } = await import("node:fs/promises");
  const web = {
    save: (_: string, path: string) => copyFile(make, path),
  } as unknown as PublicWeb;
  expect(
    await mediaFile(
      { exec: execProcess, web },
      "image",
      "https://a.test/",
      workdir,
      "v",
      new AbortController().signal,
    ),
  ).toMatchObject({ width: 2560, mime: "image/jpeg" });
});
