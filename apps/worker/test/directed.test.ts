import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Exec, ProcessRequest } from "@media/agents";
import type { JobPhase, VoiceConfig } from "@media/schema";
import { asLibraryConfig, takeIssues } from "@media/schema";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  BASE_DIRECTION,
  CLOSING_DIRECTION,
  direction,
  askedGapMs,
  heldMs,
  pausesAfter,
  pickTakes,
  sameWords,
  TAKES,
  type LineTake,
} from "../src/audio/directed.js";
import { checkVoice } from "../src/audio/kokoro.js";
import { fitSpeed } from "../src/audio/pace.js";
import { gentleFilters } from "../src/audio/polish.js";
import { LastingFailure, type JobContext } from "../src/handlers.js";
import { speakTake } from "../src/speak.js";

const AIDEN = asLibraryConfig("aiden");
const text = (name: string) =>
  readFile(new URL(`./fixtures/voice/${name}`, import.meta.url), "utf8");

const take = (over: Partial<LineTake> = {}): LineTake => ({
  line: 0,
  take: 0,
  file: "00-0.wav",
  seconds: 3,
  medianHz: 140,
  topHz: 190,
  rangeSt: 9,
  endSt: 0,
  ...over,
});

describe("the direction of a line (V12-21)", () => {
  test("one calm base for every line, then its own mood", () => {
    expect(direction(null)).toBe(BASE_DIRECTION);
    expect(direction("quietly intrigued. ")).toBe(
      `${BASE_DIRECTION} Quietly intrigued.`,
    );
    expect(BASE_DIRECTION).toContain("Never shouting, never theatrical.");
  });

  test("the ending is said to the viewer, no longer as the story (V12-40)", () => {
    expect(direction("quiet, respectful", true)).toBe(
      `${CLOSING_DIRECTION} Quiet, respectful.`,
    );
    expect(direction(null, true)).toBe(CLOSING_DIRECTION);
  });
});

describe("the pick of a take", () => {
  test("the share of the words that were said right", () => {
    expect(sameWords("It costs $1,250.", "it costs $1,250")).toBe(1);
    expect(sameWords("It costs $1,250.", "It costs $12,250")).toBeCloseTo(
      2 / 3,
    );
    expect(sameWords("One dead chip.", "")).toBe(0);
    expect(sameWords("...", "")).toBe(1);
  });

  const pick = (takes: LineTake[], heard: Record<string, string>) =>
    pickTakes([["One dead chip."]], takes, new Map(Object.entries(heard)))[0]!
      .take.file;

  test("the right words come before the best voice", () => {
    const takes = [
      take({ file: "calm.wav" }),
      take({ file: "right.wav", rangeSt: 13, topHz: 230 }),
    ];
    expect(
      pick(takes, {
        "calm.wav": "One dead ship",
        "right.wav": "One dead chip",
      }),
    ).toBe("right.wav");
  });

  test("among right takes: no shout, no acting, no flat voice, no silence", () => {
    const right = "One dead chip";
    const calm = take({ file: "calm.wav" });
    for (const worse of [
      { topHz: 330 },
      { rangeSt: 18 },
      { rangeSt: 2 },
      { medianHz: 220, topHz: 260 },
      { seconds: 6 },
      { seconds: 2 },
      { medianHz: 0 },
    ])
      expect(
        pick([take({ ...worse, file: "worse.wav" }), calm, calm], {
          "worse.wav": right,
          "calm.wav": right,
        }),
      ).toBe("calm.wav");
  });

  test("an ending that settles comes before one that climbs; elsewhere it may", () => {
    const takes = [
      take({ file: "climbs.wav", endSt: 8 }),
      take({ file: "settles.wav", endSt: 1, topHz: 215 }),
    ];
    const heard = new Map(takes.map((t) => [t.file, "One dead chip"]));
    const file = (closing?: number) =>
      pickTakes([["One dead chip."]], takes, heard, closing)[0]!.take.file;
    expect(file(0)).toBe("settles.wav");
    expect(file()).toBe("climbs.wav");
  });

  test("a word the owner respelled counts as said either way", () => {
    const takes = [take({ file: "a.wav" }), take({ file: "b.wav" })];
    const heard = new Map([
      ["a.wav", "Run something else"],
      ["b.wav", "Run cube control"],
    ]);
    expect(
      pickTakes([["Run kubectl", "Run cube control"]], takes, heard)[0]!.take
        .file,
    ).toBe("b.wav");
  });

  test("a line without any take is an error", () => {
    expect(() => pickTakes([["a"], ["b"]], [take()], new Map())).toThrow(
      "the voice has no take of line 1",
    );
  });
});

