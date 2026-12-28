import * as pictureChecks from "../src/checks/picture.js";
import * as textChecks from "../src/checks/texts.js";
import * as filmChecks from "../src/checks/film.js";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Exec, ProcessRequest } from "@media/agents";
import { DEFAULT_BRAND_KIT } from "@media/scenes";
import {
  FinalOutput,
  generateLook,
  narration,
  StoryboardOutput,
  type ClaimedJob,
  type JobPhase,
  type ScriptOutput,
  type StoryboardPlan,
} from "@media/schema";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import {
  chromeModeFor,
  createHandlers,
  finalHandler,
  JobFailure,
  moovFirst,
  mp4Issues,
  type FinalReport,
  type JobContext,
  type Probe,
  type Render,
  type RenderRequest,
  type StudioClient,
} from "../src/index.js";
import { fixture } from "./helpers.js";

// V1-20: the final render (PRD FR-RD-2) is checked against TRD §8. The
// ffprobe and EBU R128 outputs are recorded from a real render
// (test/fixtures/final/README.md); final.render.test.ts runs the real one.

let workdir: string;
let probe: Probe;
let ebur: string;
let script: ScriptOutput;
let input: Record<string, unknown>;
beforeAll(async () => {
  workdir = await mkdtemp(join(tmpdir(), "final-job-"));
  probe = (await fixture("final/ffprobe")) as Probe;
  ebur = await readFile(
    new URL("./fixtures/final/ebur128.txt", import.meta.url),
    "utf8",
  );
  script = (await fixture("script/en-script")) as ScriptOutput;
  const heard = (
    (await fixture("voice/whisper-en")) as {
      transcription: { text: string; offsets: { from: number; to: number } }[];
    }
  ).transcription.filter((t) => /\w/.test(t.text));
  input = {
    plan: StoryboardOutput.parse(await fixture("storyboard/plan")).plan,
    script,
    voice: {
      audioAssetId: "6f1c1b7e-0000-4000-8000-0000000000a1",
      durationMs: 42_106,
      integratedLufs: -14.3,
      longestGapMs: 357,
      words: narration(script)
        .split(" ")
        .map((text, i) => ({
          text,
          startMs: heard[i]!.offsets.from,
          endMs: heard[i]!.offsets.to,
          highlight: false,
        })),
    },
    brandKit: DEFAULT_BRAND_KIT,
    zone: { top: 260, bottom: 420, left: 90, right: 150 },
  };
});
afterAll(() => rm(workdir, { recursive: true, force: true }));

const failure = async (p: Promise<unknown>) => {
  const error = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(JobFailure);
  return error as JobFailure;
};
const streams = (over: Record<string, unknown>[]): Probe => ({
  ...probe,
  streams: probe.streams!.map((s, i) => ({ ...s, ...over[i] })),
});

describe("TRD §8 checks", () => {
  test("the recorded render passes", () => {
    expect(mp4Issues(probe, true)).toEqual([]);
  });
  test("each deviation is named", () => {
    expect(
      mp4Issues(
        streams([
          {
            width: 720,
            height: 1280,
            r_frame_rate: "25/1",
            pix_fmt: "yuvj420p",
            color_space: undefined,
          },
          { sample_rate: "44100", channels: 1 },
        ]),
        false,
      ),
    ).toEqual([
      "the video is 720×1280, not 1080×1920",
      "the frame rate is 25/1, not 30/1",
      "the video is h264 yuvj420p, not h264 yuv420p",
      "color_space is unset, not bt709",
      "the audio is aac 44100 Hz × 1, not aac 48000 Hz stereo",
      "the moov atom is not at the start (+faststart)",
    ]);
    expect(mp4Issues({ streams: [] }, true)).toEqual([
      "the file has no video stream",
    ]);
    expect(mp4Issues({ streams: [probe.streams![0]!] }, true)).toEqual([
      "the file has no audio stream",
    ]);
  });
  test("+faststart: moov before mdat", async () => {
    const file = (name: string, text: string) =>
      writeFile(join(workdir, name), Buffer.from(text, "latin1"));
    await file("fast.mp4", "....ftyp....moov....mdat....");
    await file("slow.mp4", "....ftyp....mdat....moov....");
    await file("bare.mp4", "....ftyp....");
    expect(await moovFirst(join(workdir, "fast.mp4"))).toBe(true);
    expect(await moovFirst(join(workdir, "slow.mp4"))).toBe(false);
    expect(await moovFirst(join(workdir, "bare.mp4"))).toBe(false);
  });
  test("Chrome for Testing on macOS, the headless shell elsewhere (T4 finding 1)", () => {
    expect(chromeModeFor("darwin")).toBe("chrome-for-testing");
    expect(chromeModeFor("linux")).toBe("headless-shell");
  });
});

