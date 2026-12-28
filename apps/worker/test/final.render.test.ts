import { execFileSync } from "node:child_process";
import { createReadStream } from "node:fs";
import {
  copyFile,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execProcess, type Exec } from "@media/agents";
import { DEFAULT_BRAND_KIT, EXAMPLE_DRAWING } from "@media/scenes";
import {
  FinalOutput,
  narration,
  safeZoneFor,
  StoryboardOutput,
  type JobProgress,
  type ScriptOutput,
} from "@media/schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  COVER,
  coverProps,
  finalHandler,
  measureTake,
  pngSize,
  polish,
  remotionRender,
  remotionStill,
  remotionStills,
  type JobContext,
  type StudioClient,
} from "../src/index.js";
import { expectedOf, filmBreaks } from "../src/checks/broken.js";
import { pictureFindings } from "../src/checks/picture.js";
import { fixture } from "./helpers.js";

// V1-20 with the real tools: Remotion renders the composed Storyboard from
// the prebuilt bundle, then FFmpeg and ffprobe check the MP4 against TRD §8.
// Slow (minutes), so opt-in: MEDIA_RENDER_TEST=1 npm run test:render -w @media/worker
// (needs `npm run build -w @media/scenes` first). RECORD=<dir> keeps the
// tools' outputs for the replayed tests in final.test.ts, and the V1-21
// cover (cover.png) to look at.

const RUN = process.env.MEDIA_RENDER_TEST === "1";
let dir: string;
let server: Server;
let audioUrl: string;
let durationMs: number;

