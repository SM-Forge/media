import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeCliRunner, type Exec, type ProcessRequest } from "@media/agents";
import {
  hasStructureOverride,
  NEVER_COPY,
  STYLE_LIMITS,
  StyleJobOutput,
  type ClaimedJob,
  type JobProgress,
} from "@media/schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  analyseReference,
  generateStyle,
  JobFailure,
  parseSceneChanges,
  parseStyleArgs,
  PIPELINE_SPECS,
  runStyleCommand,
  shotStats,
  speechStats,
  STYLE_TIMEOUT_MS,
  styleHandler,
  StudioError,
  whisperWords,
  type JobContext,
  type StudioClient,
} from "../src/index.js";
import { claudeReplay } from "./helpers.js";

// V1-24 (PRD FR-CH-3): STYLE.md from 3–5 reference videos. The tools replay
// their outputs on a synthetic video and the agent a hand-written answer
// (test/fixtures/style/README.md); the owner's references never enter Git.

const fixture = (name: string) =>
  readFile(new URL(`./fixtures/style/${name}`, import.meta.url), "utf8");

let probe: string;
let scenes: string;
let ebur: string;
let whisper: string;
let answer: { rules: { rule: string }[] } & Record<string, unknown>;
let root: string;
beforeAll(async () => {
  [probe, scenes, ebur, whisper] = await Promise.all([
    fixture("ffprobe.json"),
    fixture("scenes.txt"),
    fixture("ebur128.txt"),
    fixture("whisper-fr.json"),
  ]);
  answer = JSON.parse(await fixture("answer.json"));
  root = await mkdtemp(join(tmpdir(), "style-test-"));
});
afterAll(() => rm(root, { recursive: true, force: true }));

/** FFmpeg, ffprobe and whisper.cpp as recorded; the tile filter writes one contact sheet. */
function tools(over: { probe?: string; ebur?: string } = {}) {
  const calls: ProcessRequest[] = [];
  const exec: Exec = async (request) => {
    calls.push(request);
    const out = {
      code: 0,
      stdout: "",
      stderr: "",
      timedOut: false,
      durationMs: 3,
    };
    const vf = request.args[request.args.indexOf("-vf") + 1] ?? "";
    if (request.command === "ffprobe")
      return { ...out, stdout: over.probe ?? probe };
    if (vf.startsWith("select=")) return { ...out, stderr: scenes };
    if (request.args.includes("ebur128=peak=true"))
      return { ...out, stderr: over.ebur ?? ebur };
    if (request.command === "whisper-cli")
      await writeFile(join(request.cwd, "words.json"), whisper);
    if (vf.includes("tile="))
      await writeFile(
        join(request.cwd, request.args.at(-1)!.replace("%02d", "01")),
        "jpeg",
      );
    return out;
  };
  return Object.assign(exec, { calls });
}

/** Replays `claude -p` answers in turn. */
function claudeAnswers(...outputs: unknown[]) {
  const replays = outputs.map((o) => claudeReplay(o));
  const calls: ProcessRequest[] = [];
  const exec: Exec = async (request) => {
    calls.push(request);
    return replays[Math.min(calls.length, replays.length) - 1]!(request);
  };
  return Object.assign(exec, { calls });
}

const fresh = () => mkdtemp(join(root, "work-"));

