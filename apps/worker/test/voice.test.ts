import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execProcess, type Exec, type ProcessRequest } from "@media/agents";
import {
  narration,
  VOICE_TARGETS,
  VoiceOutput,
  type ClaimedJob,
  type ScriptOutput,
  type VoiceInput,
} from "@media/schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  alignToScript,
  checkVoice,
  createHandlers,
  GAP_CUT_S,
  gpuCheck,
  JobFailure,
  kokoroLanguage,
  LOUDNORM,
  measureTake,
  parseLoudnorm,
  parseMeasure,
  polish,
  POLISH_FILTERS,
  runTool,
  secondPassFilter,
  toolEnv,
  voiceHandler,
  whisperWords,
  type JobContext,
  type StudioClient,
} from "../src/index.js";
import { fixture } from "./helpers.js";

// V1-17: a stock voice reads the script; the polish chain reaches −14 LUFS
// ±1 with gaps ≤ 0.4 s (FR-VO-2); whisper.cpp gives word timings spelled as
// in the script (FR-VO-5). The tools' outputs are recorded from a real run
// (test/fixtures/voice/README.md); the real tools run where they exist.

const text = (name: string) =>
  readFile(new URL(`./fixtures/voice/${name}`, import.meta.url), "utf8");
let script: ScriptOutput;
let workdir: string;
let pass1: string;
let measured: string;
beforeAll(async () => {
  script = (await fixture("script/en-script")) as ScriptOutput;
  workdir = await mkdtemp(join(tmpdir(), "voice-job-"));
  pass1 = await text("loudnorm-pass1.txt");
  measured = await text("measure.txt");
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

describe("the polish chain (FR-VO-2)", () => {
  test("runs noise reduction, EQ, gap cut, then loudness, in that order", () => {
    const chain = secondPassFilter(parseLoudnorm(pass1));
    const at = (name: string) => chain.indexOf(name);
    expect(at("afftdn")).toBe(0);
    expect(at("afftdn")).toBeLessThan(at("equalizer"));
    expect(at("equalizer")).toBeLessThan(at("silenceremove"));
    expect(at("silenceremove")).toBeLessThan(at("acompressor"));
    expect(at("acompressor")).toBeLessThan(at("loudnorm"));
    expect(LOUDNORM).toContain(`I=${VOICE_TARGETS.integratedLufs}`);
    expect(POLISH_FILTERS).toContain(`stop_duration=${GAP_CUT_S}`);
    expect(GAP_CUT_S * 1000).toBeLessThan(VOICE_TARGETS.maxGapMs);
  });
  test("the second pass normalises linearly with the first pass's measurements", () => {
    expect(parseLoudnorm(pass1)).toEqual({
      input_i: "-23.75",
      input_tp: "-3.75",
      input_lra: "1.40",
      input_thresh: "-33.91",
      target_offset: "0.63",
    });
    expect(secondPassFilter(parseLoudnorm(pass1))).toMatch(
      /measured_I=-23\.75:measured_TP=-3\.75:measured_LRA=1\.40:measured_thresh=-33\.91:offset=0\.63:linear=true$/,
    );
  });
  test("a first pass with no measurement fails the job", async () => {
    expect(() => parseLoudnorm("no json here")).toThrow(JobFailure);
    expect(() => parseLoudnorm(pass1.replace('"-23.75"', '"-inf"'))).toThrow(
      "ffmpeg loudnorm gave no input_i: is the take silent?",
    );
    expect(() => parseLoudnorm('{ "input_i" : oops }')).toThrow(JobFailure);
  });
});

describe("measuring the take", () => {
  test("reads the integrated loudness, the true peak and the longest gap", () => {
    expect(parseMeasure(measured)).toEqual({
      integratedLufs: -14.3,
      truePeakDb: -1.5,
      longestGapMs: 357,
    });
  });
  test("a take with no pause has no gap; a silent or unmeasured take fails", () => {
    const summary = measured.slice(measured.indexOf("[Parsed_ebur128"));
    expect(parseMeasure(summary).longestGapMs).toBe(0);
    expect(() =>
      parseMeasure(summary.replace("-14.3 LUFS", "-inf LUFS")),
    ).toThrow("the take is silent");
    expect(() => parseMeasure("nothing")).toThrow(
      "ffmpeg ebur128 printed no summary",
    );
  });
});

describe("word timings (FR-VO-5)", () => {
  test("one word per whisper segment; punctuation joins the word before", async () => {
    const words = whisperWords(await fixture("voice/whisper-en"));
    expect(words).toHaveLength(140);
    expect(words[0]).toEqual({ text: "Three", startMs: 10, endMs: 340 });
    expect(
      whisperWords({
        transcription: [
          { text: "", offsets: { from: 0, to: 10 } },
          { text: ".", offsets: { from: 10, to: 20 } },
          { text: " Hi", offsets: { from: 20, to: 300 } },
          { text: "!", offsets: { from: 300, to: 340 } },
        ],
      }),
    ).toEqual([{ text: "Hi!", startMs: 20, endMs: 340 }]);
    expect(() => whisperWords({ transcription: [{ text: 1 }] })).toThrow(
      "whisper.cpp wrote an unexpected JSON file",
    );
    expect(() => whisperWords(null)).toThrow(JobFailure);
  });
  test("captions take the script's spelling, even where whisper heard a word wrong", async () => {
    const heard = whisperWords(await fixture("voice/whisper-en"));
    expect(heard.map((w) => w.text)).toContain("sent"); // "st", as heard
    const words = alignToScript(heard, narration(script), 42_106);
    expect(words.map((w) => w.text).join(" ")).toBe(narration(script));
    expect(words.every((w) => w.highlight === false)).toBe(true);
  });
  test("script words between anchors share the heard time; extra heard words are dropped", () => {
    const words = alignToScript(
      [
        { text: "Git", startMs: 0, endMs: 300 },
        { text: "um", startMs: 250, endMs: 400 },
        { text: "status.", startMs: 380, endMs: 900 },
        { text: "jicots", startMs: 900, endMs: 1500 },
        { text: "now.", startMs: 1500, endMs: 1800 },
      ],
      "git status. git co now. Bye",
      2000,
    );
    expect(words).toEqual([
      { text: "git", startMs: 0, endMs: 300, highlight: false },
      { text: "status.", startMs: 380, endMs: 900, highlight: false },
      { text: "git", startMs: 900, endMs: 1260, highlight: false },
      { text: "co", startMs: 1260, endMs: 1500, highlight: false },
      { text: "now.", startMs: 1500, endMs: 1800, highlight: false },
      // Not heard at all: from the last word to the end of the take.
      { text: "Bye", startMs: 1800, endMs: 2000, highlight: false },
    ]);
    expect(
      alignToScript([{ text: "Hello", startMs: 0, endMs: 10 }], "", 10),
    ).toEqual([]);
  });
});

describe("voices (FR-VO-1, ADR-M7)", () => {
  test("Kokoro voice names carry their language", () => {
    expect(kokoroLanguage("af_heart")).toBe("en");
    expect(kokoroLanguage("bm_george")).toBe("en");
    expect(kokoroLanguage("ff_siwis")).toBe("fr");
    expect(kokoroLanguage("jf_alpha")).toBeUndefined();
    expect(kokoroLanguage("heart")).toBeUndefined();
  });
  test("a voice this worker cannot speak is refused before any work", () => {
    const lib = (voice: string, engine = "kokoro") => ({
      source: "library" as const,
      engine,
      voice,
    });
    expect(checkVoice(lib("af_heart"), "en")).toBe("af_heart");
    expect(checkVoice(lib("ff_siwis"), "fr")).toBe("ff_siwis");
    expect(() =>
      checkVoice({ source: "clone", engine: "chatterbox" }, "fr"),
    ).toThrow("cloned voices come with V1-27");
    expect(() => checkVoice(lib("x", "piper"), "en")).toThrow(
      "the voice engine piper is not available",
    );
    expect(() => checkVoice(lib("jf_alpha"), "en")).toThrow(
      "jf_alpha is not a Kokoro voice in English or French",
    );
    expect(() => checkVoice(lib("af_heart"), "fr")).toThrow(
      "the voice af_heart speaks en; the channel writes fr",
    );
  });
});

describe("running tools", () => {
  test("gpu-check (T6): reads the device from the probe's last line", async () => {
    const answer =
      (stdout: string): Exec =>
      async () => ({
        code: 0,
        stdout,
        stderr: "",
        timedOut: false,
        durationMs: 1,
      });
    await expect(
      gpuCheck(answer('noise\n{"device":"mps","torch":"2.7.0"}\n'), workdir),
    ).resolves.toEqual({ device: "mps", torch: "2.7.0" });
    await expect(
      gpuCheck(answer('{"device":"cpu","torch":"2.7.0"}'), workdir),
    ).resolves.toMatchObject({ device: "cpu" });
    await expect(gpuCheck(answer("Traceback"), workdir)).rejects.toThrow(
      "gpu_check.py printed no JSON: Traceback",
    );
    await expect(
      gpuCheck(answer('{"device":"cuda","torch":"2"}'), workdir),
    ).rejects.toThrow("gpu_check.py printed an unexpected answer");
  });
  test("the tools get no Studio or worker secret", () => {
    const env = toolEnv({
      PATH: "/bin",
      HOME: "/home/w",
      HF_HOME: "/models/hf",
      WORKER_TOKEN: "secret",
      STUDIO_URL: "http://studio",
    });
    expect(env).toMatchObject({ PATH: "/bin", HF_HOME: "/models/hf" });
    expect(env).not.toHaveProperty("WORKER_TOKEN");
    expect(env).not.toHaveProperty("STUDIO_URL");
  });
  test("a failing or slow tool fails the job with its own words", async () => {
    const result =
      (over: object): Exec =>
      async () => ({
        code: 0,
        stdout: "",
        stderr: "",
        timedOut: false,
        durationMs: 1,
        ...over,
      });
    const opts = { cwd: workdir, timeoutMs: 2000 };
    const slow = await failure(
      runTool(result({ timedOut: true, code: null }), "uv", [], opts),
    );
    expect([slow.reason, slow.message]).toEqual([
      "timeout",
      "uv took longer than 2 s",
    ]);
    const broken = await failure(
      runTool(
        result({ code: 1, stderr: "line 1\nInvalid argument\n" }),
        "ffmpeg",
        [],
        opts,
      ),
    );
    expect([broken.reason, broken.message]).toEqual([
      "error",
      "ffmpeg exited with 1: line 1\nInvalid argument",
    ]);
  });
});

const VOICE = {
  source: "library",
  engine: "kokoro",
  voice: "af_heart",
} as const;
const job = (input: unknown): ClaimedJob => ({
  id: "6f1c1b7e-0000-4000-8000-000000000031",
  kind: "voice",
  stepId: "6f1c1b7e-0000-4000-8000-000000000032",
  stepVersion: 1,
  attempt: 1,
  input,
});
const voiceInput = (over: Partial<VoiceInput> = {}) => ({
  language: "en",
  text: narration(script),
  voice: VOICE,
  comment: null,
  ...over,
});
const ASSET = "6f1c1b7e-0000-4000-8000-0000000000a1";
const TAKE = new TextEncoder().encode("RIFF a polished take");

/** The Studio side of an upload, recorded. */
function studio() {
  const calls: { create: unknown[]; upload: unknown[] } = {
    create: [],
    upload: [],
  };
  const client = {
    createAsset: async (request: unknown) => {
      calls.create.push(request);
      return { assetId: ASSET, uploadUrl: "http://storage/put" };
    },
    upload: async (url: string, body: Uint8Array, mime: string) => {
      calls.upload.push([url, body.byteLength, mime]);
    },
  } as unknown as StudioClient;
  return { client, calls };
}

/** Replays the recorded tool run: each tool writes what the next one reads. */
function replay(measure = measured): Exec & { calls: ProcessRequest[] } {
  const calls: ProcessRequest[] = [];
  const exec: Exec = async (request) => {
    calls.push(request);
    const out = { code: 0, stdout: "", stderr: "", timedOut: false };
    const { command, args, cwd } = request;
    if (command === "ffprobe")
      return { ...out, stdout: "42.106208\n", durationMs: 30 };
    if (command === "whisper-cli") {
      await writeFile(
        join(cwd, "words.json"),
        JSON.stringify(await fixture("voice/whisper-en")),
      );
      return { ...out, durationMs: 1900 };
    }
    if (command === "ffmpeg" && args.at(-1) === "take.wav")
      await writeFile(join(cwd, "take.wav"), TAKE);
    if (command === "ffmpeg" && args.join(" ").includes("print_format=json"))
      return { ...out, stderr: pass1, durationMs: 600 };
    if (command === "ffmpeg" && args.join(" ").includes("ebur128"))
      return { ...out, stderr: measure, durationMs: 100 };
    return { ...out, durationMs: 10 };
  };
  return Object.assign(exec, { calls });
}

const ctx = (client: StudioClient): JobContext => ({
  workdir,
  runtime: "macos-gpu",
  signal: new AbortController().signal,
  studio: client,
});

describe("the voice job", () => {
  test("speaks, polishes, measures, times the words, then uploads the take", async () => {
    const exec = replay();
    const { client, calls } = studio();
    const result = await voiceHandler({
      exec,
      whisperModel: "/models/ggml-small.bin",
      voiceProject: "/app/voice",
    })(job(voiceInput()), ctx(client));

    expect(exec.calls.map((c) => c.command)).toEqual([
      "uv",
      "ffmpeg",
      "ffmpeg",
      "ffprobe",
      "ffmpeg",
      "ffmpeg",
      "whisper-cli",
    ]);
    expect(exec.calls[0]!.args).toEqual([
      "run",
      "--frozen",
      "--no-build",
      "--quiet",
      "--project",
      "/app/voice",
      "python",
      "/app/voice/kokoro_tts.py",
      join(workdir, "narration.txt"),
      "af_heart",
      join(workdir, "raw.wav"),
    ]);
    expect(await readFile(join(workdir, "narration.txt"), "utf8")).toBe(
      narration(script),
    );
    expect(exec.calls[6]!.args).toEqual(
      expect.arrayContaining(["-m", "/models/ggml-small.bin", "-l", "en"]),
    );
    expect(exec.calls.every((c) => !("WORKER_TOKEN" in c.env))).toBe(true);

    const output = VoiceOutput.parse(result.output);
    expect(output).toMatchObject({
      audioAssetId: ASSET,
      durationMs: 42_106,
      integratedLufs: -14.3,
      longestGapMs: 357,
    });
    expect(output.words.map((w) => w.text).join(" ")).toBe(narration(script));
    expect(result.assetIds).toEqual([ASSET]);
    expect(calls.create).toEqual([
      {
        kind: "voice_take",
        bytes: TAKE.byteLength,
        sha256: createHash("sha256").update(TAKE).digest("hex"),
        mime: "audio/wav",
        jobId: job(null).id,
      },
    ]);
    expect(calls.upload).toEqual([
      ["http://storage/put", TAKE.byteLength, "audio/wav"],
    ]);
  });

  test("a take that misses the targets fails as invalid output, and nothing is uploaded", async () => {
    const { client, calls } = studio();
    const quiet = measured
      .replace("-14.3 LUFS", "-17.2 LUFS")
      .replace("silence_duration: 0.356833", "silence_duration: 0.9");
    const error = await failure(
      voiceHandler({ exec: replay(quiet), whisperModel: "/m.bin" })(
        job(voiceInput()),
        ctx(client),
      ),
    );
    expect(error.reason).toBe("invalid_output");
    expect(error.message).toBe(
      "the take is at -17.2 LUFS; the target is -14 ±1; a gap of 900 ms is left; gaps must be ≤ 400 ms",
    );
    expect(calls.create).toEqual([]);
  });

  test("bad input, a voice it cannot speak, or no whisper model fail before any tool runs", async () => {
    const exec = replay();
    const run = (input: unknown, whisperModel?: string) =>
      failure(
        voiceHandler({ exec, whisperModel })(job(input), ctx(studio().client)),
      );
    expect((await run({ text: "" }, "/m.bin")).message).toMatch(
      /^invalid voice input: /,
    );
    expect((await run(voiceInput({ language: "fr" }), "/m.bin")).message).toBe(
      "the voice af_heart speaks en; the channel writes fr",
    );
    expect((await run(voiceInput())).message).toBe(
      "WHISPER_MODEL is not set on this worker",
    );
    expect(exec.calls).toEqual([]);
  });

  test("whisper hearing nothing fails as invalid output", async () => {
    const recorded = replay();
    const silent: Exec = async (request) => {
      const result = await recorded(request);
      if (request.command === "whisper-cli")
        await writeFile(
          join(request.cwd, "words.json"),
          JSON.stringify({ transcription: [] }),
        );
      return result;
    };
    const error = await failure(
      voiceHandler({ exec: silent, whisperModel: "/m.bin" })(
        job(voiceInput()),
        ctx(studio().client),
      ),
    );
    expect([error.reason, error.message]).toEqual([
      "invalid_output",
      "whisper.cpp heard no words in the take",
    ]);
  });

  test("the registry has the voice job only with its tools", () => {
    expect(createHandlers({})).not.toHaveProperty("voice");
    expect(
      createHandlers({}, { exec: replay(), whisperModel: undefined }),
    ).toHaveProperty("voice");
  });
});

// Real tools, where they exist (FFmpeg is not on the CI runner): the same
// chain on generated audio, and the whole job with Kokoro and whisper.cpp
// when WHISPER_MODEL points to a model (npm run test:voice -w @media/worker).
const has = (command: string) => {
  try {
    execFileSync("which", [command], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const FFMPEG = has("ffmpeg") && has("ffprobe");
const KOKORO =
  FFMPEG &&
  has("uv") &&
  has("whisper-cli") &&
  existsSync(process.env.WHISPER_MODEL ?? "");

describe.runIf(FFMPEG)("the polish chain on real audio", () => {
  test("a quiet take with long pauses comes out at −14 LUFS ±1 with gaps ≤ 0.4 s", async () => {
    const dir = await mkdtemp(join(tmpdir(), "voice-ffmpeg-"));
    try {
      // Speech-like bursts at about −30 LUFS with pauses of 0.3, 0.9 and 2 s.
      const burst = (f: number) =>
        `sine=f=${f}:d=1.5,volume=0.04,tremolo=f=5:d=0.9`;
      execFileSync(
        "ffmpeg",
        [
          "-loglevel",
          "error",
          "-y",
          ...["-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono:d=0.6"],
          ...["-f", "lavfi", "-i", burst(220)],
          ...["-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono:d=0.3"],
          ...["-f", "lavfi", "-i", burst(330)],
          ...["-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono:d=0.9"],
          ...["-f", "lavfi", "-i", burst(260)],
          ...["-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono:d=2"],
          ...["-f", "lavfi", "-i", burst(300)],
          "-filter_complex",
          "[1]aresample=24000[b1];[3]aresample=24000[b2];[5]aresample=24000[b3];[7]aresample=24000[b4];[0][b1][2][b2][4][b3][6][b4]concat=n=8:v=0:a=1",
          "-ac",
          "1",
          "raw.wav",
        ],
        { cwd: dir },
      );
      await polish(execProcess, dir, "raw.wav", "take.wav");
      const take = await measureTake(execProcess, dir, "take.wav");
      expect(
        Math.abs(take.integratedLufs - VOICE_TARGETS.integratedLufs),
      ).toBeLessThanOrEqual(VOICE_TARGETS.lufsTolerance);
      expect(take.longestGapMs).toBeLessThanOrEqual(VOICE_TARGETS.maxGapMs);
      expect(take.longestGapMs).toBeGreaterThan(250); // the 0.3 s pause stays
      expect(take.truePeakDb).toBeLessThanOrEqual(-1);
      // 4 × 1.5 s of sound, the 0.3 s pause, two pauses cut to ≈ 0.35 s;
      // the leading silence is trimmed.
      expect(take.durationMs).toBeGreaterThan(6500);
      expect(take.durationMs).toBeLessThan(7300);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe.runIf(KOKORO)("the voice job with Kokoro and whisper.cpp", () => {
  test.each([
    { language: "en", voice: "af_heart", name: "en-script" },
    { language: "fr", voice: "ff_siwis", name: "fr-script" },
  ] as const)(
    "$language: $voice reads the script within the targets, with every word timed",
    async ({ language, voice, name }) => {
      const dir = await mkdtemp(join(tmpdir(), "voice-kokoro-"));
      try {
        const words = narration(
          (await fixture(`script/${name}`)) as ScriptOutput,
        );
        const { client } = studio();
        const result = await voiceHandler({
          exec: execProcess,
          whisperModel: process.env.WHISPER_MODEL,
        })(
          job(
            voiceInput({ language, text: words, voice: { ...VOICE, voice } }),
          ),
          {
            ...ctx(client),
            workdir: dir,
          },
        );
        const output = VoiceOutput.parse(result.output);
        expect(output.words.map((w) => w.text).join(" ")).toBe(words);
        // Almost every word is heard where it is spoken.
        const timed = output.words.filter((w) => w.endMs - w.startMs >= 60);
        expect(timed.length / output.words.length).toBeGreaterThan(0.95);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    300_000,
  );
});

describe.runIf(KOKORO && process.platform === "darwin")(
  "gpu-check on this Mac (T6)",
  () => {
    test("the voice environment computes on the GPU", async () => {
      expect((await gpuCheck(execProcess, workdir)).device).toBe("mps");
    }, 120_000);
  },
);