describe.runIf(RUN)("the final render with Remotion and FFmpeg", () => {
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "final-render-"));
    // A stand-in take: a steady tone, polished to −14 LUFS like a voice.
    execFileSync(
      "ffmpeg",
      [
        "-loglevel",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "sine=f=220:d=42.2,tremolo=f=4:d=0.6,volume=0.1",
        "-ac",
        "1",
        "raw.wav",
      ],
      { cwd: dir },
    );
    await polish(execProcess, dir, "raw.wav", "take.wav");
    durationMs = (await measureTake(execProcess, dir, "take.wav")).durationMs;
    server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "audio/wav" });
      createReadStream(join(dir, "take.wav")).pipe(res);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const address = server.address() as { port: number };
    audioUrl = `http://127.0.0.1:${address.port}/take.wav`;
  }, 120_000);
  afterAll(async () => {
    server?.close();
    if (!process.env.RECORD) await rm(dir, { recursive: true, force: true });
  });

  async function filmFixture({
    signal,
    report,
  }: Pick<JobContext, "signal" | "report">) {
    const script = (await fixture("script/en-script")) as ScriptOutput;
    const { plan } = StoryboardOutput.parse(await fixture("storyboard/plan"));
    const heard = (
      (await fixture("voice/whisper-en")) as {
        transcription: {
          text: string;
          offsets: { from: number; to: number };
        }[];
      }
    ).transcription.filter((t) => /\w/.test(t.text));
    const words = narration(script)
      .split(" ")
      .map((text, i) => ({
        text,
        startMs: Math.min(heard[i]!.offsets.from, durationMs),
        endMs: Math.min(heard[i]!.offsets.to, durationMs),
        highlight: false,
      }));
    const uploads: unknown[] = [];
    const studio = {
      assetUrl: async () => audioUrl,
      download: async (url: string) =>
        Buffer.from(await (await fetch(url)).arrayBuffer()),
      createAsset: async (r: unknown) => (
        uploads.push(r),
        {
          assetId: "6f1c1b7e-0000-4000-8000-0000000000f1",
          uploadUrl: "http://studio/put",
        }
      ),
      upload: async () => undefined,
    } as unknown as StudioClient;
    const workdir = await mkdtemp(join(dir, "job-"));
    const job = {
      id: "6f1c1b7e-0000-4000-8000-000000000041",
      kind: "final" as const,
      stepId: "6f1c1b7e-0000-4000-8000-000000000042",
      stepVersion: 1,
      attempt: 1,
      input: {
        plan,
        script,
        voice: {
          audioAssetId: "6f1c1b7e-0000-4000-8000-0000000000a1",
          durationMs,
          integratedLufs: -14,
          longestGapMs: 0,
          words,
        },
        brandKit: DEFAULT_BRAND_KIT,
        zone: safeZoneFor(["instagram", "tiktok", "youtube_shorts"]),
        check: true,
      },
    };
    const ctx: JobContext = {
      workdir,
      runtime: "macos-gpu",
      signal,
      report,
      studio,
    };
    return { job, ctx, uploads };
  }

  async function runFinal(
    exec: Exec,
    options: Pick<JobContext, "signal" | "report">,
  ) {
    const { job, ctx, uploads } = await filmFixture(options);
    const result = await finalHandler({ exec, render: remotionRender })(
      job,
      ctx,
    );
    return { output: FinalOutput.parse(result.output), uploads };
  }

  test("pictures ahead give the identical final with zero scenes drawn (FR-RD-2)", async () => {
    const { job, ctx } = await filmFixture({
      signal: new AbortController().signal,
      report: () => undefined,
    });
    const { plan } = job.input;
    // Short moving shots: the recorded plan also has stills that the
    // picture check rightly refuses to keep.
    plan.scenes = Array.from({ length: 24 }, (_, i) => ({
      ...plan.scenes[0]!,
      id: "shot" + i,
      durationMs: 1758,
      props: { words: "Step " + (i + 1), emphasis: "Step" },
    }));
    const cacheDir = join(dir, "ahead");
    const run = async (kind: "pictures" | "final", redraw: boolean) => {
      let drawn = -1;
      const started = Date.now();
      const render = finalHandler({
        exec: execProcess,
        render: remotionRender,
        cacheDir,
        say: ({ renders }) => {
          expect(renders).toHaveLength(1);
          drawn = renders[0]!.parts.filter((p) => !p.kept).length;
        },
      });
      const folder = await mkdtemp(join(dir, "film-"));
      const input = { ...job.input, redraw };
      const answer = await render(
        kind === "pictures"
          ? { kind, id: job.id, attempt: 1, input }
          : { ...job, input },
        { ...ctx, workdir: folder },
      );
      console.log({
        kind,
        redraw,
        drawn,
        seconds: (Date.now() - started) / 1000,
      });
      return { answer, drawn, folder };
    };
    const ahead = await run("pictures", false);
    expect(ahead.answer).toEqual({ output: { findings: 0 }, assetIds: [] });
    expect(ahead.drawn).toBe(plan.scenes.length);
    const joined = await run("final", false);
    expect(joined.drawn).toBe(0);
    const full = await run("final", true);
    expect(full.drawn).toBe(ahead.drawn);
    const bytes = (folder: string) => readFile(join(folder, "final.mp4"));
    expect((await bytes(joined.folder)).equals(await bytes(full.folder))).toBe(
      true,
    );
  }, 900_000);

  test("a dark scene that waits for its words is not broken, one that is not drawn is (V14-7)", async () => {
    const line = { text: "Nobody answered", on: "answered", accent: true };
    const big = (backdrop: string | null) => ({
      ...{ lines: [line], style: "slam", backdrop, label: null, stamp: null },
    });
    // A night sky, and a picture with nothing in it.
    const image = (source: string, name: string) => {
      execFileSync(
        "ffmpeg",
        [
          ...["-loglevel", "error", "-y", "-f", "lavfi", "-i", source],
          ...["-frames:v", "1", name],
        ],
        { cwd: dir },
      );
      return name;
    };
    image(
      "color=c=0x04050a:s=1080x1920,format=rgb24,geq=r='if(lt(random(1),0.0005),220,4)':g='if(lt(random(1),0.0005),220,5)':b=10",
      "sky.png",
    );
    image("color=c=black@0.0:s=1080x1920,format=rgba", "none.png");
    const visuals = await Promise.all(
      ["sky", "none"].map(async (id) => ({
        ...{ kind: "image" as const, assetId: id, width: 1080, height: 1920 },
        ...{ shows: id, source: "https://example.org", site: "example.org" },
        ...{ licence: "CC0", credit: "x" },
        url: `data:image/png;base64,${(await readFile(join(dir, `${id}.png`))).toString("base64")}`,
      })),
    );
    const lasts = 3_400;
    const measured = async (
      look: "night" | "paper",
      shots: [scene: string, props: unknown][],
    ) => {
      const scenes = shots.map(([scene, props], i) => ({
        ...{ id: `s${i}`, scene, props, side: "dark" as const },
        ...{ startMs: i * lasts, endMs: (i + 1) * lasts },
      }));
      const words = scenes.flatMap(({ startMs }) =>
        (["nobody", "answered"] as const).map((text, i) => ({
          ...{ text, highlight: false },
          startMs: startMs + 2_500 + i * 250,
          endMs: startMs + 2_700 + i * 250,
        })),
      );
      const took = shots.length * lasts;
      await remotionRender({
        inputProps: {
          storyboard: {
            ...{ schemaVersion: 1, channelId: "c", language: "en", fps: 30 },
            ...{ width: 1080, height: 1920, look, scenes },
            audio: { assetId: "a", durationMs: took },
            captions: { style: "clean", words },
          },
          brandKit: DEFAULT_BRAND_KIT,
          audioSrc: null,
          zone: safeZoneFor(["instagram", "tiktok", "youtube_shorts"]),
          visuals,
        } as Parameters<typeof remotionRender>[0]["inputProps"],
        output: join(dir, "dark.mp4"),
      });
      execFileSync(
        "ffmpeg",
        [
          ...["-loglevel", "error", "-y", "-i", "dark.mp4"],
          ...["-f", "lavfi", "-i", `sine=f=220:r=48000:d=${took / 1_000}`],
          ...["-c:v", "copy", "-c:a", "aac", "dark-sound.mp4"],
        ],
        { cwd: dir },
      );
      const breaks = await filmBreaks(execProcess, dir, "dark-sound.mp4", {
        frames: (took * 30) / 1_000,
        scenes: scenes.map((s) => expectedOf(s, words)),
        words,
      });
      const redone = (
        await pictureFindings(execProcess, dir, "dark-sound.mp4")
      ).filter((f) => f.redo);
      return { breaks: breaks.map((b) => b.what), redone };
    };
    for (const look of ["night", "paper"] as const) {
      expect(
        await measured(look, [
          ["silence@2", { text: "Nobody answered.", on: "answered" }],
          ["big-words@1", big("sky")],
          ["big-words@1", big(null)],
          ["big-words@2", big("sky")],
        ]),
        look,
      ).toEqual({ breaks: [], redone: [] });
      const { breaks } = await measured(look, [
        ["big-words@1", big(null)],
        ["big-words@1", big("none")],
      ]);
      expect(breaks, look).toEqual(["black"]);
    }
  }, 600_000);

  test("a cancelled job stops the render halfway (FR-PL-10)", async () => {
    const abort = new AbortController();
    let last = 0;
    let stoppedAt = 0;
    await expect(
      runFinal(execProcess, {
        signal: abort.signal,
        report: ({ percent = 0 }) => {
          last = percent;
          if (percent < 5 || stoppedAt) return;
          stoppedAt = Date.now();
          abort.abort();
        },
      }),
    ).rejects.toThrow();
    expect(stoppedAt).toBeGreaterThan(0);
    expect(Date.now() - stoppedAt).toBeLessThan(10_000);
    expect(last).toBeLessThan(50);
  }, 300_000);

  test("renders the plan with the take into an MP4 that meets TRD §8", async () => {
    const record: Record<string, string> = {};
    const exec: Exec = async (request) => {
      const result = await execProcess(request);
      if (request.command === "ffprobe") record.ffprobe = result.stdout;
      if (request.args.includes("ebur128=peak=true"))
        record.ebur128 = result.stderr;
      return result;
    };
    const said: JobProgress[] = [];
    const started = Date.now();
    const { output, uploads } = await runFinal(exec, {
      signal: new AbortController().signal,
      report: (p) => said.push(p),
    });
    const percents = said.flatMap((p) => p.percent ?? []);
    expect(percents).toEqual(percents.toSorted((a, b) => a - b));
    expect(percents.at(-1)).toBe(100);
    console.log(
      JSON.stringify({ seconds: (Date.now() - started) / 1000, ...output }),
    );
    expect(Math.abs(output.durationMs - durationMs)).toBeLessThan(100);
    expect(uploads).toHaveLength(1);
    if (process.env.RECORD)
      for (const [name, text] of Object.entries(record))
        await writeFile(join(process.env.RECORD, `${name}.txt`), text);
  }, 900_000);
});