describe("measures (FR-CH-3)", () => {
  test("hard cuts and visual changes from FFmpeg scene detection", () => {
    expect(parseSceneChanges(scenes)).toEqual([
      { atS: 2, score: 0.79 },
      { atS: 5, score: 0.96 },
    ]);
    expect(shotStats([2, 5], 6.5)).toEqual({
      count: 3,
      perMinute: 27.7,
      medianS: 2,
      minS: 1.5,
      maxS: 3,
    });
    expect(shotStats([2], 6)).toMatchObject({ count: 2, medianS: 3 });
    expect(shotStats([0, 12], 10)).toMatchObject({ count: 1, medianS: 10 });
  });

  test("speech: rate and opening from whisper.cpp, sound tags left out", () => {
    const speech = speechStats(whisperWords(JSON.parse(whisper)), "fr", 6.5);
    expect(speech).toEqual({
      language: "fr",
      words: 8,
      wordsPerMinute: 74,
      firstWordS: 1,
      opening: "Trois alias git qui changent tout.",
      transcript: "Trois alias git qui changent tout. Le premier",
    });
    expect(speechStats([], null, 10)).toMatchObject({
      words: 0,
      firstWordS: null,
      transcript: "",
    });
  });

  test("a reference is measured with ffprobe, FFmpeg and whisper.cpp, and cut into contact sheets", async () => {
    const exec = tools();
    const cwd = await fresh();
    const a = await analyseReference(exec, cwd, "/refs/one.mp4", {
      name: "ref-1",
      model: "/models/ggml-small.bin",
    });
    expect(a).toEqual({
      name: "ref-1",
      durationS: 6.5,
      width: 720,
      height: 1280,
      fps: 30,
      shots: { count: 3, perMinute: 27.7, medianS: 2, minS: 1.5, maxS: 3 },
      changes: { count: 2, perMinute: 18.5, atS: [2, 5] },
      integratedLufs: -21.8,
      speech: expect.objectContaining({ language: "fr", words: 8 }),
      sheets: ["ref-1-sheet-01.jpg"],
    });
    const whisperCall = exec.calls.find((c) => c.command === "whisper-cli")!;
    expect(
      whisperCall.args.slice(
        whisperCall.args.indexOf("-l"),
        whisperCall.args.indexOf("-l") + 2,
      ),
    ).toEqual(["-l", "auto"]);
    const tile = exec.calls.find((c) =>
      c.args.some((x) => x.includes("tile=")),
    )!;
    expect(tile.args[tile.args.indexOf("-vf") + 1]).toContain("fps=2,");
    expect(tile.args[tile.args.indexOf("-vf") + 1]).toContain("tile=6x4");
  });

  test("a silent or mute reference has no loudness and no speech; a file that is not a video fails", async () => {
    const silent = await analyseReference(
      tools({ ebur: ebur.replace("-21.8 LUFS", "-inf LUFS") }),
      await fresh(),
      "/refs/one.mp4",
      { name: "ref-1", model: "m" },
    );
    expect(silent.integratedLufs).toBeNull();
    const p = JSON.parse(probe) as { streams: { codec_type: string }[] };
    const videoOnly = JSON.stringify({
      ...p,
      streams: p.streams.filter((s) => s.codec_type === "video"),
    });
    const exec = tools({ probe: videoOnly });
    const mute = await analyseReference(exec, await fresh(), "/refs/one.mp4", {
      name: "ref-2",
      model: "m",
    });
    expect([mute.integratedLufs, mute.speech.words]).toEqual([null, 0]);
    expect(exec.calls.some((c) => c.command === "whisper-cli")).toBe(false);
    await expect(
      analyseReference(
        tools({ probe: JSON.stringify({ streams: [], format: {} }) }),
        await fresh(),
        "/refs/x.txt",
        { name: "ref-3", model: "m" },
      ),
    ).rejects.toThrow("ref-3 is not a video ffprobe can read");
  });
});