test("a directed voice's tempo stops at the edge of the pace, inside its own limits", () => {
  const pace = { minWpm: 180, maxWpm: 220 };
  const spoken = (words: number) => ({
    words,
    durationMs: 60_000,
    pauseMs: 0,
    beatMs: 0,
  });
  const how = { aim: "edge", min: 1, max: 1.2 } as const;
  expect(fitSpeed(1.1, spoken(190), pace, how)).toBeUndefined();
  expect(fitSpeed(1.1, spoken(175), pace, how)).toBe(1.13);
  expect(fitSpeed(1.1, spoken(140), pace, how)).toBe(1.2);
  expect(fitSpeed(1.1, spoken(230), pace, how)).toBe(1.05);
  expect(fitSpeed(1.1, spoken(300), pace, how)).toBe(1);
});

describe("which worker speaks with it", () => {
  test("a Mac's GPU, in English", () => {
    expect(checkVoice(AIDEN, "en")).toEqual({
      kind: "directed",
      voice: "aiden",
    });
    expect(() => checkVoice(AIDEN, "fr")).toThrow(
      "the voice aiden speaks en; the channel writes fr",
    );
    expect(() => checkVoice({ ...AIDEN, voice: "ryan" }, "en")).toThrow(
      "ryan is not a directed voice",
    );
    expect(() => checkVoice(AIDEN, "en", "linux-cpu")).toThrow(
      new LastingFailure(
        "worker_setup",
        "the voice aiden runs on macos-gpu only (ADR-M7); this worker is linux-cpu",
      ),
    );
  });
});

