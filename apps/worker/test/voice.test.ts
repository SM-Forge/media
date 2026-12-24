import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execProcess, type Exec, type ProcessRequest } from "@media/agents";
import {
  narration,
  narrationBeats,
  VOICE_TARGETS,
  VoiceOutput,
  VoiceTestOutput,
  type ClaimedJob,
  type JobPhase,
  type ScriptOutput,
  type VoiceConfig,
  type VoiceInput,
  type VoiceSettings,
} from "@media/schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  alignToScript,
  checkVoice,
  cloneDelivery,
  createHandlers,
  FRENCH_RESPELLINGS,
  respell,
  sentenceLines,
  GAP_CUT_S,
  gpuCheck,
  JobFailure,
  kokoroLanguage,
  LOUDNORM,
  measureTake,
  parseLoudnorm,
  parseMeasure,
  BEAT_MS,
  beatFilter,
  beatPoints,
  fitSpeed,
  insertBeats,
  MAX_SPEED,
  MIN_SPEED,
  shiftWords,
  wordsPerMinute,
  LIP_LEAD_MS,
  leadCues,
  parseRhubarb,
  REST_OPEN_LEAD_MS,
  restInPauses,
  polish,
  POLISH_FILTERS,
  polishFilters,
  raise,
  runTool,
  sayWords,
  secondPassFilter,
  toolEnv,
  voiceHandler,
  voiceTestHandler,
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
    const take = parseMeasure(measured);
    expect(take).toMatchObject({
      integratedLufs: -14.3,
      truePeakDb: -1.5,
      longestGapMs: 357,
    });
    expect(take.silences).toHaveLength(29);
    expect(take.silences[0]).toEqual({ startMs: 2097, endMs: 2454 });
    expect(take.silences.at(-1)).toEqual({ startMs: 41_753, endMs: 42_106 });
  });
  test("a silence still open at the end lasts until the take ends; a stray end is ignored", async () => {
    const summary = measured.slice(measured.indexOf("[Parsed_ebur128"));
    expect(
      parseMeasure(
        `silence_end: 0.2 | silence_duration: 0.2\nsilence_start: 1.5\n${summary}`,
      ).silences,
    ).toEqual([{ startMs: 1500, endMs: Infinity }]);
    const open = (at: string) =>
      measureTake(
        replay(`${measured}\nsilence_start: ${at}\n`),
        workdir,
        "take.wav",
      );
    expect((await open("42.05")).silences.at(-1)).toEqual({
      startMs: 42_050,
      endMs: 42_106,
    });
    expect((await open("42.2")).silences.at(-1)).toEqual({
      startMs: 41_753,
      endMs: 42_106,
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
    expect(checkVoice(lib("af_heart"), "en")).toEqual({
      kind: "library",
      voice: "af_heart",
    });
    expect(checkVoice(lib("ff_siwis"), "fr")).toMatchObject({
      voice: "ff_siwis",
    });
    // V1-27b: the owner's clone, on macos-gpu only (ADR-M7).
    const clone = { ...CLONE, sampleAssetIds: [SAMPLE] };
    expect(checkVoice(clone, "en")).toEqual({
      kind: "clone",
      delivery: "native",
      sampleAssetIds: [SAMPLE],
    });
    expect(checkVoice({ ...clone, delivery: "clone" }, "en")).toMatchObject({
      delivery: "clone",
    });
    // French is always the direct clone (FR-VO-3).
    expect(checkVoice({ ...clone, delivery: "native" }, "fr")).toMatchObject({
      delivery: "clone",
    });
    expect(() => checkVoice({ ...clone, engine: "xtts" }, "fr")).toThrow(
      "the clone engine xtts is not available; cloned voices use chatterbox (ADR-M7)",
    );
    expect(() => checkVoice(clone, "fr", "linux-cpu")).toThrow(
      "cloned voices run on macos-gpu only (ADR-M7); this worker is linux-cpu",
    );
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

const SAMPLE = "6f1c1b7e-0000-4000-8000-0000000000b1";
const CLONE = {
  source: "clone" as const,
  engine: "chatterbox",
  sampleAssetIds: [SAMPLE],
};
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
const SPEECH = "6f1c1b7e-0000-4000-8000-0000000000a2";
const TAKE = new TextEncoder().encode("RIFF a polished take");

/** The Studio side of an upload, recorded. */
function studio() {
  const calls: { create: unknown[]; upload: unknown[]; download: string[] } = {
    create: [],
    upload: [],
    download: [],
  };
  const client = {
    createAsset: async (request: unknown) => {
      calls.create.push(request);
      return {
        assetId: calls.create.length === 1 ? ASSET : SPEECH,
        uploadUrl: "http://storage/put",
      };
    },
    upload: async (url: string, body: Uint8Array, mime: string) => {
      calls.upload.push([url, body.byteLength, mime]);
    },
    assetUrl: async (assetId: string) => `http://storage/get/${assetId}`,
    download: async (url: string) => {
      calls.download.push(url);
      return new TextEncoder().encode("a sample");
    },
  } as unknown as StudioClient;
  return { client, calls };
}

/** Replays the recorded tool run: each tool writes what the next one reads. */
function replay(
  measure = measured,
  rhubarb?: unknown,
): Exec & { calls: ProcessRequest[] } {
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
    if (command === "ffmpeg" && /^(take|raised)\.wav$/.test(args.at(-1)!))
      await writeFile(join(cwd, args.at(-1)!), TAKE);
    if (command === "uv" && args.some((a) => a.endsWith("kokoro_tts.py")))
      await writeFile(args[10]!, TAKE);
    // Kokoro with a parts folder (V1-27b): one WAV per sentence line.
    if (
      command === "uv" &&
      args.some((a) => a.endsWith("kokoro_tts.py")) &&
      args.length > 12
    )
      for (const n of ["00", "01", "02"])
        await writeFile(join(cwd, args.at(-1)!, `${n}.wav`), TAKE);
    if (command === "ffmpeg" && args.at(-1) === "beats.wav")
      await writeFile(join(cwd, "beats.wav"), TAKE);
    if (command === "rhubarb") {
      await writeFile(
        join(cwd, "cues.json"),
        JSON.stringify(rhubarb ?? (await fixture("voice/rhubarb-en"))),
      );
      return { ...out, durationMs: 400 };
    }
    if (command === "ffmpeg" && args.join(" ").includes("print_format=json"))
      return { ...out, stderr: pass1, durationMs: 600 };
    if (command === "ffmpeg" && args.join(" ").includes("ebur128"))
      return { ...out, stderr: measure, durationMs: 100 };
    return { ...out, durationMs: 10 };
  };
  return Object.assign(exec, { calls });
}

/** What the last job said it was doing (FR-PL-10). */
let phases: JobPhase[] = [];
const ctx = (client: StudioClient): JobContext => ({
  workdir,
  runtime: "macos-gpu",
  signal: new AbortController().signal,
  report: ({ phase }) => {
    if (phases.at(-1) !== phase) phases.push(phase);
  },
  studio: client,
});

describe("lip sync (V11-02b, FR-AV-1)", () => {
  test("a channel with an avatar: Rhubarb reads the polished take, phonetically", async () => {
    const exec = replay();
    const { client } = studio();
    const result = await voiceHandler({
      exec,
      whisperModel: "/models/ggml-small.bin",
    })(job(voiceInput({ lipSync: true })), ctx(client));
    const call = exec.calls.at(-1)!;
    expect(call.command).toBe("rhubarb");
    expect(call.args).toEqual([
      "-r",
      "phonetic",
      "-f",
      "json",
      "-q",
      "-o",
      "cues.json",
      "take.wav",
    ]);
    expect(call.env).not.toHaveProperty("WORKER_TOKEN");
    const output = VoiceOutput.parse(result.output);
    // The recorded answer (28 cues over 5.09 s), in ms, one frame early (T3),
    // and at rest in the measured pauses of 250 ms or more.
    expect(output.mouthCues![0]).toEqual({
      startMs: 0,
      endMs: 200 - LIP_LEAD_MS,
      shape: "B",
    });
    expect(output.mouthCues).toContainEqual({
      startMs: 2097,
      endMs: 2454 - REST_OPEN_LEAD_MS,
      shape: "X",
    });
    expect(output.mouthCues!.at(-1)).toEqual({
      startMs: 41_753,
      endMs: 42_106 - REST_OPEN_LEAD_MS,
      shape: "X",
    });
  });

  test("cues past the end of the take are cut to it, or dropped", async () => {
    const exec = replay(measured, {
      mouthCues: [
        { start: 0, end: 1, value: "B" },
        { start: 41.9, end: 43, value: "X" },
        { start: 42.2, end: 43, value: "X" },
      ],
    });
    const { client } = studio();
    const result = await voiceHandler({
      exec,
      whisperModel: "/models/ggml-small.bin",
    })(job(voiceInput({ lipSync: true })), ctx(client));
    const cues = VoiceOutput.parse(result.output).mouthCues!;
    expect(cues[0]).toEqual({ startMs: 0, endMs: 967, shape: "B" });
    // The last pause rests until 66 ms before its end; Rhubarb's own X goes on.
    expect(cues.at(-1)).toEqual({ startMs: 41_753, endMs: 42_106, shape: "X" });
  });

  test("restInPauses: the mouth rests in long pauses and opens shortly before speech", () => {
    const cues = [
      { startMs: 0, endMs: 300, shape: "B" },
      { startMs: 300, endMs: 900, shape: "C" },
      { startMs: 900, endMs: 1000, shape: "X" },
      { startMs: 1000, endMs: 1500, shape: "D" },
    ] as const;
    expect(
      restInPauses(cues, [
        { startMs: 400, endMs: 800 },
        { startMs: 950, endMs: 1150 },
      ]),
    ).toEqual([
      { startMs: 0, endMs: 300, shape: "B" },
      { startMs: 300, endMs: 400, shape: "C" },
      { startMs: 400, endMs: 734, shape: "X" },
      { startMs: 734, endMs: 900, shape: "C" },
      { startMs: 900, endMs: 1000, shape: "X" },
      { startMs: 1000, endMs: 1500, shape: "D" },
    ]);
    // A rest that touches an X cue joins it; one rest can cover several cues.
    expect(
      restInPauses(cues, [{ startMs: 250, endMs: 1100 }], { openLeadMs: 50 }),
    ).toEqual([
      { startMs: 0, endMs: 250, shape: "B" },
      { startMs: 250, endMs: 1050, shape: "X" },
      { startMs: 1050, endMs: 1500, shape: "D" },
    ]);
    // Too short to rest, or shorter than the opening lead: nothing changes.
    expect(
      restInPauses(cues, [{ startMs: 100, endMs: 300 }], {
        minMs: 50,
        openLeadMs: 250,
      }),
    ).toEqual(cues);
  });

  test("leadCues: one frame earlier; the first cue still starts at 0; none left empty", () => {
    expect(
      leadCues(
        [
          { startMs: 0, endMs: 100, shape: "X" },
          { startMs: 100, endMs: 120, shape: "B" },
          { startMs: 120, endMs: 400, shape: "D" },
        ],
        33,
      ),
    ).toEqual([
      { startMs: 0, endMs: 67, shape: "X" },
      { startMs: 67, endMs: 87, shape: "B" },
      { startMs: 87, endMs: 367, shape: "D" },
    ]);
    expect(leadCues([{ startMs: 0, endMs: 20, shape: "X" }], 33)).toEqual([]);
  });

  test("Rhubarb's answer: seconds become ms; a broken answer fails the job", async () => {
    expect(
      parseRhubarb(
        JSON.stringify({
          mouthCues: [
            { start: 0, end: 0.0004, value: "X" },
            { start: 0.0004, end: 0.25, value: "D" },
          ],
        }),
      ),
    ).toEqual([{ startMs: 0, endMs: 250, shape: "D" }]);
    expect(() => parseRhubarb("not json")).toThrow("rhubarb wrote no JSON");
    expect(() => parseRhubarb("{}")).toThrow(
      "rhubarb's answer has no mouthCues",
    );
    expect(() =>
      parseRhubarb(
        JSON.stringify({ mouthCues: [{ start: 0, end: 1, value: "Z" }] }),
      ),
    ).toThrow("rhubarb gave an unexpected cue");
  });

  test("the voice output refuses overlapping cues, or cues outside the take", () => {
    const base = {
      audioAssetId: ASSET,
      durationMs: 1000,
      integratedLufs: -14,
      longestGapMs: 100,
      words: [{ text: "Hi", startMs: 0, endMs: 300, highlight: false }],
    };
    expect(
      VoiceOutput.safeParse({
        ...base,
        mouthCues: [
          { startMs: 0, endMs: 300, shape: "B" },
          { startMs: 200, endMs: 400, shape: "C" },
        ],
      }).success,
    ).toBe(false);
    expect(
      VoiceOutput.safeParse({
        ...base,
        mouthCues: [{ startMs: 900, endMs: 1200, shape: "X" }],
      }).success,
    ).toBe(false);
    expect(
      VoiceOutput.safeParse({
        ...base,
        mouthCues: [{ startMs: 0, endMs: 1000, shape: "X" }],
      }).success,
    ).toBe(true);
  });
});

describe("pace and beats (V1-29a)", () => {
  const pace = { minWpm: 195, maxWpm: 230 };
  test("the speaking rate; a take off the pace gets a speed toward its middle", () => {
    expect(wordsPerMinute(150, 60_000)).toBe(150);
    const take = (words: number, pauseMs = 0, beatMs = 0) => ({
      words,
      durationMs: 60_000,
      pauseMs,
      beatMs,
    });
    expect(fitSpeed(1, take(200), pace)).toBeUndefined();
    // 160 words a minute: to 212.5, the middle.
    expect(fitSpeed(1, take(160), pace)).toBe(1.33);
    expect(fitSpeed(1.2, take(250), pace)).toBe(1.02);
    // Only the speech scales: with 10 s of pauses it must speed up more.
    expect(fitSpeed(1, take(160, 10_000), pace)).toBe(1.42);
    // The beats to come count: 200 words in 62 s are below the pace.
    expect(fitSpeed(1, take(200, 0, 2000), pace)).toBe(1.1);
    expect(fitSpeed(1, take(60), pace)).toBe(MAX_SPEED);
    expect(fitSpeed(1, take(600), pace)).toBe(MIN_SPEED);
    // Pauses longer than the whole target: as fast as it goes.
    expect(
      fitSpeed(
        1,
        { words: 400, durationMs: 200_000, pauseMs: 190_000, beatMs: 0 },
        pace,
      ),
    ).toBe(MAX_SPEED);
  });

  const w = (text: string, startMs: number, endMs: number) => ({
    text,
    startMs,
    endMs,
    highlight: false,
  });
  const words = [
    w("One.", 0, 400),
    w("Two.", 600, 1000),
    w("Three,", 1200, 1600),
    w("four.", 1600, 2000),
  ];

  test("a beat draws out the longest pause near a section change", () => {
    const silences = [
      { startMs: 380, endMs: 450 },
      { startMs: 420, endMs: 620 },
      { startMs: 1010, endMs: 1210 },
    ];
    expect(beatPoints(words, [1, 2], silences)).toEqual([
      { atMs: 520, addMs: BEAT_MS - 200 },
      { atMs: 1110, addMs: BEAT_MS - 200 },
    ]);
  });
  test("no beat where the words run on, the pause is long enough, or the index is outside", () => {
    expect(beatPoints(words, [3], [{ startMs: 100, endMs: 300 }])).toEqual([]);
    expect(beatPoints(words, [1], [{ startMs: 410, endMs: 790 }])).toEqual([]);
    expect(beatPoints(words, [0, 4, 9], [{ startMs: 0, endMs: 3000 }])).toEqual(
      [],
    );
    // Two changes near the same pause share one beat.
    expect(beatPoints(words, [2, 3], [{ startMs: 1000, endMs: 1200 }])).toEqual(
      [{ atMs: 1100, addMs: BEAT_MS - 200 }],
    );
  });
  test("the words after a beat move by it; the FFmpeg graph cuts and fills", () => {
    const points = [
      { atMs: 500, addMs: 100 },
      { atMs: 1100, addMs: 50 },
    ];
    expect(shiftWords(words, points).map((x) => x.startMs)).toEqual([
      0, 700, 1350, 1750,
    ]);
    expect(beatFilter(points)).toBe(
      [
        "[0:a]atrim=start=0:end=0.5,asetpts=PTS-STARTPTS[a0]",
        "aevalsrc=0:channel_layout=mono:sample_rate=48000:duration=0.1[s0]",
        "[0:a]atrim=start=0.5:end=1.1,asetpts=PTS-STARTPTS[a1]",
        "aevalsrc=0:channel_layout=mono:sample_rate=48000:duration=0.05[s1]",
        "[0:a]atrim=start=1.1,asetpts=PTS-STARTPTS[a2]",
        "[a0][s0][a1][s1][a2]concat=n=5:v=0:a=1[out]",
      ].join(";"),
    );
  });

  test("a take off the channel's pace is spoken again, at the fitted speed", async () => {
    const exec = replay();
    const { client } = studio();
    // The recorded take: 42.1 s for the script's words.
    const wpm = wordsPerMinute(narration(script).split(/\s+/).length, 42_106);
    const fast = { minWpm: 230, maxWpm: 260 };
    const result = await voiceHandler({
      exec,
      whisperModel: "/models/ggml-small.bin",
    })(job(voiceInput({ pace: fast })), ctx(client));
    const speeds = exec.calls
      .filter((c) => c.command === "uv")
      .map((c) => c.args.at(-1));
    const pauseMs = parseMeasure(measured).silences.reduce(
      (sum, x) => sum + x.endMs - x.startMs,
      0,
    );
    const words = narration(script).split(/\s+/).length;
    expect(speeds).toEqual([
      "1.00",
      fitSpeed(
        1,
        { words, durationMs: 42_106, pauseMs, beatMs: 0 },
        fast,
      )!.toFixed(2),
    ]);
    expect(VoiceOutput.parse(result.output).wordsPerMinute).toBe(
      Math.round(wpm),
    );
    // Inside the pace: spoken once.
    const once = replay();
    await voiceHandler({ exec: once, whisperModel: "/models/ggml-small.bin" })(
      job(voiceInput({ pace: { minWpm: 180, maxWpm: 220 } })),
      ctx(client),
    );
    expect(once.calls.filter((c) => c.command === "uv")).toHaveLength(1);
  });

  test("a beat before each section: silence goes in where the take pauses, and the words move", async () => {
    const { client } = studio();
    const run = async (beats?: number[]) => {
      const exec = replay();
      const result = await voiceHandler({
        exec,
        whisperModel: "/models/ggml-small.bin",
      })(job(voiceInput(beats ? { beats } : {})), ctx(client));
      return { exec, words: VoiceOutput.parse(result.output).words };
    };
    const plain = await run();
    const beats = narrationBeats(script);
    const drawn = await run(beats);
    const graph = drawn.exec.calls.find((c) =>
      c.args.includes("-filter_complex"),
    );
    expect(graph?.args.at(-1)).toBe("beats.wav");
    expect(
      plain.exec.calls.some((c) => c.args.includes("-filter_complex")),
    ).toBe(false);
    // The last word comes later by every beat put in before it.
    expect(drawn.words.at(-1)!.startMs).toBeGreaterThan(
      plain.words.at(-1)!.startMs,
    );
    expect(drawn.words[0]).toEqual(plain.words[0]);
  });
});

describe("the voice job", () => {
  test("speaks, polishes, measures, times the words, then uploads the take", async () => {
    phases = [];
    const exec = replay();
    const { client, calls } = studio();
    const result = await voiceHandler({
      exec,
      whisperModel: "/models/ggml-small.bin",
      voiceProject: "/app/voice",
    })(job(voiceInput()), ctx(client));

    expect(phases).toEqual(["speaking", "polishing", "timing", "uploading"]);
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
      "1.00",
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

describe("the owner's clone (V1-27b, ADR-M7)", () => {
  const clone = (language: "en" | "fr", over: Partial<VoiceInput> = {}) =>
    voiceInput({
      language,
      voice: { ...CLONE, sampleAssetIds: [SAMPLE, ASSET] },
      ...over,
    });
  const run = async (input: unknown, exec = replay()) => {
    const { client, calls } = studio();
    const result = await voiceHandler({
      exec,
      whisperModel: "/models/ggml-small.bin",
      voiceProject: "/app/voice",
      cloneProject: "/app/clone",
    })(job(input), ctx(client));
    const steps = exec.calls.map((c) =>
      c.command === "uv"
        ? `uv ${c.args.at(7)!.split("/").at(-1)} ${c.args[8]}`
        : `${c.command} ${c.args.at(-1)}`,
    );
    return { exec, calls, steps, output: VoiceOutput.parse(result.output) };
  };

  test("French: the samples, the reference, then the respelled text in the clone", async () => {
    const text = "Git garde ton commit. Puis HEAD bouge, et les Commits aussi.";
    phases = [];
    const { exec, calls, steps, output } = await run(clone("fr", { text }));
    expect(phases.slice(0, 3)).toEqual(["cloning", "speaking", "polishing"]);
    expect(calls.download).toEqual([
      `http://storage/get/${SAMPLE}`,
      `http://storage/get/${ASSET}`,
    ]);
    expect(steps.slice(0, 5)).toEqual([
      "ffmpeg sample-0.wav",
      "ffmpeg sample-1.wav",
      `uv chatterbox_clone.py ref`,
      `uv chatterbox_clone.py tts`,
      "ffmpeg -",
    ]);
    // Bare names in the job folder: the script refuses any folder part.
    expect(exec.calls[2]!.args.slice(9)).toEqual([
      "ref.wav",
      "sample-0.wav",
      "sample-1.wav",
    ]);
    expect(exec.calls[3]!.args.slice(9)).toEqual([
      "fr",
      "clone.txt",
      "ref.wav",
      "raw.wav",
      // Chatterbox's own exaggeration and temperature, and the first take.
      ...["0.5", "0.8", "0"],
    ]);
    expect(exec.calls[3]!.cwd).toBe(workdir);
    expect(await readFile(join(workdir, "clone.txt"), "utf8")).toBe(
      "Guite garde ton comite. Puis hède bouge, et les Comites aussi.",
    );
    // No Kokoro, and the captions keep the script's words.
    expect(steps.some((x) => x.includes("kokoro"))).toBe(false);
    expect(output.words.length).toBeGreaterThan(0);
    expect(
      exec.calls.every((c) => !c.args.some((a) => a.includes("atempo"))),
    ).toBe(true);
  });

  test("English by default: Kokoro's native voice, sentence by sentence, then the owner's timbre", async () => {
    const { exec, steps } = await run(clone("en"));
    const kokoroCall = exec.calls.find((c) =>
      c.args.some((a) => a.endsWith("kokoro_tts.py")),
    )!;
    expect(kokoroCall.args.slice(8)).toEqual([
      join(workdir, "sentences.txt"),
      "am_michael",
      join(workdir, "raw.wav"),
      "1.00",
      "parts",
    ]);
    expect(await readFile(join(workdir, "sentences.txt"), "utf8")).toBe(
      sentenceLines(narration(script)),
    );
    const vc = exec.calls.find((c) => c.args[8] === "vc")!;
    expect(vc.args.slice(9)).toEqual(["ref.wav", "raw.wav", "parts"]);
    expect(steps.indexOf("uv chatterbox_clone.py vc")).toBeGreaterThan(
      steps.findIndex((x) => x.includes("kokoro_tts.py")),
    );
    expect(steps.some((x) => x === "uv chatterbox_clone.py tts")).toBe(false);
  });

  test("English with delivery clone: the English model, no respelling", async () => {
    const text = "Git keeps your commit.";
    const { exec } = await run(
      clone("en", {
        text,
        voice: { ...CLONE, delivery: "clone" },
      }),
    );
    expect(exec.calls.find((c) => c.args[8] === "tts")!.args[9]).toBe("en");
    expect(await readFile(join(workdir, "clone.txt"), "utf8")).toBe(text);
  });

  test("off the pace: the clone's tempo is fitted once, then polished again", async () => {
    const fast = { minWpm: 230, maxWpm: 260 };
    const { exec } = await run(clone("fr", { pace: fast }));
    const tempo = exec.calls.find((c) =>
      c.args.some((a) => a.startsWith("atempo=")),
    )!;
    const pauseMs = parseMeasure(measured).silences.reduce(
      (sum, x) => sum + x.endMs - x.startMs,
      0,
    );
    const factor = fitSpeed(
      1,
      {
        words: narration(script).split(/\s+/).length,
        durationMs: 42_106,
        pauseMs,
        beatMs: 0,
      },
      fast,
    )!;
    expect(tempo.args.slice(-4)).toEqual([
      "raw.wav",
      "-af",
      `atempo=${factor.toFixed(3)}`,
      "paced.wav",
    ]);
    expect(
      exec.calls.some(
        (c) =>
          c.command === "ffmpeg" &&
          c.args.includes("paced.wav") &&
          c.args.at(-1) === "take.wav",
      ),
    ).toBe(true);
    // The clone is generated only once.
    expect(exec.calls.filter((c) => c.args[8] === "tts")).toHaveLength(1);
  });

  test("respell: French only, whole words, case and plurals kept", () => {
    expect(respell("git status, then git reset HEAD", "en")).toBe(
      "git status, then git reset HEAD",
    );
    expect(respell("Tape git status puis Git unstage.", "fr")).toBe(
      "Tape guite stateusse puis Guite eune-stèdje.",
    );
    expect(respell("GitHub, digit, commits, HEAD", "fr")).toBe(
      "GitHub, digit, comites, hède",
    );
    expect(Object.keys(FRENCH_RESPELLINGS)).toEqual(
      Object.keys(FRENCH_RESPELLINGS).map((k) => k.toLowerCase()),
    );
  });

  test("sentenceLines: one sentence per line", () => {
    expect(sentenceLines(" One. Two? Three: four!  ")).toBe(
      "One.\nTwo?\nThree:\nfour!",
    );
  });

  test("on linux-cpu, or without a sample from Kokoro, the job fails clearly", async () => {
    const exec = replay();
    const error = await failure(
      voiceHandler({ exec, whisperModel: "/m.bin" })(job(clone("fr")), {
        ...ctx(studio().client),
        runtime: "linux-cpu",
      }),
    );
    expect([error.reason, error.message]).toEqual([
      "error",
      "cloned voices run on macos-gpu only (ADR-M7); this worker is linux-cpu",
    ]);
    expect(exec.calls).toEqual([]);
    // Kokoro wrote no part: nothing to convert.
    const recorded = replay();
    const empty: Exec = async (request) =>
      request.args.some((a) => a.endsWith("kokoro_tts.py"))
        ? { code: 0, stdout: "", stderr: "", timedOut: false, durationMs: 1 }
        : recorded(request);
    const none = await failure(
      voiceHandler({ exec: empty, whisperModel: "/m.bin" })(
        job(clone("en")),
        ctx(studio().client),
      ),
    );
    expect(none.message).toBe(
      "kokoro wrote no sentence for the voice conversion",
    );
  });
});

describe("the Voice Lab's settings and test takes (V12-07a, FR-VO-7)", () => {
  const TEXT = "Run kubectl first. Then git status.";
  const PACE = { minWpm: 140, maxWpm: 190 };
  const run = async (
    voice: VoiceConfig,
    over: Record<string, unknown> = {},
    exec = replay(),
  ) => {
    const { client, calls } = studio();
    if (over.speechAssetId)
      await writeFile(join(workdir, "raw.wav"), "of another job");
    const result = await voiceTestHandler({ exec, whisperModel: undefined })(
      {
        ...job({
          language: "en",
          text: TEXT,
          voice,
          pace: PACE,
          speechAssetId: null,
          ...over,
        }),
        kind: "voice_test",
        takeId: "6f1c1b7e-0000-4000-8000-000000000033",
      } as ClaimedJob,
      ctx(client),
    );
    return { result, calls, exec };
  };
  const line = (exec: { calls: ProcessRequest[] }) =>
    exec.calls.map((c) => `${c.command} ${c.args.join(" ")}`);
  const library = (settings?: VoiceSettings): VoiceConfig => ({
    ...VOICE,
    ...(settings ? { settings } : {}),
  });

  test("a voice without settings gets the chain it always had", () => {
    expect(polishFilters()).toBe(POLISH_FILTERS);
    expect(polishFilters({})).toBe(
      "afftdn=nr=12:nf=-50,highpass=f=80,equalizer=f=250:t=q:w=1:g=-2,equalizer=f=3500:t=q:w=1.2:g=2,silenceremove=start_periods=1:start_threshold=-50dB:stop_periods=-1:stop_duration=0.2:stop_threshold=-50dB:stop_silence=0,acompressor=threshold=-24dB:ratio=3:attack=5:release=80:makeup=2",
    );
    expect(cloneDelivery()).toEqual({
      exaggeration: 0.5,
      temperature: 0.8,
      seed: 0,
    });
  });

  test("each setting moves its own part of the chain", () => {
    const filters = polishFilters({
      noiseReduction: 20,
      warmth: 2,
      clarity: -4,
      pauseMs: 320,
    });
    expect(filters).toContain("afftdn=nr=20:");
    expect(filters).toContain("equalizer=f=250:t=q:w=1:g=1,");
    expect(filters).toContain("equalizer=f=3500:t=q:w=1.2:g=-3,");
    expect(filters).toContain("stop_duration=0.32:");
    // The ends of the clone's scales stay inside what its script accepts.
    expect(cloneDelivery({ expressiveness: 0, stability: 0 })).toEqual({
      exaggeration: 0.2,
      temperature: 1.1,
      seed: 0,
    });
    expect(
      cloneDelivery({ expressiveness: 100, stability: 100, seed: 7 }),
    ).toEqual({ exaggeration: 0.8, temperature: 0.5, seed: 7 });
  });

  test("the owner's spellings: whole words, any case, the longest first, never respelled again", () => {
    const words = [
      { word: "git", say: "guitte" },
      { word: "git status", say: "guitte statousse" },
      { word: "C++", say: "C plus plus" },
    ];
    expect(sayWords("Git status, digit, git. C++ !", words)).toBe(
      "guitte statousse, digit, guitte. C plus plus !",
    );
    expect(
      sayWords("git puis commit", words, (part) => respell(part, "fr")),
    ).toBe("guitte puis comite");
    expect(sayWords("git", [])).toBe("git");
  });

  test("a test take: the short text, no word timings, the take and its speech uploaded", async () => {
    phases = [];
    const { result, calls, exec } = await run(library({ speed: 1 }));
    expect(phases).toEqual(["speaking", "polishing", "uploading"]);
    expect(line(exec).some((c) => c.startsWith("whisper-cli"))).toBe(false);
    expect(VoiceTestOutput.parse(result.output)).toMatchObject({
      audioAssetId: ASSET,
      speechAssetId: SPEECH,
      durationMs: 42_106,
    });
    expect(result.assetIds).toEqual([ASSET, SPEECH]);
    expect(calls.create).toHaveLength(2);
    expect(calls.create[0]).toMatchObject({ kind: "voice_take" });
  });

  test("changing only the tone reuses the speech: nothing is spoken again", async () => {
    const { result, calls, exec } = await run(
      library({ speed: 1, warmth: 3 }),
      {
        speechAssetId: SPEECH,
      },
    );
    expect(calls.download).toEqual([`http://storage/get/${SPEECH}`]);
    expect(line(exec).some((c) => c.startsWith("uv "))).toBe(false);
    expect(line(exec).some((c) => c.includes("w=1:g=2.5,"))).toBe(true);
    expect(await readFile(join(workdir, "raw.wav"), "utf8")).toBe("a sample");
    expect(result.output).toMatchObject({
      audioAssetId: ASSET,
      speechAssetId: SPEECH,
    });
    // Only the new take belongs to this job.
    expect(result.assetIds).toEqual([ASSET]);
  });

  test("a library voice at its own speed: spoken once, whatever the pace, words as spelled", async () => {
    const { exec } = await run(
      library({
        speed: 1.2,
        words: [{ word: "kubectl", say: "cube control" }],
      }),
      { pace: { minWpm: 280, maxWpm: 300 } },
    );
    const spoken = exec.calls.filter((c) => c.command === "uv");
    expect(spoken).toHaveLength(1);
    expect(spoken[0]!.args).toContain("1.20");
    expect(await readFile(join(workdir, "narration.txt"), "utf8")).toBe(
      "Run cube control first. Then git status.",
    );
  });

  test("a direct clone: its delivery, one reference sample, its own tempo", async () => {
    const { exec, calls } = await run({
      ...CLONE,
      sampleAssetIds: [SAMPLE, ASSET],
      delivery: "clone",
      settings: {
        reference: ASSET,
        expressiveness: 80,
        stability: 25,
        seed: 12,
        speed: 1.1,
      },
    });
    expect(calls.download).toEqual([`http://storage/get/${ASSET}`]);
    const tts = exec.calls.find((c) => c.args[8] === "tts")!;
    expect(tts.args.slice(-3)).toEqual(["0.68", "0.95", "12"]);
    expect(line(exec).filter((c) => c.includes("atempo=1.100"))).toHaveLength(
      1,
    );
    // Polished once, at that tempo.
    expect(
      exec.calls.filter(
        (c) => c.command === "ffmpeg" && c.args.at(-1) === "take.wav",
      ),
    ).toHaveLength(1);
  });

  test("the native delivery: the chosen voice under the owner's timbre", async () => {
    const { exec } = await run({
      ...CLONE,
      settings: { baseVoice: "bm_george", speed: 1 },
    });
    expect(
      exec.calls.find((c) => c.args.some((a) => a.endsWith("kokoro_tts.py")))!
        .args,
    ).toContain("bm_george");
    expect(exec.calls.some((c) => c.args[8] === "vc")).toBe(true);
  });

  test("a setting the voice does not have, or an unknown one, is refused before any work", async () => {
    const exec = replay();
    const refused = async (voice: unknown) =>
      (await failure(run(voice as VoiceConfig, {}, exec))).message;
    expect(await refused(library({ seed: 3 }))).toBe(
      "invalid voice test input: a library voice has no seed setting",
    );
    expect(await refused({ ...VOICE, settings: { echo: 1 } })).toMatch(
      /^invalid voice test input: Unrecognized key/,
    );
    expect(await refused(library({ speed: 3 }))).toMatch(/^invalid voice test/);
    expect(exec.calls).toEqual([]);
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
  test("insertBeats draws a pause out to the beat on real audio (V1-29a)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "voice-beat-"));
    try {
      const tone = "sine=f=300:d=1:sample_rate=48000";
      execFileSync(
        "ffmpeg",
        [
          ...["-loglevel", "error", "-y"],
          ...["-f", "lavfi", "-i", tone],
          ...["-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono:d=0.2"],
          ...["-f", "lavfi", "-i", tone],
          ...["-filter_complex", "[0][1][2]concat=n=3:v=0:a=1"],
          ...["-ac", "1", "take.wav"],
        ],
        { cwd: dir },
      );
      const before = await measureTake(execProcess, dir, "take.wav");
      const [pause] = before.silences;
      const points = beatPoints(
        [
          { text: "One.", startMs: 0, endMs: pause!.startMs, highlight: false },
          {
            text: "Two.",
            startMs: pause!.endMs,
            endMs: 2200,
            highlight: false,
          },
        ],
        [1],
        before.silences,
      );
      await insertBeats(execProcess, dir, "take.wav", "beats.wav", points);
      const after = await measureTake(execProcess, dir, "beats.wav");
      expect(after.durationMs - before.durationMs).toBeCloseTo(
        points[0]!.addMs,
        -1,
      );
      expect(after.longestGapMs).toBeGreaterThan(BEAT_MS - 20);
      expect(after.longestGapMs).toBeLessThanOrEqual(BEAT_MS + 20);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  test("a very short take whose peaks hold loudnorm back is raised to the target (V12-07a)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "voice-short-"));
    try {
      // About a second of quiet speech-like sound with one sharp peak.
      execFileSync(
        "ffmpeg",
        [
          ...["-loglevel", "error", "-y"],
          ...["-f", "lavfi", "-i", "sine=f=300:d=1.2:sample_rate=48000"],
          "-af",
          "volume='if(between(t,0.5,0.51),4,0.6)':eval=frame",
          ...["-ac", "1", "take.wav"],
        ],
        { cwd: dir },
      );
      const before = await measureTake(execProcess, dir, "take.wav");
      expect(before.integratedLufs).toBeLessThan(-16);
      await raise(execProcess, dir, "take.wav", before.integratedLufs);
      const after = await measureTake(execProcess, dir, "take.wav");
      expect(
        Math.abs(after.integratedLufs - VOICE_TARGETS.integratedLufs),
      ).toBeLessThanOrEqual(VOICE_TARGETS.lufsTolerance);
      expect(after.truePeakDb).toBeLessThanOrEqual(-0.5);
      expect(after.durationMs).toBe(before.durationMs);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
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
      // Every pause, even the 0.3 s one, is cut to ≈ 0.2 s (V1-29a).
      expect(take.longestGapMs).toBeGreaterThan(150);
      expect(take.longestGapMs).toBeLessThan(250);
      expect(take.truePeakDb).toBeLessThanOrEqual(-1);
      // 4 × 1.5 s of sound and three pauses of ≈ 0.2 s; the leading silence
      // is trimmed.
      expect(take.durationMs).toBeGreaterThan(6100);
      expect(take.durationMs).toBeLessThan(6800);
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
    "$language: $voice reads the script within the targets and the STYLE.md pace, with every word timed",
    async ({ language, voice, name }) => {
      const dir = await mkdtemp(join(tmpdir(), "voice-kokoro-"));
      try {
        const source = (await fixture(`script/${name}`)) as ScriptOutput;
        const words = narration(source);
        const pace = { minWpm: 195, maxWpm: 230 }; // the owner's STYLE.md
        const { client } = studio();
        const result = await voiceHandler({
          exec: execProcess,
          whisperModel: process.env.WHISPER_MODEL,
        })(
          job(
            voiceInput({
              language,
              text: words,
              voice: { ...VOICE, voice },
              pace,
              beats: narrationBeats(source),
            }),
          ),
          {
            ...ctx(client),
            workdir: dir,
          },
        );
        const output = VoiceOutput.parse(result.output);
        expect(output.words.map((w) => w.text).join(" ")).toBe(words);
        // V1-29a: the take lands in the pace (#42: EN ran at 145–178).
        expect(output.wordsPerMinute).toBeGreaterThanOrEqual(pace.minWpm);
        expect(output.wordsPerMinute).toBeLessThanOrEqual(pace.maxWpm);
        if (process.env.T3_REPORT)
          await appendFile(
            process.env.T3_REPORT,
            `${JSON.stringify({ pace: language, wpm: output.wordsPerMinute, durationMs: output.durationMs, longestGapMs: output.longestGapMs })}\n`,
          );
        // Almost every word is heard where it is spoken. At the STYLE.md pace
        // (V1-29a), short French words ("tu", "que", "je") last 30–50 ms.
        const timed = output.words.filter((w) => w.endMs - w.startMs >= 30);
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

// T3 (V11-02b): on a real take, the mouth rests in every clear pause. It
// closes within 1 frame of the sound stopping, and opens again before the
// sound starts, by no more than the 125 ms viewers tolerate (ITU-R BT.1359).
// Short pauses inside a phrase keep it open, as in speech.
describe.runIf(KOKORO && has("rhubarb"))("T3: lip sync on a real take", () => {
  test.each([
    { language: "en", voice: "af_heart", name: "en-script" },
    { language: "fr", voice: "ff_siwis", name: "fr-script" },
  ] as const)(
    "$language: the mouth rests in every pause of 250 ms or more, closing within 1 frame",
    async ({ language, voice, name }) => {
      const dir = await mkdtemp(join(tmpdir(), "voice-t3-"));
      try {
        const source = (await fixture(`script/${name}`)) as ScriptOutput;
        const { client } = studio();
        const result = await voiceHandler({
          exec: execProcess,
          whisperModel: process.env.WHISPER_MODEL,
        })(
          job(
            voiceInput({
              language,
              text: narration(source),
              voice: { ...VOICE, voice },
              lipSync: true,
              // As the Studio sends it (V1-29a): the clear pauses are the beats.
              pace: { minWpm: 195, maxWpm: 230 },
              beats: narrationBeats(source),
            }),
          ),
          { ...ctx(client), workdir: dir },
        );
        const output = VoiceOutput.parse(result.output);
        const cues = output.mouthCues!;
        const err = execFileSync(
          "sh",
          [
            "-c",
            `ffmpeg -hide_banner -i "${join(dir, "take.wav")}" -af silencedetect=noise=-40dB:d=0.25 -f null - 2>&1`,
          ],
          { encoding: "utf8" },
        );
        const starts = [...err.matchAll(/silence_start: ([\d.]+)/g)].map((m) =>
          Math.round(Number(m[1]) * 1000),
        );
        const ends = [...err.matchAll(/silence_end: ([\d.]+)/g)].map((m) =>
          Math.round(Number(m[1]) * 1000),
        );
        // Pauses inside the take (not the lead-in, not the tail).
        const pauses = starts
          .map((s, i) => [s, ends[i]] as const)
          .filter(
            (p): p is readonly [number, number] =>
              p[1] !== undefined && p[0] > 0 && p[1] < output.durationMs - 50,
          );
        expect(pauses.length).toBeGreaterThan(0);
        const frameMs = 1000 / 30;
        const speaking = (shape: string) => shape !== "X" && shape !== "A";
        const rows = pauses.map(([s, e]) => {
          const mid = (s + e) / 2;
          const at = cues.find((c) => c.startMs <= mid && mid < c.endMs);
          const rests = at !== undefined && !speaking(at.shape);
          const opens = cues.find((c) => c.startMs >= mid && speaking(c.shape));
          return {
            pause: `${s}–${e}`,
            rests,
            // > 0: the mouth closes after the sound stops.
            closeLagMs: rests ? at.startMs - s : null,
            // > 0: the mouth opens before the sound starts.
            openLeadMs: rests && opens ? e - opens.startMs : null,
          };
        });
        // `T3_REPORT=<file>` keeps the measures (docs/phase0/T3.md).
        if (process.env.T3_REPORT)
          await appendFile(
            process.env.T3_REPORT,
            `${JSON.stringify({ language, durationMs: output.durationMs, wpm: output.wordsPerMinute, rows })}\n`,
          );
        for (const row of rows) {
          expect(row, row.pause).toMatchObject({ rests: true });
          expect(row.closeLagMs!, row.pause).toBeLessThanOrEqual(frameMs);
          expect(row.closeLagMs!, row.pause).toBeGreaterThanOrEqual(-125);
          expect(row.openLeadMs!, row.pause).toBeGreaterThanOrEqual(-frameMs);
          expect(row.openLeadMs!, row.pause).toBeLessThanOrEqual(125);
        }
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    300_000,
  );
});