describe("generateStyle (FR-CH-3)", () => {
  const files = ["/refs/a.mp4", "/refs/b.mp4", "/refs/c.mp4"];

  test("15–25 measurable rules and a never-do list; a rule with no number is dropped", async () => {
    const claude = claudeAnswers(answer);
    const workdir = await fresh();
    const result = await generateStyle(
      {
        exec: tools(),
        runners: { "claude-cli": new ClaudeCliRunner(claude) },
        whisperModel: "m",
      },
      { files, workdir, agentOrder: ["claude-cli"] },
    );
    expect(result.agent).toBe("claude-cli");
    expect(result.dropped).toBe(1);
    expect(result.guide.rules).toHaveLength(15);
    expect(result.guide.rules.map((r) => r.rule)).not.toContain(
      "Keep the look calm and premium.",
    );
    expect(result.analyses.map((a) => a.name)).toEqual([
      "ref-1",
      "ref-2",
      "ref-3",
    ]);
    const md = result.styleMd;
    expect(md).toContain("Measured from 3 reference videos");
    expect(md).toContain(`- ${NEVER_COPY}`);
    expect(md).toContain("15. **Length:** Keep the video between 40 and 60 s.");
    expect(hasStructureOverride(md)).toBe(false);

    // The agent sees every contact sheet, read-only, and the measures.
    const call = claude.calls[0]!;
    expect(call.timeoutMs).toBe(STYLE_TIMEOUT_MS);
    expect(call.args.slice(call.args.indexOf("--tools"))).toEqual([
      "--tools",
      "Read,Glob,Grep",
      "--add-dir",
      workdir,
    ]);
    const prompt = call.stdin!;
    expect(prompt).toContain("Be inspired by the references, never copy them");
    for (const spec of PIPELINE_SPECS) expect(prompt).toContain(`- ${spec}`);
    expect(prompt).toContain("- ref-2-sheet-01.jpg: ref-2, 0–6.5 s");
    expect(prompt).toContain(
      '"transcript": "Trois alias git qui changent tout. Le premier"',
    );
    expect(prompt).not.toContain('"sheets"');
  });

  test("a refused answer is tried once more with the reason; a second refusal fails", async () => {
    const vague = { ...answer.rules[0]!, rule: "Keep it calm and premium." };
    const thin = { ...answer, rules: [...answer.rules.slice(0, 14), vague] };
    const claude = claudeAnswers(thin, answer);
    const run = (exec: Exec) =>
      generateStyle(
        {
          exec: tools(),
          runners: { "claude-cli": new ClaudeCliRunner(exec) },
          whisperModel: "m",
        },
        { files, workdir: root, agentOrder: ["claude-cli"] },
      );
    const ok = await run(claude);
    expect(ok.guide.rules).toHaveLength(15);
    expect(claude.calls).toHaveLength(2);
    expect(claude.calls[1]!.stdin).toContain(
      "Your previous answer was refused for this reason; fix it:\nclaude-cli: STYLE.md needs 15–25 measurable rules (each with a number)",
    );

    const twice = claudeAnswers(thin, thin);
    const error = await run(twice).catch((e: unknown) => e as JobFailure);
    expect(error).toBeInstanceOf(JobFailure);
    expect((error as JobFailure).reason).toBe("invalid_output");
    expect(twice.calls).toHaveLength(2);
  });

  test("3–5 references, no fewer, no more", async () => {
    for (const n of [2, 6])
      await expect(
        generateStyle(
          { exec: tools(), runners: {}, whisperModel: "m" },
          {
            files: Array.from({ length: n }, (_, i) => `/refs/${i}.mp4`),
            workdir: root,
            agentOrder: ["claude-cli"],
          },
        ),
      ).rejects.toThrow(`STYLE.md is made from 3–5 reference videos; got ${n}`);
  });
});

describe("the style command", () => {
  test("parses --out, --agents and the videos", () => {
    expect(
      parseStyleArgs(["--out", "/x/STYLE.md", "a.mp4", "/refs/b.mp4", "c.mp4"]),
    ).toEqual({
      out: "/x/STYLE.md",
      files: [
        join(process.cwd(), "a.mp4"),
        "/refs/b.mp4",
        join(process.cwd(), "c.mp4"),
      ],
      agentOrder: ["claude-cli", "codex-cli"],
    });
    expect(
      parseStyleArgs(["--agents", "codex-cli", "--out", "o.md"]).agentOrder,
    ).toEqual(["codex-cli"]);
    expect(() => parseStyleArgs(["a.mp4"])).toThrow(/--out is required/);
    expect(() => parseStyleArgs(["--out", "o", "--fast"])).toThrow(
      /unknown option --fast/,
    );
    expect(() => parseStyleArgs(["--out", "o", "--agents", "gpt"])).toThrow(
      /unknown agent/,
    );
  });

  test("writes STYLE.md, answers a summary without transcripts, and deletes its work folder", async () => {
    const tmp = await mkdtemp(join(root, "tmp-"));
    const out = join(root, "STYLE.md");
    const summary = await runStyleCommand(
      {
        out,
        files: ["/refs/a.mp4", "/refs/b.mp4", "/refs/c.mp4"],
        agentOrder: ["claude-cli"],
      },
      {
        exec: tools(),
        runners: { "claude-cli": new ClaudeCliRunner(claudeAnswers(answer)) },
        whisperModel: "m",
      },
      tmp,
    );
    expect(summary).toMatchObject({
      out,
      agent: "claude-cli",
      rules: 15,
      droppedRules: 1,
      neverDo: 4,
      structureOverride: false,
    });
    expect(JSON.stringify(summary)).not.toContain("Trois");
    expect(await readFile(out, "utf8")).toContain("# STYLE.md");
    expect(await readdir(tmp)).toEqual([]);
    await expect(
      runStyleCommand(
        { out, files: [], agentOrder: ["claude-cli"] },
        { exec: tools(), runners: {}, whisperModel: undefined },
        tmp,
      ),
    ).rejects.toThrow(/WHISPER_MODEL is required/);
  });
});