describe("speaking a take with a directed voice", () => {
  let dir: string;
  let calls: ProcessRequest[];
  let phases: JobPhase[];
  /** The only take of each line that does not shout. */
  let calm: number;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "directed-"));
    calls = [];
    phases = [];
    calm = 2;
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  /** Each tool writes what the next one reads. */
  const exec: Exec = async (request) => {
    calls.push(request);
    const { command, args, cwd } = request;
    const out = {
      code: 0,
      stdout: "",
      stderr: "",
      timedOut: false,
      durationMs: 1,
    };
    if (command === "uv" && args.includes("say")) {
      const lines = JSON.parse(
        await readFile(join(cwd, "lines.json"), "utf8"),
      ) as { line: number; text: string }[];
      const first = Number(args[args.indexOf("say") + 4]);
      await mkdir(join(cwd, "takes"), { recursive: true });
      const takes = lines.flatMap(({ line }) =>
        [0, 1, 2, 3]
          .map((k) => k + first)
          .map((n) =>
            take({
              line,
              take: n,
              file: `0${line}-${n}.wav`,
              topHz: n === calm ? 190 : 330,
            }),
          ),
      );
      await writeFile(join(cwd, "takes/takes.json"), JSON.stringify(takes));
      for (const t of takes)
        await writeFile(
          join(cwd, "takes", t.file.replace(".wav", ".16k.wav.json")),
          JSON.stringify({
            transcription: [
              {
                text: lines.find((l) => l.line === t.line)!.text,
                offsets: { from: 0, to: 900 },
              },
            ],
          }),
        );
    }
    const line = args.join(" ");
    if (command === "ffprobe") return { ...out, stdout: "42.1\n" };
    if (line.includes("print_format=json"))
      return {
        ...out,
        stderr: await text("loudnorm-pass1.txt"),
      };
    if (line.includes("ebur128"))
      return { ...out, stderr: await text("measure.txt") };
    return out;
  };
  const ctx = (): JobContext => ({
    workdir: dir,
    runtime: "macos-gpu",
    signal: new AbortController().signal,
    report: ({ phase }) => void phases.push(phase),
    studio: {} as JobContext["studio"],
  });
  const speak = (
    voice: VoiceConfig,
    over: Partial<Parameters<typeof speakTake>[3]> = {},
    run = exec,
    whisperModel: string | undefined = "/models/small.bin",
  ) =>
    speakTake(
      { exec: run, whisperModel, directedProject: "/app/directed" },
      ctx(),
      { kind: "directed", voice: "aiden" },
      {
        language: "en",
        text: "Run kubectl first, then wait. It answered after five months.",
        voice,
        ...over,
      },
    );
  const json = async (name: string) =>
    JSON.parse(await readFile(join(dir, name), "utf8")) as unknown;
  const line = () => calls.map((c) => `${c.command} ${c.args.join(" ")}`);

  test("each line several times with its mood, heard in one run, the calm takes joined", async () => {
    await speak(
      {
        ...AIDEN,
        settings: {
          seed: 3,
          words: [{ word: "kubectl", say: "cube control" }],
        },
      },
      {
        lines: [
          {
            text: "Run kubectl first, then wait.",
            mood: "focused",
            pause: "hold",
          },
          { text: "It answered after five months.", mood: null, pause: "long" },
        ],
      },
    );
    expect(await json("lines.json")).toEqual([
      {
        line: 0,
        text: "Run cube control first, then wait.",
        direction: `${BASE_DIRECTION} Focused.`,
      },
      {
        line: 1,
        text: "It answered after five months.",
        direction: BASE_DIRECTION,
      },
    ]);
    expect(await json("picks.json")).toEqual([
      { file: "00-2.wav", pauseMs: 480 },
      { file: "01-2.wav", pauseMs: 0 },
    ]);
    const run =
      "uv run --frozen --no-build --quiet --project /app/directed python /app/directed/directed_tts.py";
    expect(line()[0]).toBe(`${run} say lines.json takes aiden 0 ${TAKES} 3`);
    expect(line().filter((c) => c.startsWith("whisper-cli"))).toHaveLength(1);
    expect(line()[1]).toContain("-f takes/00-0.16k.wav -f takes/00-1.16k.wav");
    expect(line()[2]).toBe(`${run} join picks.json takes raw.wav`);
    expect(line()[3]).toContain("atempo=1.100");
    expect(phases[0]).toBe("speaking");
  });

  const twoLines = [
    { text: "It took 45 hours, to know.", mood: "low", pause: "long" },
    { text: "It answered after five months.", mood: null, pause: "long" },
  ] as const;

  test("lines without a good take are spoken again, with new takes", async () => {
    calm = 5;
    await speak(AIDEN, { lines: twoLines });
    const said = line().filter((c) => c.includes(" say "));
    expect(said.map((c) => c.split("aiden ")[1])).toEqual(["0 4 0", "4 4 0"]);
    expect(await json("picks.json")).toMatchObject([
      { file: "00-5.wav" },
      { file: "01-5.wav" },
    ]);
  });

  test("after two more rounds, the best there is; numbers go in as words", async () => {
    calm = 99;
    await speak(AIDEN, { lines: twoLines });
    expect(line().filter((c) => c.includes(" say "))).toHaveLength(3);
    expect(await json("lines.json")).toMatchObject([
      { line: 0, text: "It took forty-five hours, to know." },
      { line: 1 },
    ]);
  });

  test("the gentle chain: no gap cut, no noise reduction, no loudnorm; the asked pause is allowed", async () => {
    const lines = [
      { text: "Run kubectl first, then wait.", mood: null, pause: "hold" },
      { text: "It answered after five months.", mood: null, pause: "long" },
    ] as const;
    const take = await speak(AIDEN, { lines });
    const chain = line().join("\n");
    expect(chain).toContain(gentleFilters());
    expect(chain).not.toMatch(/afftdn|silenceremove|loudnorm/);
    // 480 ms at 1.1×, and the quiet edges of the words around it.
    expect(take.askedGapMs).toBe(586);
    // Only the long silence of a `rest` needs the exception to the longest gap.
    const rest = askedGapMs(
      [{ ...lines[0], pause: "rest" as const }, lines[1]],
      1.1,
    );
    const measured = { integratedLufs: -14, longestGapMs: 930 };
    expect(takeIssues({ ...measured, askedGapMs: rest })).toEqual([]);
    expect(takeIssues(measured)).toHaveLength(1);
  });

  test("too slow for the pace: spoken once, played faster, up to its own limit", async () => {
    await speak(AIDEN, { pace: { minWpm: 180, maxWpm: 220 } });
    expect(line().filter((c) => c.includes(" say "))).toHaveLength(1);
    expect(line().filter((c) => c.includes("atempo="))).toHaveLength(2);
    expect(line().some((c) => c.includes("atempo=1.200"))).toBe(true);
  });

  test("no two pauses in a row are alike, and the last line has none", () => {
    const four = Array.from({ length: 4 }, () => ({
      text: "a",
      mood: null,
      pause: "normal" as const,
    }));
    const pauses = pausesAfter(four);
    expect(new Set(pauses).size).toBe(4);
    expect(pauses.at(-1)).toBe(0);
    expect(heldMs(four, 1)).toBe(0);
    expect(heldMs([{ ...four[0]!, pause: "hold" }, four[1]!], 1)).toBe(220);
    // V12-70: about half a second in the take, and always above a long pause.
    const paused = (pause: "hold" | "long") =>
      pausesAfter(Array.from({ length: 13 }, () => ({ ...four[0]!, pause })));
    expect(new Set(paused("hold").slice(0, -1))).toEqual(new Set([480]));
    expect(Math.max(...paused("long"))).toBeLessThan(480);
    expect(askedGapMs([{ ...four[0]!, pause: "hold" }, four[1]!], 1.1)).toBe(
      586,
    );
    // The silence after the strongest moment is about two seconds (V12-35).
    const rest = [{ ...four[0]!, pause: "rest" as const }, four[1]!];
    expect(heldMs(rest, 1)).toBe(1940);
    expect(askedGapMs(rest, 1.1)).toBe(2150);
    const closing = { ...four[1]!, closing: true as const };
    for (const pause of ["quick", "normal", "long", "hold", "rest"] as const) {
      const ending = [{ ...four[0]!, pause }, closing];
      expect(pausesAfter(ending)).toEqual([385, 0]);
      expect(heldMs(ending, 1)).toBe(125);
      expect(askedGapMs(ending, 1.1)).toBe(500);
    }
  });

  test("a text without moods is cut in lines; its own speed wins", async () => {
    await speak({ ...AIDEN, settings: { speed: 1 } });
    expect(await json("lines.json")).toHaveLength(1);
    expect(line().some((c) => c.includes("atempo"))).toBe(false);
  });

  test("a model that is not installed says so, and is not tried again", async () => {
    const missing: Exec = async () => ({
      code: 3,
      stdout: "",
      stderr: "noise\nthe model of the directed voice is not installed\n",
      timedOut: false,
      durationMs: 1,
    });
    await expect(speak(AIDEN, {}, missing)).rejects.toThrow(
      new LastingFailure(
        "worker_setup",
        "the model of the directed voice is not installed",
      ),
    );
    await expect(
      speakTake(
        { exec, whisperModel: undefined },
        ctx(),
        { kind: "directed", voice: "aiden" },
        { language: "en", text: "Hi there.", voice: AIDEN },
      ),
    ).rejects.toThrow("WHISPER_MODEL is not set on this worker");
  });
});