describe.runIf(RUN)("the publish-pack cover with Remotion", () => {
  test("renders the title card as a 1080×1920 PNG", async () => {
    const out = await mkdtemp(join(tmpdir(), "cover-render-"));
    try {
      const props = coverProps(
        {
          language: "en",
          title: "Git aliases",
          script: (await fixture("script/en-script")) as ScriptOutput,
          platforms: ["instagram", "tiktok", "youtube_shorts"],
          ctaKeyword: "GIT",
          styleMd: "",
          agentOrder: ["claude-cli"],
          brandKit: DEFAULT_BRAND_KIT,
          zone: safeZoneFor(["instagram", "tiktok", "youtube_shorts"]),
          comment: null,
          credits: [],
        },
        "Stop typing git twice",
      );
      const file = join(out, "cover.png");
      const started = Date.now();
      await remotionStill({
        inputProps: props,
        frame: COVER.frame,
        output: file,
      });
      console.log(
        JSON.stringify({ coverSeconds: (Date.now() - started) / 1000 }),
      );
      expect(pngSize(await readFile(file))).toEqual({
        width: COVER.width,
        height: COVER.height,
      });
      if (process.env.RECORD)
        await copyFile(file, join(process.env.RECORD, "cover.png"));
    } finally {
      await rm(out, { recursive: true, force: true });
    }
  }, 300_000);

  // V12-27: what an agent sees of its own drawing.
  test("moments of a drawing, small, in their order", async () => {
    const out = await mkdtemp(join(tmpdir(), "stills-"));
    try {
      const words = { text: "now", startMs: 0, endMs: 400, highlight: false };
      await remotionStills({
        inputProps: {
          storyboard: {
            schemaVersion: 1,
            channelId: "drawing",
            language: "en",
            width: 1080,
            height: 1920,
            fps: 30,
            look: "night",
            audio: { assetId: "none", durationMs: 4000 },
            captions: { style: "pop", words: [words] },
            scenes: [
              {
                id: "a",
                scene: "drawing@1",
                startMs: 0,
                endMs: 4000,
                side: "dark",
                props: {
                  brief: EXAMPLE_DRAWING.idea,
                  instead: null,
                  drawing: EXAMPLE_DRAWING,
                },
              },
            ],
          },
          brandKit: DEFAULT_BRAND_KIT,
          zone: safeZoneFor([]),
          audioSrc: null,
        },
        frames: [5, 40, 80, 115],
        scale: 0.36,
        dir: out,
      });
      const files = (await readdir(out)).sort();
      expect(files).toEqual(["00.jpg", "01.jpg", "02.jpg", "03.jpg"]);
      const sizes = await Promise.all(
        files.map(async (f) => (await stat(join(out, f))).size),
      );
      expect(Math.min(...sizes)).toBeGreaterThan(5_000);
    } finally {
      await rm(out, { recursive: true, force: true });
    }
  }, 300_000);
});