const MP4 = new TextEncoder().encode("....ftyp....moov....mdat....");
const ASSET = "6f1c1b7e-0000-4000-8000-0000000000f1";
const SOUND = "6f1c1b7e-0000-4000-8000-0000000000e1";
const job = (payload: unknown): ClaimedJob => ({
  id: "6f1c1b7e-0000-4000-8000-000000000041",
  kind: "final",
  stepId: "6f1c1b7e-0000-4000-8000-000000000042",
  stepVersion: 1,
  attempt: 1,
  input: payload,
});

/** FFmpeg and ffprobe as recorded; the remux writes the MP4 the checks read. */
function tools(
  over: {
    probe?: Probe;
    ebur?: string;
    /** The film as it is measured (V14-7): a frame, and how loud it is. */
    measured?: { frame: Uint8Array; frames?: number };
  } = {},
) {
  const calls: ProcessRequest[] = [];
  const exec: Exec = async (request) => {
    calls.push(request);
    const out = {
      code: 0,
      stdout: "",
      stderr: "",
      timedOut: false,
      durationMs: 5,
    };
    if (request.args.at(-1) === "mix.wav" && request.command === "ffprobe")
      return { ...out, stdout: "42.1" };
    if (request.command === "ffprobe")
      return { ...out, stdout: JSON.stringify(over.probe ?? probe) };
    if (request.args.some((a) => a.includes("ebur128=peak=true")))
      return { ...out, stderr: over.ebur ?? ebur };
    const made = request.args.at(-1)!;
    // The voice and the sounds as samples: a second of silence.
    if (made.endsWith(".f32"))
      await writeFile(join(request.cwd, made), new Uint8Array(48_000 * 2 * 4));
    if (made === "broken.pcm") {
      const { frame, frames = 1_264 } = over.measured!;
      await writeFile(
        join(request.cwd, "broken.grey"),
        Buffer.concat(Array.from({ length: frames }, () => frame)),
      );
      const loud = new Int16Array(43 * 8_000).fill(8_000);
      await writeFile(join(request.cwd, made), new Uint8Array(loud.buffer));
    }
    if (made === "louder.wav") await writeFile(join(request.cwd, made), "");
    if (request.args.at(-1) === "final.mp4")
      await writeFile(join(request.cwd, "final.mp4"), MP4);
    return out;
  };
  return Object.assign(exec, { calls });
}
function studio() {
  const calls = {
    create: [] as unknown[],
    upload: [] as unknown[],
    download: [] as string[],
  };
  const client = {
    assetUrl: async (id: string) => `http://storage/${id}`,
    download: async (url: string) => {
      calls.download.push(url);
      return new Uint8Array(4);
    },
    createAsset: async (r: unknown) => {
      calls.create.push(r);
      return { assetId: ASSET, uploadUrl: "http://storage/put" };
    },
    upload: async (url: string, body: Uint8Array, mime: string) => {
      calls.upload.push([url, body.byteLength, mime]);
    },
  } as unknown as StudioClient;
  return { client, calls };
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

describe("a film that is measured (V14-7, FR-RD-4)", () => {
  /** Stripes: every block of the picture has something in it. */
  const frame = Uint8Array.from({ length: 108 * 192 }, (_, i) =>
    (i % 108) % 8 < 4 ? 40 : 200,
  );
  const viewer = {
    check: "text" as const,
    atMs: 100,
    what: "“X” is cut off.",
    redo: "storyboard" as const,
  };
  const make = async (measure: boolean, dark = false) => {
    const viewed = vi
      .spyOn(filmChecks, "checkFilm")
      .mockResolvedValue({ ran: ["text"], findings: [{ ...viewer }] });
    const drop = vi.fn();
    const exec = tools({
      measured: { frame: dark ? new Uint8Array(108 * 192) : frame },
    });
    const { client } = studio();
    const { output } = await finalHandler({
      exec,
      render: async () => ({ keep: vi.fn(), drop }),
    })(
      job({ ...input, check: true, ...(measure && { measure: true }) }),
      ctx(client),
    );
    const looked = viewed.mock.calls.length;
    viewed.mockRestore();
    return { output: FinalOutput.parse(output), looked, drop };
  };

  test("a whole one says so, with what of the rest is a fault", async () => {
    const { output, drop } = await make(true);
    expect(output.broken).toEqual([]);
    expect(output.checks!.findings).toEqual([viewer]);
    expect(drop).not.toHaveBeenCalled();
  });
  test("a broken one says where; it is not looked at further, and none of it is kept for the next", async () => {
    const { output, looked, drop } = await make(true, true);
    expect(output.broken).toEqual([{ what: "black", atMs: 0 }]);
    expect(output.checks).toBeUndefined();
    expect(looked).toBe(0);
    expect(drop).toHaveBeenCalled();
  });
  test("an older Studio gets neither", async () => {
    const { output } = await make(false);
    expect(output.broken).toBeUndefined();
    expect(output.checks!.findings).toEqual([{ ...viewer, redo: undefined }]);
  });
});

describe("the final job", () => {
  test("gives the scenes the pictures they show, and no others (V12-25)", async () => {
    const visual = (assetId: string) => ({
      kind: "image",
      assetId,
      shows: "The tank",
      source: "https://commons.wikimedia.org/wiki/File:Tank.jpg",
      licence: "CC0",
      credit: null,
      width: 1600,
      height: 2400,
    });
    const shown = "6f1c1b7e-0000-4000-8000-0000000000b1";
    const plan = structuredClone(input.plan) as StoryboardPlan;
    plan.scenes[0] = {
      ...plan.scenes[0]!,
      scene: "photo@1",
      props: {
        visual: shown,
        cutout: false,
        focus: null,
        title: null,
        label: null,
        stamp: null,
      },
    };
    const requests: RenderRequest[] = [];
    await finalHandler({
      exec: tools(),
      render: async (r) => void requests.push(r),
    })(
      job({
        ...input,
        plan,
        visuals: [
          visual(shown),
          visual("6f1c1b7e-0000-4000-8000-0000000000b2"),
        ],
      }),
      ctx(studio().client),
    );
    expect(requests[0]!.inputProps.visuals).toEqual([
      { ...visual(shown), url: `http://storage/${shown}` },
    ]);
  });

  test("composes the preview's storyboard, renders, remuxes, checks, then uploads the MP4", async () => {
    phases = [];
    const requests: RenderRequest[] = [];
    const render: Render = async (r) => {
      requests.push(r);
      r.onPercent!(50);
    };
    const exec = tools();
    const { client, calls } = studio();
    const result = await finalHandler({ exec, render })(
      job({
        ...input,
        sounds: [{ assetId: SOUND, startMs: 900, durationMs: 400, gainDb: -8 }],
      }),
      ctx(client),
    );

    expect(phases).toEqual(["rendering", "mixing", "checking", "uploading"]);
    expect(requests).toHaveLength(1);
    const props = requests[0]!.inputProps;
    // The pictures are rendered silent; the voice and the sounds are mixed apart.
    expect(props.audioSrc).toBeNull();
    expect(calls.download).toEqual([
      "http://storage/6f1c1b7e-0000-4000-8000-0000000000a1",
      `http://storage/${SOUND}`,
    ]);
    expect(props.storyboard.scenes).toHaveLength(12);
    expect(props.storyboard.scenes.at(-1)!.endMs).toBe(42_106);
    expect(props.zone).toEqual(input.zone);
    expect(props.avatar).toBeNull();
    expect(requests[0]!.output).toBe(join(workdir, "render.mp4"));
    const joined = exec.calls.find((c) => c.args.at(-1) === "final.mp4")!;
    expect(joined.args.join(" ")).toContain("-map 0:v:0 -map 1:a:0");
    expect(joined.args).toEqual(
      expect.arrayContaining([
        "-movflags",
        "+faststart",
        "-ar",
        "48000",
        "-ac",
        "2",
      ]),
    );
    expect(result).toEqual({
      output: {
        videoAssetId: ASSET,
        durationMs: 42_176,
        integratedLufs: -14,
        truePeakDb: -10.2,
      },
      assetIds: [ASSET],
    });
    expect(calls.create).toEqual([
      {
        kind: "final",
        bytes: MP4.byteLength,
        sha256: createHash("sha256").update(MP4).digest("hex"),
        mime: "video/mp4",
        jobId: job(null).id,
      },
    ]);
    expect(calls.upload).toEqual([
      ["http://storage/put", MP4.byteLength, "video/mp4"],
    ]);
  });

  test("says what a viewer would notice, when the Studio asks (V12-46)", async () => {
    const said: FinalReport[] = [];
    const final = finalHandler({
      exec: tools(),
      render: async () => undefined,
      say: (report) => void said.push(report),
    });
    const result = await final(
      job({ ...input, check: true }),
      ctx(studio().client),
    );
    // Without a speech model, and with no picture in the recording: the film is kept.
    expect(FinalOutput.parse(result.output).checks!.ran).toEqual(["sound"]);
    expect(said[0]).toMatchObject({
      viewing: expect.any(Number),
      unable: [
        "words: WHISPER_MODEL is not set",
        expect.stringMatching(/^picture: .*small\.rgb/),
        "text: the render reported no texts",
      ],
    });
  });

  test.each([
    { check: true, ran: ["picture", "text"], findings: [], result: "keep" },
    {
      check: true,
      ran: ["picture", "text"],
      findings: ["picture"],
      result: "drop",
    },
    {
      check: true,
      ran: ["picture", "text"],
      findings: ["text"],
      result: "keep",
    },
    {
      check: true,
      ran: ["picture", "text"],
      findings: ["picture", "text"],
      result: "drop",
    },
    { check: true, ran: ["picture"], findings: [], result: "skip" },
    { check: false, ran: [], findings: [], result: "skip" },
  ] as const)(
    "stores parts unless the picture has a finding (V12-69: $result)",
    async ({ check, ran, findings, result }) => {
      const spy = vi.spyOn(filmChecks, "checkFilm").mockResolvedValue({
        ran: [...ran],
        findings: findings.map((check) => ({
          check,
          atMs: 0,
          what: "A fault",
        })),
      });
      const keep = vi.fn(),
        drop = vi.fn();
      try {
        await finalHandler({
          exec: tools(),
          render: async () => ({ keep, drop }),
        })(job({ ...input, check }), ctx(studio().client));
        expect(keep).toHaveBeenCalledTimes(Number(result === "keep"));
        expect(drop).toHaveBeenCalledTimes(Number(result === "drop"));
      } finally {
        spy.mockRestore();
      }
    },
  );
  test("the film reports its texts only when they are checked (V12-47)", async () => {
    const asked: boolean[] = [];
    const said: FinalReport[] = [];
    const final = finalHandler({
      exec: tools(),
      // The parts of a film are drawn side by side: in no order.
      render: async ({ onTexts }) => {
        asked.push(onTexts !== undefined);
        for (const frame of [5, 0]) onTexts?.({ frame, texts: [] });
      },
      say: (report) => void said.push(report),
    });
    await final(job(input), ctx(studio().client));
    await final(job({ ...input, check: true }), ctx(studio().client));
    expect(asked).toEqual([false, true]);
    // It got as far as the film itself, which the recording does not have.
    expect(said[1]!.unable!.at(-1)).toMatch(/^text: .*half\.rgb/);
  });

  test("the channel's avatar reaches the render (FR-AV-1, V11-02c)", async () => {
    const requests: RenderRequest[] = [];
    const look = generateLook("presenter", {
      accent: "#3d5afe",
      fg: "#16181d",
    });
    await finalHandler({
      exec: tools(),
      render: async (r) => {
        requests.push(r);
      },
    })(job({ ...input, avatar: look }), ctx(studio().client));
    expect(requests[0]!.inputProps.avatar).toEqual(look);
    expect(requests[0]!.inputProps.presenter).toBe(false);
    await finalHandler({
      exec: tools(),
      render: async (r) => {
        requests.push(r);
      },
    })(job({ ...input, avatar: look, presenter: true }), ctx(studio().client));
    expect(requests[1]!.inputProps.presenter).toBe(true);
  });

  test("a failed render is tried once more; two failures fail the job", async () => {
    let attempts = 0;
    const times = { load: 3, open: 1, parts: [], join: 1, gaps: [] };
    const flaky: Render = async ({ onTimes }) => {
      attempts += 1;
      onTimes!(times);
      if (attempts === 1) throw new Error("delayRender timed out at frame 702");
    };
    const said: FinalReport[] = [];
    const say = (report: FinalReport) => void said.push(report);
    await finalHandler({ exec: tools(), render: flaky, say })(
      job(input),
      ctx(studio().client),
    );
    expect(attempts).toBe(2);
    // V12-42: the first failure is not hidden any more.
    expect(said).toEqual([
      {
        jobId: job(null).id,
        downloads: expect.any(Number),
        renders: [times, times],
        firstFailure: "delayRender timed out at frame 702",
        mix: expect.any(Number),
        check: expect.any(Number),
        upload: expect.any(Number),
      },
    ]);

    const broken: Render = async () => {
      throw new Error("Chrome crashed");
    };
    const error = await failure(
      finalHandler({ exec: tools(), render: broken, say })(
        job(input),
        ctx(studio().client),
      ),
    );
    expect([error.reason, error.message]).toEqual([
      "error",
      "the render failed twice: Chrome crashed / Chrome crashed",
    ]);
    // A job that fails says what it knows.
    expect(said[1]).toMatchObject({ firstFailure: "Chrome crashed" });
    expect(said[1]).not.toHaveProperty("mix");
  });

  // V12-59: what is kept could be why the first try failed.
  test.each([
    [true, [true, true]],
    [false, [false, undefined]],
    [undefined, [undefined, undefined]],
  ])(
    "the renderer hears whether to draw everything again (%s)",
    async (redraw, heard) => {
      const asked: (boolean | undefined)[] = [];
      await finalHandler({
        exec: tools(),
        render: async (r) => {
          if (asked.push(r.redraw) === 1) throw new Error("no join");
        },
      })(job({ ...input, redraw }), ctx(studio().client));
      expect(asked).toEqual(heard);
    },
  );

  test("a cancelled render is not tried again, and nothing runs after it (FR-PL-10)", async () => {
    const abort = new AbortController();
    let attempts = 0;
    const stopped: Render = async ({ signal }) => {
      attempts += 1;
      abort.abort();
      signal!.throwIfAborted();
    };
    const exec = tools();
    await expect(
      finalHandler({ exec, render: stopped })(job(input), {
        ...ctx(studio().client),
        signal: abort.signal,
      }),
    ).rejects.toThrow(/abort/i);
    expect([attempts, exec.calls.length]).toEqual([1, 0]);
  });

  test("an MP4 off the spec fails as invalid output, and nothing is uploaded", async () => {
    const { client, calls } = studio();
    const drop = vi.fn();
    const error = await failure(
      finalHandler({
        exec: tools({
          probe: streams([{ pix_fmt: "yuvj420p" }, {}]),
          ebur: ebur.replace(
            "-14.0 LUFS\n    Threshold",
            "-16.4 LUFS\n    Threshold",
          ),
        }),
        render: async () => ({ keep: vi.fn(), drop }),
      })(job(input), ctx(client)),
    );
    expect(error.reason).toBe("invalid_output");
    expect(error.message).toBe(
      "the video is h264 yuvj420p, not h264 yuv420p; the video is at -16.4 LUFS; the target is -14 ±1",
    );
    expect(drop).toHaveBeenCalledOnce();
    expect(calls.create).toEqual([]);
  });

  test("a plan that cannot fit the take, or bad input, fails before rendering", async () => {
    let rendered = false;
    const render: Render = async () => {
      rendered = true;
    };
    const short = {
      ...input,
      voice: {
        ...(input.voice as object),
        durationMs: 5000,
        words: [{ text: "Three", startMs: 0, endMs: 300, highlight: false }],
      },
    };
    const tooShort = await failure(
      finalHandler({ exec: tools(), render })(job(short), ctx(studio().client)),
    );
    expect(tooShort.reason).toBe("invalid_output");
    expect(tooShort.message).toMatch(/^the storyboard does not fit the take: /);
    const bad = await failure(
      finalHandler({ exec: tools(), render })(job({}), ctx(studio().client)),
    );
    expect(bad.message).toMatch(/^invalid final input: /);
    expect(rendered).toBe(false);
  });

  test("the registry has the final job only with its tools", () => {
    expect(createHandlers({})).not.toHaveProperty("final");
    expect(
      createHandlers({}, undefined, {
        exec: tools(),
        render: async () => undefined,
      }),
    ).toHaveProperty("final");
  });
});

describe("pictures before the final (FR-RD-2, FR-RD-4)", () => {
  test("a damaged silent film is dropped without fetching sound or uploading", async () => {
    const { client, calls } = studio();
    const parts = { keep: vi.fn(), drop: vi.fn() };
    const render: Render = async (request) => {
      expect(request.redraw).toBe(false);
      expect(request.onTexts).toBeDefined();
      return parts;
    };
    const handler = finalHandler({
      exec: tools({ probe: streams([{ nb_frames: "1" }]) }),
      render,
    });
    await expect(
      handler({ kind: "pictures", id: ASSET, attempt: 1, input }, ctx(client)),
    ).rejects.toThrow("wrong number of frames");
    expect(parts.drop).toHaveBeenCalledOnce();
    expect(parts.keep).not.toHaveBeenCalled();
    expect(calls).toEqual({ download: [], upload: [], create: [] });
  });
  test.each([
    { problem: "clean", findings: 0, kept: true },
    { problem: "text", findings: 1, kept: true },
    { problem: "picture", findings: 1, kept: false },
    { problem: "both", findings: 2, kept: false },
    { problem: "unavailable", findings: 0, kept: false },
  ])(
    "silent checks: $problem (V12-69)",
    async ({ problem, findings, kept }) => {
      const parts = { keep: vi.fn(), drop: vi.fn() };
      const picture = vi
        .spyOn(pictureChecks, "pictureFindings")
        .mockResolvedValue(
          problem === "picture" || problem === "both"
            ? [{ check: "picture", what: "still", atMs: 0 }]
            : [],
        );
      const text = vi
        .spyOn(textChecks, "textFindings")
        .mockResolvedValue(
          problem === "text" || problem === "both"
            ? [{ check: "text", what: "hidden", atMs: 0 }]
            : [],
        );
      if (problem === "unavailable")
        text.mockRejectedValue(new Error("no samples"));
      try {
        const run = finalHandler({
          exec: tools({ probe: streams([{ nb_frames: "1263" }]) }),
          render: async ({ onTexts }) => {
            onTexts!({ frame: 3, texts: [] });
            onTexts!({ frame: 0, texts: [] });
            return parts;
          },
        })(
          { kind: "pictures", id: ASSET, attempt: 1, input },
          ctx(studio().client),
        );
        if (problem === "unavailable")
          await expect(run).rejects.toThrow("no samples");
        else expect((await run).output).toEqual({ findings });
        expect(text.mock.calls[0]![3].map((sample) => sample.frame)).toEqual([
          0, 3,
        ]);
        expect(parts.keep).toHaveBeenCalledTimes(Number(kept));
        expect(parts.drop).toHaveBeenCalledTimes(Number(!kept));
      } finally {
        picture.mockRestore();
        text.mockRestore();
      }
    },
  );
  test("a failed render is left to the final without an internal retry", async () => {
    const render = vi.fn().mockRejectedValue(new Error("broken"));
    await expect(
      finalHandler({ exec: tools(), render })(
        { kind: "pictures", id: ASSET, attempt: 1, input },
        ctx(studio().client),
      ),
    ).rejects.toThrow("broken");
    expect(render).toHaveBeenCalledOnce();
  });
});