describe("the style job (FR-CH-5)", () => {
  const ids = [1, 2, 3].map((n) => `6f1c1b7e-0000-4000-8000-00000000000${n}`);
  const job = (over: Partial<ClaimedJob> = {}): ClaimedJob =>
    ({
      id: "job-style",
      kind: "style",
      styleRunId: "6f1c1b7e-0000-4000-8000-000000000010",
      attempt: 1,
      input: { referenceAssetIds: ids, agentOrder: ["claude-cli"] },
      ...over,
    }) as ClaimedJob;
  async function context(download?: () => Promise<Uint8Array<ArrayBuffer>>) {
    const reports: JobProgress[] = [];
    const asked: string[] = [];
    const ctx: JobContext = {
      workdir: await fresh(),
      runtime: "macos-gpu",
      signal: new AbortController().signal,
      report: (p) => void reports.push(p),
      studio: {
        assetUrl: async (id: string) => {
          asked.push(id);
          return `https://storage.example/${id}`;
        },
        download:
          download ??
          (async (url: string) => new TextEncoder().encode(`video ${url}`)),
      } as unknown as StudioClient,
    };
    return { ctx, reports, asked };
  }

  test("measures the uploaded videos and hands back the guide, with no transcript", async () => {
    const exec = tools();
    const claude = claudeAnswers(answer);
    const { ctx, reports, asked } = await context();
    const done = await styleHandler(
      { "claude-cli": new ClaudeCliRunner(claude) },
      { exec, whisperModel: "m" },
    )(job(), ctx);
    expect(asked).toEqual(ids);
    expect(done.assetIds).toEqual([]);
    const output = StyleJobOutput.parse(done.output);
    expect(output.guide.rules).toHaveLength(15);
    expect(output.measures).toEqual(
      ids.map(() => ({
        durationS: 6.5,
        changesPerMinute: 18.5,
        integratedLufs: -21.8,
        language: "fr",
        wordsPerMinute: 74,
        firstWordS: 1,
      })),
    );
    expect(JSON.stringify(output)).not.toContain("Trois alias");
    // Each video is read from the job's own folder, and a stop reaches its tools.
    const probed = exec.calls.filter((c) => c.command === "ffprobe");
    expect(probed.map((c) => c.args.at(-1))).toEqual(
      ["ref-1", "ref-2", "ref-3"].map((n) =>
        join(ctx.workdir, "references", n),
      ),
    );
    expect(probed.every((c) => c.signal === ctx.signal)).toBe(true);
    expect(claude.calls[0]!.signal).toBe(ctx.signal);
    expect(reports).toEqual([
      { phase: "measuring" },
      { phase: "measuring", percent: 0 },
      { phase: "measuring", percent: 33 },
      { phase: "measuring", percent: 67 },
      { phase: "working", agent: "claude-cli" },
      { phase: "checking", agent: "claude-cli" },
    ]);
  });

  test("a retry tells the agent why the last attempt failed", async () => {
    const claude = claudeAnswers(answer);
    const { ctx } = await context();
    await styleHandler(
      { "claude-cli": new ClaudeCliRunner(claude) },
      { exec: tools(), whisperModel: "m" },
    )(job({ attempt: 2, lastFailure: "too few rules" }), ctx);
    expect(claude.calls[0]!.stdin).toContain("fix it:\ntoo few rules");
  });

  test("refuses a wrong input, a worker without whisper.cpp, and a long video", async () => {
    const run = async (
      over: Partial<ClaimedJob>,
      shared: Parameters<typeof styleHandler>[1],
    ) => styleHandler({}, shared)(job(over), (await context()).ctx);
    await expect(
      run({ input: {} }, { exec: tools(), whisperModel: "m" }),
    ).rejects.toThrow(/invalid style input/);
    await expect(run({}, { exec: tools() })).rejects.toThrow(
      /WHISPER_MODEL is not set/,
    );
    const long = JSON.parse(probe) as { format: { duration: string } };
    long.format.duration = String(STYLE_LIMITS.referenceMs / 1000 + 1);
    await expect(
      run(
        {},
        { exec: tools({ probe: JSON.stringify(long) }), whisperModel: "m" },
      ),
    ).rejects.toThrow("ref-1 lasts 301 s: a reference is a short video");
  });

  test("a video that is gone fails the job", async () => {
    const { ctx } = await context(async () => {
      throw new StudioError(404, "download: HTTP 404");
    });
    await expect(
      styleHandler({}, { exec: tools(), whisperModel: "m" })(job(), ctx),
    ).rejects.toThrow("download: HTTP 404");
  });
});
