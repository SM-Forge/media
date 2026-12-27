import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { Exec } from "@media/agents";
import { resolveScene } from "@media/scenes";
import {
  CLOSING_SOUND,
  HOLD_SOUNDS,
  sentences,
  composeStoryboard,
  CUT_LEAD_MS,
  heardSounds,
  HeardSound,
  levelOver,
  sectionStarts,
  narration,
  PreviewInput,
  PreviewOutput,
  StoryboardOutput,
  type PlacedSound,
  type ClaimedJob,
  type JobPhase,
  commentLine,
  type ScriptOutput,
  type Storyboard,
} from "@media/schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  APART_MS,
  choicePrompt,
  chosenFor,
  momentsPrompt,
  mostMoments,
  movements,
  pickMovements,
  previewHandler,
  readMoments,
  secondSearch,
  type Candidate,
  type JobContext,
  type MomentsAnswer,
  type StudioClient,
} from "../src/index.js";
import { mixed } from "../src/audio/mix.js";
import { soundFindings } from "../src/checks/sound.js";
import { breathWindows, closingWindow } from "../src/sounds/closing.js";
import type { Cut } from "../src/sounds/library.js";
import {
  namedScene,
  readChoices,
  unknownScenes,
  type ChoiceAnswer,
} from "../src/sounds/moments.js";
import type { OnlineTools } from "../src/sounds/online.js";
import type { SoundCount } from "../src/sounds/place.js";
import { artist, fixture, type Answer } from "./helpers.js";

// V12-31 (PRD FR-SD-1…2): the preview job. The agents and the library are
// played here; the library's own script is Python (apps/worker/sounds).

let workdir: string;
let input: PreviewInput;
let storyboard: Storyboard;
beforeAll(async () => {
  workdir = await mkdtemp(join(tmpdir(), "preview-job-"));
  await writeFile(join(workdir, "sounds.json"), "{}");
  const { plan } = StoryboardOutput.parse(await fixture("storyboard/plan"));
  const script = (await fixture("script/en-script")) as ScriptOutput;
  const heard = (
    (await fixture("voice/whisper-en")) as {
      transcription: { text: string; offsets: { from: number; to: number } }[];
    }
  ).transcription.filter((t) => /\w/.test(t.text));
  input = PreviewInput.parse({
    storyboardStepVersion: 2,
    voiceStepVersion: 3,
    title: "Git aliases",
    plan: {
      ...plan,
      look: "night",
      scenes: plan.scenes.map((s, i) => ({
        ...s,
        side: i % 2 === 0 ? "dark" : "light",
      })),
    },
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
    visuals: [],
    styleMd: "",
    agentOrder: ["claude-cli"],
    comment: null,
  });
  storyboard = composeStoryboard(
    input.plan,
    input.script,
    input.voice,
    resolveScene,
  ).storyboard;
});
afterAll(() => rm(workdir, { recursive: true, force: true }));

const moment = (
  over: Partial<MomentsAnswer["moments"][number]> = {},
): MomentsAnswer["moments"][number] => ({
  scene: "s1",
  on: null,
  hear: "one mechanical key pressed hard",
  names: ["key press"],
  shape: "hit",
  seconds: 0.5,
  level: "normal",
  why: "The first alias is typed.",
  ...over,
});
const asked = (...moments: MomentsAnswer["moments"]): MomentsAnswer => ({
  rationale: "Keys you can hear.",
  moments,
});
const candidate = (sound: string, title = sound): Candidate => ({
  sound,
  title,
  collection: "A set",
  source: "Sonniss GDC",
  licence: "Sonniss-GDC",
  credit: null,
  page: null,
  by: "ear",
  at: 1.5,
  seconds: 8,
});
type Words = { hear: string; names: string[]; titles: string[] };
const pick = (id: string, sounds: string[], instead: Words | null = null) => ({
  moment: id,
  sounds,
  instead,
  why: "Right material.",
});

describe("the moments an agent asks for (FR-SD-1)", () => {
  test("fall on their word, on the real timing", () => {
    const { words } = storyboard.captions;
    const [first, second] = storyboard.scenes;
    const said = words.find(
      (w) => w.startMs > second!.startMs + 500 && w.startMs < second!.endMs,
    )!;
    const read = readMoments(
      asked(
        moment({ scene: second!.id, on: said.text }),
        moment({ scene: `## "${first!.id}", 0 to 2.4 s, the first scene` }),
        moment({ scene: "nowhere" }),
      ),
      storyboard,
    );
    expect(read.map((m) => [m.id, m.atMs])).toEqual([
      ["m1", 0],
      // Just before the word is heard, as what lands on it.
      ["m2", said.startMs - 40],
    ]);
  });

  // V12-59: a comment names a scene by its kind, and so may the agent.
  test("a scene named by its kind is found when that leaves only one", () => {
    const { words } = storyboard.captions;
    const [one, two, other] = storyboard.scenes;
    const board = {
      ...storyboard,
      scenes: storyboard.scenes.map((s) => ({
        ...s,
        scene:
          s === one || s === two
            ? "journey@2"
            : s === other
              ? "map@1"
              : "title-card@1",
      })),
    };
    const own = (s: typeof one) =>
      words.filter(
        (w) => w.startMs >= s!.startMs - 80 && w.startMs < s!.endMs - 80,
      );
    // A word the second says and the first does not.
    const word = own(two).find(
      (w) => !own(one).some((o) => o.text === w.text),
    )!.text;
    const found = (scene: string, on: string | null = null, open?: string[]) =>
      namedScene(
        { scene, on },
        board,
        open && { scenes: open, most: 3, taken: [], big: false },
      )?.id;
    expect(found("map")).toBe(other!.id);
    expect(found("map@1")).toBe(other!.id);
    expect(found("map@2")).toBeUndefined();
    expect(found("journey")).toBeUndefined();
    expect(found("journey@2", "nothing said")).toBeUndefined();
    expect(found("journey", word)).toBe(two!.id);
    expect(found("journey@2", word)).toBe(two!.id);
    // Only one of them may be asked about; and a kind outside those is unknown.
    expect(found("journey", null, [one!.id])).toBe(one!.id);
    expect(found("journey@2", null, [two!.id, other!.id])).toBe(two!.id);
    expect(found("map", null, [one!.id])).toBeUndefined();
    // An id wins, even over the scope and a kind.
    expect(found(one!.id, word, [two!.id])).toBe(one!.id);

    const answer = asked(
      moment({ scene: "map" }),
      moment({ scene: "journey" }),
      moment({ scene: "nowhere" }),
      moment({ scene: "closing-breath" }),
    );
    expect(readMoments(answer, board).map((m) => m.atMs)).toEqual([
      other!.startMs,
    ]);
    const closing = {
      id: CLOSING_SOUND,
      after: 4,
      start: 1,
      before: 2,
      ending: 3,
      peak: 2,
      end: 4,
    };
    expect(unknownScenes(answer, board, [closing])).toBe(2);
    expect(unknownScenes(answer, board)).toBe(3);
  });

  test("the prompt says what a scene's name is, and how to read a comment (V12-59)", () => {
    const said = (comment: string | null) =>
      momentsPrompt({ ...input, comment }, storyboard, 3);
    expect(said(null)).toContain("only the id at the start");
    expect(said(null)).not.toContain("In a comment");
    // V12-81
    expect(said(null)).toContain("the video starts on the voice alone");
    expect(said("Softer, please.")).not.toContain("In a comment");
    expect(
      said(
        commentLine({
          atMs: 53_700,
          text: "Use real insects.",
          context: { scene: "journey@2", words: "" },
        }),
      ),
    ).toContain("In a comment");
  });

  // V12-39: people who clap on screen are heard while they are seen.
  test("what goes on in the picture lasts as long as the picture", () => {
    const [first] = storyboard.scenes;
    const seen = moment({ scene: first!.id, shape: "stretch", seconds: 2 });
    const scene = (first!.endMs - first!.startMs) / 1000;
    expect(readMoments(asked(seen), storyboard)[0]).toMatchObject({
      atMs: first!.startMs,
      seconds: Math.min(10, scene + 0.4),
    });
    // On a word, or one event: as long as the agent asked for.
    expect(
      readMoments(asked({ ...seen, shape: "hit" }), storyboard)[0]!.seconds,
    ).toBe(2);
  });

  test("are few, apart, with one big hit at most and lengths that hold", () => {
    const many = storyboard.scenes.flatMap((s) => [
      moment({ scene: s.id, level: "big", seconds: 40 }),
      moment({ scene: s.id, level: "quiet" }),
    ]);
    const read = readMoments(asked(...many), storyboard);
    expect(read.length).toBeLessThanOrEqual(mostMoments(storyboard));
    expect(read.filter((m) => m.level === "big")).toHaveLength(1);
    expect(Math.max(...read.map((m) => m.seconds))).toBe(3.5);
    for (const [i, m] of read.entries())
      if (i > 0)
        expect(m.atMs - read[i - 1]!.atMs).toBeGreaterThanOrEqual(APART_MS);
  });

  test("in a sober video there are fewer, and nothing hits", () => {
    const sober = { ...storyboard, sober: true };
    expect(mostMoments(sober)).toBeLessThan(mostMoments(storyboard));
    expect(readMoments(asked(moment({ level: "big" })), sober)[0]!.level).toBe(
      "normal",
    );
    expect(momentsPrompt(input, sober, 3)).toContain("a death or a disaster");
    expect(momentsPrompt(input, storyboard, 6)).not.toContain("a disaster");
  });

  test("the agent reads what each scene says and shows, the style and the owner's change", () => {
    const visual = "6f1c1b7e-0000-4000-8000-0000000000b1";
    const shown = structuredClone(storyboard);
    shown.scenes[0]!.props = {
      visual,
      title: "Three keys",
      colour: "#ff0044",
      drawing: { idea: "hidden" },
    };
    const prompt = momentsPrompt(
      {
        ...input,
        visuals: [
          {
            kind: "image",
            assetId: visual,
            shows: "An old keyboard",
            source: "https://example.com/k",
            licence: "CC0",
            credit: null,
            width: 800,
            height: 600,
          } as PreviewInput["visuals"][number],
        ],
        styleMd: "Dry, no jokes.",
        comment: "No keyboard sounds",
      },
      shown,
      6,
    );
    expect(prompt).toContain("[An old keyboard]; title: Three keys");
    expect(prompt).not.toMatch(/#ff0044|hidden/);
    expect(prompt).toContain("Dry, no jokes.");
    expect(prompt).toContain("No keyboard sounds");
    expect(prompt).toContain('Voice: "Three');
    expect(prompt).not.toContain("[nobody speaks");
  });

  test("a long silence of the voice is told, so that a sound may fill it (V12-35)", () => {
    const quiet = structuredClone(storyboard);
    const from = quiet.captions.words[1]!;
    for (const w of quiet.captions.words.slice(2)) {
      w.startMs += 2_500;
      w.endMs += 2_500;
    }
    expect(momentsPrompt(input, quiet, 6)).toContain(
      `${from.text} [nobody speaks until `,
    );
  });
});

describe("the recordings for them", () => {
  const moments = [
    { ...moment(), id: "m1", atMs: 0 },
    { ...moment(), id: "m2", atMs: 5_000 },
  ];
  const found = {
    m1: [candidate("sonniss-a"), candidate("sonniss-b")],
    m2: [candidate("sonniss-a"), candidate("sonniss-c")],
  };
  const read = (...choices: ChoiceAnswer["choices"]) =>
    readChoices({ choices }, moments, found).choices;

  test("the agent reads their titles and codes; the second search is the last", () => {
    const first = choicePrompt(moments, found);
    expect(first).toContain("give only the id before the colon");
    expect(first).toContain("- m2-c2 (ear): sonniss-c | A set | 8.0 s");
    expect(first).toContain("other words for one more search");
    expect(choicePrompt(moments, found, { again: true })).toContain(
      "second and last search",
    );
    // What the owner kept before, and for what (FR-SD-4).
    const kept = [{ sound: "sonniss-b", heardAs: "a safe shuts" }];
    expect(choicePrompt(moments, found, { kept })).toContain(
      "- m1-c2 (ear): sonniss-b | A set | 8.0 s | kept: a safe shuts",
    );
  });

  test("unknown codes are left out, and no recording plays twice", () => {
    const chosen = chosenFor(
      moments,
      found,
      read(
        pick("m1", ["m1-c1", "m1-c9", "m1-c1"]),
        pick("m2", ["m2-c1", "m2-c2"]),
      ),
    );
    expect(
      [...chosen].map(([id, c]) => [id, c.candidates.map((x) => x.sound)]),
    ).toEqual([
      ["m1", ["sonniss-a"]],
      ["m2", ["sonniss-c"]],
    ]);
    expect(
      chosenFor(moments, found, read(pick("m1", ["m1-c1"])), ["sonniss-a"])
        .size,
    ).toBe(0);
  });

  test("V12-58 reads full headings, wrapped codes and known codes with a stray moment label", () => {
    const offered = [
      ...moments,
      { ...moments[0]!, id: "m10" },
      { ...moments[0]!, id: CLOSING_SOUND },
    ];
    const recordings = {
      ...found,
      m1: [...found.m1, candidate("bees-near"), candidate("bees-branch")],
      m10: [candidate("another-moment")],
      [CLOSING_SOUND]: Array.from({ length: 17 }, (_, i) =>
        candidate(`breath-${i + 1}`),
      ),
    };
    const { choices, unmatched } = readChoices(
      {
        choices: [
          pick("m1", ["m1-c99"]),
          pick("m1: Honeybee swarm humming in a dense cluster on a branch", [
            "m1-c3",
            "m1-c4",
          ]),
          pick(
            "closing-breath: soft continuous hum of a distant bee swarm in open air (2.924 s)",
            ["m1-c3", '# `"closing-breath-c17"` (ear)'],
          ),
          pick("# `m10` [another moment]", []),
          pick("unknown heading", ["'m2-c2' title"]),
          pick("another unknown", ["m1-c1", "m10-c1"]),
          pick("m100", ["m10-c19", "m1-c31"]),
        ],
      },
      offered,
      recordings,
    );
    expect(unmatched).toBe(2);
    expect(choices.get("m10")?.sounds).toEqual([]);
    expect(
      [...chosenFor(offered, recordings, choices)].map(([id, choice]) => [
        id,
        choice.candidates.map((c) => c.sound),
      ]),
    ).toEqual([
      ["m1", ["bees-near", "bees-branch"]],
      ["m2", ["sonniss-c"]],
      [CLOSING_SOUND, ["breath-17"]],
    ]);
  });

  test("only what nothing fitted is searched again, in its other words", () => {
    const other = {
      hear: "a metal lever clacks",
      names: ["lever"],
      titles: ["lever"],
    };
    expect(
      secondSearch(
        moments,
        read(
          pick("m1", ["m1-c1"], other),
          pick("m2 [a long moment heading]", [], other),
        ),
      ),
    ).toEqual([{ ...moments[1], ...other }]);
    expect(secondSearch(moments, read(pick("m1", []), pick("m2", [])))).toEqual(
      [],
    );
  });
});

describe("the small sounds of what moves (FR-SD-2)", () => {
  test("keep away from the moments and from one another, and are few", () => {
    const all = movements(storyboard, []);
    expect(all.length).toBeGreaterThan(2);
    expect(all.length).toBeLessThanOrEqual(7);
    for (const [i, m] of all.entries())
      if (i > 0)
        expect(m.atMs - all[i - 1]!.atMs).toBeGreaterThanOrEqual(APART_MS);
    const taken = all[0]!.atMs + 100;
    for (const m of movements(storyboard, [taken]))
      expect(Math.abs(m.atMs - taken)).toBeGreaterThanOrEqual(APART_MS);
  });

  test("a sober video has none, nor one from before the looks", () => {
    expect(movements({ ...storyboard, sober: true }, [])).toEqual([]);
    expect(movements({ ...storyboard, look: undefined }, [])).toEqual([]);
  });

  test("another recording each time, in an order that is the video's own", () => {
    const sets = {
      whip: ["w-1", "w-2", "w-3", "w-4", "w-5"],
      zoom: ["z-1"],
      slide: ["s-1"],
      land: ["l-1"],
    };
    const whips = Array.from({ length: 5 }, (_, i) => ({
      atMs: i * 2_000,
      kind: "whip" as const,
      gainDb: -11,
      hear: "",
    }));
    const first = pickMovements(whips, sets, "video one").map((p) => p[0]);
    expect(new Set(first).size).toBe(5);
    expect(pickMovements(whips, sets, "video one").map((p) => p[0])).toEqual(
      first,
    );
    expect(
      pickMovements(whips, sets, "video two").map((p) => p[0]),
    ).not.toEqual(first);
    expect(
      pickMovements(whips, sets, "video one", { banned: ["w-1"] }).flat(),
    ).not.toContain("w-1");
    // The last videos' ones come last, and still play when there is nothing else.
    const after = pickMovements(whips, sets, "video one", {
      recent: first.slice(0, 4).map((id) => id!),
    });
    expect(after[0]![0]).toBe(first[4]);
    expect(new Set(after.map((p) => p[0])).size).toBe(5);
  });

  test("the sets shipped with the worker are many enough to vary", async () => {
    const sets = JSON.parse(
      await readFile(
        new URL("../sounds/movement.json", import.meta.url),
        "utf8",
      ),
    ) as Record<string, string[]>;
    expect(Object.keys(sets).sort()).toEqual(["land", "slide", "whip", "zoom"]);
    for (const ids of Object.values(sets)) {
      expect(ids.length).toBeGreaterThanOrEqual(8);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });
});

describe("the preview job", () => {
  const job = (payload: unknown): ClaimedJob => ({
    id: "6f1c1b7e-0000-4000-8000-000000000041",
    kind: "preview",
    stepId: "6f1c1b7e-0000-4000-8000-000000000042",
    stepVersion: 1,
    attempt: 1,
    input: payload,
  });

  /** The library's script, played: what it finds, knows and cuts. */
  function library(
    over: {
      code?: number;
      unusableClosing?: boolean;
      sharedClosing?: boolean;
    } = {},
  ) {
    const calls: { what: string; ask: unknown }[] = [];
    const exec: Exec = async ({ args, cwd }) => {
      const [what, ask, answer] = args.slice(-3) as [string, string, string];
      const given = JSON.parse(
        await readFile(join(cwd, ask), "utf8"),
      ) as unknown;
      calls.push({ what, ask: given });
      const out = { stdout: "", stderr: "", timedOut: false, durationMs: 1 };
      if (over.code) return { ...out, code: over.code };
      const answers = {
        find: () =>
          Object.fromEntries(
            (given as { moments: { id: string }[] }).moments.map(({ id }) => [
              id,
              ["a", "b", "c", "d"].map((x) => {
                const sound =
                  over.sharedClosing && id === CLOSING_SOUND
                    ? `sonniss-m1${x}`
                    : `sonniss-${id}${x}`;
                const c = candidate(sound);
                return over.unusableClosing && id === CLOSING_SOUND
                  ? { ...c, seconds: c.at + 0.1 }
                  : c;
              }),
            ]),
          ),
        settle: () => ({ deleted: [] }),
        add: () => {
          const { moments, sounds } = given as {
            moments: { id: string; sounds: string[] }[];
            sounds: Candidate[];
          };
          return {
            found: Object.fromEntries(
              moments.map((m) => [
                m.id,
                sounds
                  .filter((s) => m.sounds.includes(s.sound))
                  .map((s) => ({ ...candidate(s.sound), title: s.title })),
              ]),
            ),
            refused: {},
          };
        },
        about: () =>
          Object.fromEntries((given as string[]).map((s) => [s, candidate(s)])),
        cut: () =>
          Object.fromEntries(
            (given as Cut[]).map((c) => [
              c.file,
              { durationMs: c.maxMs, leadMs: c.shape === "stretch" ? 0 : 40 },
            ]),
          ),
      };
      if (what === "cut")
        for (const { file } of given as Cut[])
          await writeFile(join(cwd, basename(file)), file);
      await writeFile(
        join(cwd, answer),
        JSON.stringify(answers[what as keyof typeof answers]()),
      );
      return { ...out, code: 0 };
    };
    return { exec, calls };
  }

  const pcm = (amplitude: number, seconds = 2) =>
    new Float32Array(seconds * 48_000 * 2).fill(amplitude);

  async function run(
    answers: Answer[],
    over: {
      input?: unknown;
      exec?: Exec;
      installed?: boolean;
      folder?: string;
      signal?: AbortSignal;
      online?: OnlineTools;
      amplitude?: (file: string) => number;
    } = {},
  ) {
    const { runners, tasks } = artist(...answers);
    const lib = library();
    const phases: JobPhase[] = [];
    const uploads: { kind: string; mime: string }[] = [];
    const said: { why: string }[] = [];
    const counts: SoundCount[] = [];
    const downloads: string[] = [];
    const takeId = PreviewInput.safeParse(over.input ?? input).data?.voice
      .audioAssetId;
    const exec: Exec = async (request) => {
      if (request.command !== "ffmpeg") return (over.exec ?? lib.exec)(request);
      const { args, cwd } = request;
      const file = await readFile(
        join(cwd, args[args.indexOf("-i") + 1]!),
        "utf8",
      );
      const samples = pcm(
        over.amplitude?.(file) ?? 0,
        over.amplitude && file === takeId ? 43 : 2,
      );
      await writeFile(join(cwd, args.at(-1)!), new Uint8Array(samples.buffer));
      return {
        stdout: "",
        stderr: "",
        timedOut: false,
        durationMs: 1,
        code: 0,
      };
    };
    const ctx: JobContext = {
      workdir,
      runtime: "linux-cpu",
      signal: over.signal ?? new AbortController().signal,
      report: ({ phase }) => {
        if (phases.at(-1) !== phase) phases.push(phase);
      },
      studio: {
        createAsset: async (r: { kind: string; mime: string }) => {
          uploads.push(r);
          const n = String(uploads.length).padStart(12, "0");
          return {
            assetId: `6f1c1b7e-0000-4000-8000-${n}`,
            uploadUrl: "http://storage/put",
          };
        },
        upload: async () => undefined,
        assetUrl: async (id: string) => id,
        download: async (id: string) => {
          downloads.push(id);
          return Buffer.from(id);
        },
      } as unknown as StudioClient,
    };
    const handler = previewHandler(
      runners,
      over.installed === false
        ? undefined
        : {
            exec,
            folder: over.folder ?? workdir,
            say: (r) => said.push(r),
            sum: (count) => counts.push(count),
            ...(over.online && { online: over.online }),
          },
    );
    const { output, assetIds } = await handler(job(over.input ?? input), ctx);
    return {
      output: PreviewOutput.parse(output),
      assetIds,
      tasks,
      phases,
      uploads,
      said,
      counts,
      downloads,
      calls: lib.calls,
    };
  }

  const versions = { storyboardStepVersion: 2, voiceStepVersion: 3 };
  const scene = (i: number) => storyboard.scenes[i]!.id;
  const two = () =>
    asked(
      moment({ scene: scene(0) }),
      moment({
        scene: scene(4),
        level: "strong",
        shape: "stretch",
        seconds: 3,
      }),
    );

  function withClosingGap(gap = 500) {
    const { voice } = input;
    const words = voice.words;
    const ending = sectionStarts(input.script, words).at(-1)!;
    const previous = words.findLast((w) => w.startMs < ending)!;
    const shift = gap - (ending - previous.endMs);
    return {
      ...input,
      voice: {
        ...voice,
        durationMs: voice.durationMs + shift,
        words: words.map((w) =>
          w.startMs < ending
            ? w
            : { ...w, startMs: w.startMs + shift, endMs: w.endMs + shift },
        ),
      },
    };
  }

  const breath = () =>
    moment({
      scene: CLOSING_SOUND,
      hear: "steadily humming desktop computer",
      shape: "stretch",
      level: "big", // The worker fixes the level regardless of the answer.
    });

  test("a closing sound rises across the cut, with its own quiet level and no extra agent round (V12-56)", async () => {
    const payload = withClosingGap();
    const window = closingWindow(payload)!;
    const r = await run(
      [
        asked(
          moment({ scene: "s1", level: "big" }),
          moment({ scene: "s12", level: "strong" }),
          {
            ...breath(),
            scene: '# "closing-breath": a moment before the closing',
          },
          breath(),
        ),
        {
          choices: [
            pick("m1", ["m1-c1"]),
            pick("m2", ["m2-c1"]),
            pick(CLOSING_SOUND, [`${CLOSING_SOUND}-c1`, `${CLOSING_SOUND}-c2`]),
          ],
        },
      ],
      { input: payload },
    );
    expect(r.output.noSounds).toBeUndefined();
    expect(r.tasks).toHaveLength(2);
    expect(r.tasks[0]!.prompt).toContain(CLOSING_SOUND);
    expect(r.tasks[1]!.prompt).toContain("no attack, music or voices");
    const placed = r.output.sounds!;
    expect(placed[0]).toMatchObject({ id: "m1", gainDb: 0 });
    expect(placed.some((s) => s.id === "m2")).toBe(false);
    const closing = placed.filter((s) => s.id === CLOSING_SOUND);
    expect(closing).toEqual([
      expect.objectContaining({
        atMs: window.before - 1000,
        goesOn: true,
        gainDb: -17,
        hear: "steadily humming desktop computer",
      }),
    ]);
    const [sound] = closing;
    const durationMs = window.end - window.start;
    expect(heardSounds(closing)).toEqual([
      expect.objectContaining({ startMs: window.start, durationMs }),
    ]);
    const cuts = r.calls.find((c) => c.what === "cut")!.ask as Cut[];
    expect(cuts.filter((c) => c.peakMs !== undefined)).toEqual([
      expect.objectContaining({
        shape: "stretch",
        maxMs: durationMs,
        peakMs: 1250,
      }),
      expect.objectContaining({
        shape: "stretch",
        maxMs: durationMs,
        peakMs: 1250,
      }),
    ]);
    expect(window.end).toBe(
      Math.min(payload.voice.durationMs, window.ending + 1400),
    );
    const composed = composeStoryboard(
      payload.plan,
      payload.script,
      payload.voice,
      resolveScene,
    );
    expect(composed.issues).toEqual([]);
    expect(composed.storyboard.scenes.at(-1)!.startMs).toBe(
      window.ending - CUT_LEAD_MS,
    );
    expect(sound!.choices).toHaveLength(2);
    expect(heardSounds([{ ...sound!, chosen: null }])).toEqual([]);
  });

  test("the plain pause remains if the agent declines or no recording fits (V12-56)", async () => {
    const payload = withClosingGap();
    const ordinary = [moment({ scene: "s1" }), moment({ scene: "s12" })];
    const picks = [pick("m1", ["m1-c1"]), pick("m2", ["m2-c1"])];
    const declined = await run([asked(...ordinary), { choices: picks }], {
      input: payload,
    });
    const missing = await run(
      [
        asked(...ordinary, breath()),
        {
          choices: [
            ...picks,
            pick(CLOSING_SOUND, [], {
              hear: "a hum",
              names: ["hum"],
              titles: ["hum"],
            }),
          ],
        },
      ],
      { input: payload },
    );
    const composed = composeStoryboard(
      payload.plan,
      payload.script,
      payload.voice,
      resolveScene,
    ).storyboard;
    const baseline = readMoments(asked(...ordinary), composed);
    const expectedMoves = movements(
      composed,
      baseline.map((m) => m.atMs),
    );
    for (const result of [declined, missing]) {
      expect(result.output.noSounds).toBeUndefined();
      expect(
        result.output
          .sounds!.filter((s) => s.by === "moment")
          .map(({ id, atMs }) => ({ id, atMs })),
      ).toEqual(baseline.map(({ id, atMs }) => ({ id, atMs })));
      expect(
        result.output
          .sounds!.filter((s) => s.by === "movement")
          .map((s) => s.atMs),
      ).toEqual(expectedMoves.map((m) => m.atMs));
    }
    expect(declined.calls.find((c) => c.what === "cut")).toEqual(
      missing.calls.find((c) => c.what === "cut"),
    );
    expect(declined.tasks).toHaveLength(2);
    expect(missing.tasks).toHaveLength(2);
    const tooShort = await run([asked(breath())], {
      input: payload,
      exec: library({ unusableClosing: true }).exec,
    });
    expect(tooShort.tasks).toHaveLength(1);
    expect(tooShort.output.noSounds).toBeUndefined();
  });

  test("an unused closing window does not suppress nearby movement sounds (V12-56)", async () => {
    const payload = structuredClone(withClosingGap());
    const last = payload.plan.scenes.at(-1)!;
    Object.assign(last, {
      id: "s13",
      scene: "big-words@1",
      props: {
        lines: [{ text: "GIT", on: "GIT", accent: true }],
        style: "slam",
        backdrop: null,
        label: null,
        stamp: null,
      },
    });
    const composed = composeStoryboard(
      payload.plan,
      payload.script,
      payload.voice,
      resolveScene,
    ).storyboard;
    const ordinary = asked(moment({ scene: "s2" }));
    const taken = readMoments(ordinary, composed).map((m) => m.atMs);
    const usual = movements(composed, taken);
    expect(movements(composed, taken, [closingWindow(payload)!])).not.toEqual(
      usual,
    );
    const result = await run([ordinary, { choices: [pick("m1", ["m1-c1"])] }], {
      input: payload,
    });
    expect(
      result.output
        .sounds!.filter((s) => s.by === "movement")
        .map((s) => s.atMs),
    ).toEqual(usual.map((m) => m.atMs));
  });

  test("a running sound already heard across the breath takes its place (V12-56)", async () => {
    const payload = withClosingGap();
    const r = await run(
      [
        asked(
          moment({ scene: "s11", shape: "stretch" }),
          moment({ scene: "s12" }),
          breath(),
        ),
        {
          choices: [
            pick("m1", ["m1-c1"]),
            pick("m2", ["m2-c1"]),
            pick(CLOSING_SOUND, [`${CLOSING_SOUND}-c1`]),
          ],
        },
      ],
      { input: payload },
    );
    const sounds = r.output.sounds!.filter((s) => s.by === "moment");
    expect(sounds).toEqual([
      expect.objectContaining({ id: "m1", goesOn: true }),
      expect.objectContaining({ id: "m2" }),
    ]);
  });

  test("an ordinary moment can take the same recording on its second search (V12-56)", async () => {
    const payload = withClosingGap();
    const result = await run(
      [
        asked(moment({ scene: "s12" }), breath()),
        {
          choices: [
            pick("m1: a long description of what is heard", [], {
              hear: "a hum",
              names: ["hum"],
              titles: ["hum"],
            }),
            pick(CLOSING_SOUND, [`${CLOSING_SOUND}-c1`]),
          ],
        },
        { choices: [pick("m1", ["m1-c1"])] },
      ],
      { input: payload, exec: library({ sharedClosing: true }).exec },
    );
    expect(result.output.sounds!.filter((s) => s.by === "moment")).toEqual([
      expect.objectContaining({
        id: "m1",
        choices: [expect.objectContaining({ sound: "sonniss-m1a" })],
      }),
    ]);
  });

  test("a preview from an older take with the long pause is still accepted (V12-56)", async () => {
    const r = await run([asked(breath())], { input: withClosingGap(1500) });
    expect(r.output.noSounds).toBeUndefined();
    expect(r.tasks).toHaveLength(1);
    expect(r.tasks[0]!.prompt).not.toContain(CLOSING_SOUND);
    expect(r.output.sounds!.every((s) => s.id !== CLOSING_SOUND)).toBe(true);
  });

  test("places the agent's sounds, then the small ones; a moment nothing fits stays silent", async () => {
    const r = await run([
      two(),
      { choices: [pick("m1", ["m1-c2", "m1-c1"]), pick("m2", [])] },
    ]);
    expect(r.output).toMatchObject(versions);
    expect(r.output.noSounds).toBeUndefined();
    const moments = r.output.sounds!.filter((s) => s.by === "moment");
    expect(moments).toHaveLength(1);
    expect(moments[0]).toMatchObject({
      id: "m1",
      atMs: 0,
      gainDb: -8,
      chosen: 0,
      choices: [{ sound: "sonniss-m1b" }, { sound: "sonniss-m1a" }],
    });
    const small = r.output.sounds!.filter((s) => s.by === "movement");
    expect(small.length).toBeGreaterThan(0);
    // Every choice can be heard at once: it is cut and in the store.
    const ids = r.output.sounds!.flatMap((s) =>
      s.choices.map((c) => c.assetId),
    );
    expect(new Set(ids)).toEqual(new Set(r.assetIds));
    expect(r.uploads.every((u) => u.kind === "sound")).toBe(true);
    expect(r.phases).toContain("listening");
    expect(r.phases.at(-1)).toBe("uploading");
    expect(r.tasks).toHaveLength(2);
  });

  test("V12-60 (FR-SD-3): the louder swap sets the level used by the preview and mix", async () => {
    const answers: Answer[] = [
      asked(moment({ scene: scene(0), level: "big" })),
      { choices: [pick("m1", ["m1-c1", "m1-c2"])] },
    ];
    const voice = pcm(0.3);
    const loud = pcm(0.44);
    const words = input.voice.words;
    const r = await run(answers, {
      amplitude: (file) =>
        file === input.voice.audioAssetId
          ? 0.3
          : file === "sound-1.flac"
            ? 0.44
            : 0.1,
    });
    const placed = r.output.sounds!.find((s) => s.by === "moment")!;
    expect(placed.gainDb).toBeCloseTo(-2.6, 1);
    const passing = await run(answers, {
      amplitude: (file) => (file === input.voice.audioAssetId ? 0.3 : 0.1),
    });
    expect(passing.counts[0]!.lowered).toBe(0);
    expect(passing.output.sounds![0]!.gainDb).toBe(0);
    const withoutUploadIds = (sound: PlacedSound) => ({
      ...sound,
      choices: sound.choices.map((choice) => ({ ...choice, assetId: "" })),
    });
    expect(
      r.output.sounds!.map((s) =>
        withoutUploadIds(s.id === placed.id ? { ...s, gainDb: 0 } : s),
      ),
    ).toEqual(passing.output.sounds!.map(withoutUploadIds));
    expect(r.counts[0]!.lowered).toBe(1);
    expect(r.downloads).toEqual([input.voice.audioAssetId]);

    const preview = heardSounds([{ ...placed, chosen: 1 }])[0]!;
    expect(preview.assetId).toBe(placed.choices[1]!.assetId);
    const final = HeardSound.parse(preview);
    const original = { ...final, gainDb: 0 };
    expect(
      soundFindings(
        { voice, effects: [{ sound: original, samples: loud }] },
        words,
      ),
    ).toEqual([
      expect.objectContaining({
        what: expect.stringContaining("may cover it"),
      }),
    ]);
    expect(
      soundFindings(
        { voice, effects: [{ sound: final, samples: loud }] },
        words,
      ),
    ).toEqual([]);
    const frame = 9_600; // 200 ms, under the voice and away from an envelope ramp.
    const expected = levelOver(words)(preview, 200);
    const withSound = mixed(voice, [{ sound: final, samples: loud }], words);
    const without = mixed(voice, [], words);
    expect((withSound[2 * frame]! - without[2 * frame]!) / 0.22).toBeCloseTo(
      expected,
      5,
    );
  });

  test.each([true, false])(
    "an unusable choice answer is retried once (recovered: %s)",
    async (recovers) => {
      const unknown = { choices: [pick("m10: another heading", ["m10-c1"])] };
      const r = await run([
        two(),
        unknown,
        recovers ? { choices: [pick("m1: a heading", ["m1-c1"])] } : unknown,
      ]);
      expect(r.tasks.map((t) => t.kind)).toEqual([
        "sounds",
        "sound choice",
        "sound choice",
      ]);
      expect(r.tasks[2]!.prompt).toContain("previous answer did not identify");
      expect(r.calls.filter((c) => c.what === "find")).toHaveLength(1);
      const placed = recovers ? 1 : 0;
      expect(r.output.sounds!.filter((s) => s.by === "moment")).toHaveLength(
        placed,
      );
      expect(r.counts).toEqual([
        {
          asked: 2,
          offered: 2,
          chosen: placed,
          placed,
          unmatched: recovers ? 1 : 2,
          lowered: 0,
          unknownScene: 0,
        },
      ]);
    },
  );

  test("a matched answer with no fitting sounds is not retried", async () => {
    const r = await run([
      two(),
      { choices: [pick("unknown", []), pick("`m1`", [])] },
    ]);
    expect(r.tasks).toHaveLength(2);
    expect(r.output.sounds!.every((s) => s.by === "movement")).toBe(true);
    expect(r.counts).toEqual([
      {
        asked: 2,
        offered: 2,
        chosen: 0,
        placed: 0,
        unmatched: 1,
        lowered: 0,
        unknownScene: 0,
      },
    ]);
  });

  test("searches once more, in other words, for what nothing fitted", async () => {
    const instead = {
      hear: "a metal lever clacks",
      names: ["lever"],
      titles: ["lever"],
    };
    const r = await run([
      two(),
      { choices: [pick("m1", ["m1-c1"]), pick("m2", [], instead)] },
      { choices: [pick("m2", ["m2-c3"])] },
    ]);
    const finds = r.calls.filter((c) => c.what === "find");
    expect(finds).toHaveLength(2);
    expect(finds[1]!.ask).toMatchObject({
      moments: [{ id: "m2", hear: instead.hear, names: instead.names }],
    });
    expect(r.output.sounds!.find((s) => s.id === "m2")).toMatchObject({
      hear: instead.hear,
      gainDb: -4,
      choices: [{ sound: "sonniss-m2c" }],
    });
  });

  test("what the library lacks is looked for online; what is not used is deleted (FR-SD-5)", async () => {
    const page = (pageid: number) => ({
      pageid,
      title: `File:Lever ${pageid}.ogg`,
      imageinfo: [
        {
          url: `https://upload.wikimedia.org/${pageid}.ogg`,
          descriptionurl: "https://commons.wikimedia.org/wiki/File:Lever.ogg",
          ...{ mime: "application/ogg", size: 900, duration: 2 },
          extmetadata: { License: { value: "cc0" } },
        },
      ],
    });
    const web = {
      json: async () => ({ query: { pages: [page(1), page(2)] } }),
      save: async (_: string, file: string) =>
        writeFile(file, "OggS and what follows"),
    } as unknown as OnlineTools["web"];
    const instead = {
      hear: "a metal lever clacks",
      names: ["lever"],
      titles: ["lever"],
    };
    const r = await run(
      [
        two(),
        { choices: [pick("m1", ["m1-c1"]), pick("m2", [], instead)] },
        // After the library's own four.
        { choices: [pick("m2", ["m2-c6"])] },
      ],
      {
        input: { ...input, banned: ["cc0-b"] },
        online: { web, pauseMs: 0 },
      },
    );
    expect(r.tasks[2]!.prompt).toContain("- m2-c5 (ear): Lever 1");
    expect(r.output.sounds!.find((s) => s.id === "m2")!.choices).toMatchObject([
      { sound: "commons-2", title: "Lever 2" },
    ]);
    // First what the owner decided since, then what this preview does not use.
    expect(
      r.calls.filter((c) => c.what === "settle").map((c) => c.ask),
    ).toEqual([
      { kept: [], banned: ["cc0-b"], unused: [] },
      { kept: [], banned: ["cc0-b"], unused: ["commons-1"] },
    ]);
  });

  test("a banned sound and the last videos' are not proposed; kept ones are (FR-SD-4)", async () => {
    const r = await run(
      [two(), { choices: [pick("m1", ["m1-c1"]), pick("m2", ["m2-c1"])] }],
      {
        input: {
          ...input,
          banned: ["sonniss-x"],
          recent: ["sonniss-y"],
          kept: [{ sound: "sonniss-m1a", heardAs: "a typewriter" }],
        },
      },
    );
    expect(r.calls.find((c) => c.what === "find")!.ask).toMatchObject({
      without: ["sonniss-x", "sonniss-y"],
      kept: ["sonniss-m1a"],
    });
    expect(r.tasks[1]!.prompt).toContain("kept: a typewriter");
  });

  test("a video with no moment to hear keeps its small sounds", async () => {
    const r = await run([asked()]);
    expect(r.tasks).toHaveLength(1);
    expect(r.output.sounds!.every((s) => s.by === "movement")).toBe(true);
  });

  test("without a library, or when something fails, the preview comes without sounds and says why", async () => {
    const none = await run([], { installed: false });
    expect(none.output).toEqual({ ...versions, noSounds: "not_installed" });
    // Before an agent works for nothing.
    const empty = await run([], { folder: join(workdir, "nowhere") });
    expect(empty.output).toEqual({ ...versions, noSounds: "not_installed" });
    expect(empty.tasks).toHaveLength(0);
    const missing = await run([two()], { exec: library({ code: 3 }).exec });
    expect(missing.output).toEqual({ ...versions, noSounds: "not_installed" });
    expect(missing.said).toMatchObject([{ why: "not_installed" }]);
    const broken = await run([two()], { exec: library({ code: 1 }).exec });
    expect(broken.output).toEqual({ ...versions, noSounds: "failed" });
    const crashed = await run([new Error("the agent crashed")]);
    expect(crashed.output).toEqual({ ...versions, noSounds: "failed" });
  });

  test("a usage limit pauses the step, and a cancelled job stops", async () => {
    await expect(run(["limit"])).rejects.toMatchObject({
      reason: "usage_limit",
    });
    const stop = new AbortController();
    const exec: Exec = async () => {
      stop.abort();
      throw new Error("killed");
    };
    await expect(run([two()], { exec, signal: stop.signal })).rejects.toThrow(
      /abort/i,
    );
  });

  test("a storyboard that does not fit its take gets no sounds: the preview says why", async () => {
    const short = {
      ...input,
      plan: StoryboardOutput.parse(await fixture("storyboard/plan")).plan,
      voice: {
        ...input.voice,
        durationMs: 5_000,
        words: input.voice.words.slice(0, 1),
      },
    };
    const r = await run([], { input: short });
    expect(r.output).toEqual(versions);
    await expect(run([], { input: {} })).rejects.toThrow(
      /^invalid preview input/,
    );
  });

  // V12-55: a preview made again keeps the sounds of what did not change.
  describe("made again", () => {
    const ordinary = (...moments: MomentsAnswer["moments"]) => [
      asked(...moments),
      {
        choices: moments.map((_, i) =>
          pick(`m${i + 1}`, [`m${i + 1}-c1`, `m${i + 1}-c2`]),
        ),
      },
    ];
    /** The input, after a preview of `was` that placed these sounds. */
    const again = (
      sounds: PlacedSound[],
      {
        now = input,
        was = now,
        ...rest
      }: {
        now?: PreviewInput;
        was?: PreviewInput;
        commented?: number[];
        gone?: string[];
        banned?: string[];
      } = {},
    ): PreviewInput => ({
      ...now,
      banned: rest.banned ?? [],
      before: {
        plan: was.plan,
        script: was.script,
        voice: was.voice,
        sounds,
        commented: rest.commented ?? [],
        gone: rest.gone ?? [],
      },
    });
    /** Two moments, the second silenced by the owner, and the movement sounds. */
    async function first() {
      const r = await run(
        ordinary(moment({ scene: scene(0) }), moment({ scene: scene(4) })),
      );
      return r.output.sounds!.map((s) =>
        s.id === "m2" ? { ...s, chosen: null } : s,
      );
    }
    const byId = (sounds: PlacedSound[], id: string) =>
      sounds.find((s) => s.id === id)!;
    const otherSide = (i: number): PreviewInput => ({
      ...input,
      plan: {
        ...input.plan,
        scenes: input.plan.scenes.map((s, k) =>
          k === i ? { ...s, side: s.side === "dark" ? "light" : "dark" } : s,
        ),
      },
    });

    test("with nothing changed: the same sounds and files, and no agent run", async () => {
      const sounds = await first();
      const r = await run([], { input: again(sounds) });
      expect(r.tasks).toHaveLength(0);
      expect(r.uploads).toHaveLength(0);
      expect(r.output.sounds).toEqual(sounds);
      expect(new Set(r.assetIds)).toEqual(
        new Set(sounds.flatMap((s) => s.choices.map((c) => c.assetId))),
      );
    });

    test("with the voice made again: they move with their scene and word", async () => {
      const sounds = await first();
      const slower = (ms: number) => Math.round(ms * 1.005);
      const now: PreviewInput = {
        ...input,
        voice: {
          ...input.voice,
          durationMs: slower(input.voice.durationMs),
          words: input.voice.words.map((w) => ({
            ...w,
            startMs: slower(w.startMs),
            endMs: slower(w.endMs),
          })),
        },
      };
      const r = await run([], { input: again(sounds, { now, was: input }) });
      expect(r.tasks).toHaveLength(0);
      expect(r.output.sounds!.map((s) => [s.id, s.chosen])).toEqual(
        sounds.map((s) => [s.id, s.chosen]),
      );
      for (const [i, s] of r.output.sounds!.entries())
        expect(Math.abs(s.atMs - slower(sounds[i]!.atMs))).toBeLessThan(150);
      expect(byId(r.output.sounds!, "m2").atMs).toBeGreaterThan(
        byId(sounds, "m2").atMs,
      );
    });

    test("V12-60 (FR-SD-6): a kept sound is measured against the new, quieter take", async () => {
      const newer = "6f1c1b7e-0000-4000-8000-0000000000a2";
      const before = await run(
        ordinary(moment({ scene: scene(0), level: "big" })),
        {
          amplitude: (file) => (file === input.voice.audioAssetId ? 0.5 : 0.3),
        },
      );
      const sounds = before.output.sounds!;
      const old = byId(sounds, "m1");
      expect(old.gainDb).toBe(0);
      const now = { ...input, voice: { ...input.voice, audioAssetId: newer } };
      const after = await run([], {
        input: again(sounds, { now, was: input }),
        amplitude: (file) => (file === newer ? 0.2 : 0.3),
      });
      const kept = byId(after.output.sounds!, "m1");
      expect(kept.gainDb).toBeCloseTo(-2.8, 1);
      expect(kept).toEqual({ ...old, gainDb: kept.gainDb });
      expect(after.downloads[0]).toBe(newer);
      expect(after.downloads).not.toContain(input.voice.audioAssetId);
      expect(after.downloads).toEqual(
        expect.arrayContaining(old.choices.map((c) => c.assetId)),
      );
      expect(after.counts[0]!.lowered).toBe(1);
      expect(after.tasks).toHaveLength(0);
      expect(after.uploads).toHaveLength(0);
    });

    test("with one scene changed: the agent is asked about it only, and the others stay", async () => {
      const sounds = await first();
      const now = otherSide(4);
      const r = await run(
        ordinary(
          moment({ scene: scene(0), hear: "a door slams" }),
          moment({ scene: scene(4), hear: "a glass breaks" }),
        ),
        { input: again(sounds, { now, was: input }) },
      );
      expect(r.tasks[0]!.prompt).toContain(
        `Only these scenes changed: ${scene(4)}.`,
      );
      expect(r.tasks[0]!.prompt).toContain(
        `${mostMoments(storyboard) - 1} new at most`,
      );
      const moments = r.output.sounds!.filter((s) => s.by === "moment");
      expect(moments.map((s) => s.hear)).toEqual([
        byId(sounds, "m1").hear,
        "a glass breaks",
      ]);
      expect(moments[0]).toEqual(byId(sounds, "m1"));
      // A recording that stays is not chosen twice.
      const played = moments.map((s) => s.choices[s.chosen!]!.sound);
      expect(new Set(played).size).toBe(played.length);
    });

    test("V12-60: a kept big sound lowered under the voice is still the one big one", async () => {
      const sounds = (await first()).map((s) =>
        s.id === "m1" ? { ...s, gainDb: -2 } : s,
      );
      const r = await run(
        ordinary(
          moment({ scene: scene(0) }),
          moment({ scene: scene(4), hear: "a glass breaks", level: "big" }),
        ),
        { input: again(sounds, { now: otherSide(4), was: input }) },
      );
      const added = r.output.sounds!.find((s) => s.hear === "a glass breaks")!;
      expect(added.gainDb).toBe(-4);
    });

    test("with a scene added in the middle: the sounds around it stay", async () => {
      const sounds = await first();
      const was: PreviewInput = {
        ...input,
        plan: {
          ...input.plan,
          scenes: input.plan.scenes.filter((_, i) => i !== 2),
        },
      };
      const before = composeStoryboard(
        was.plan,
        was.script,
        was.voice,
        resolveScene,
      );
      expect(before.issues).toEqual([]);
      const old = await run(
        ordinary(
          moment({ scene: before.storyboard.scenes[0]!.id }),
          moment({ scene: before.storyboard.scenes.at(-2)!.id }),
        ),
        { input: was },
      );
      const r = await run([asked()], {
        input: again(old.output.sounds!, { now: input, was }),
      });
      expect(r.tasks[0]!.prompt).toContain(`Only these scenes changed: `);
      expect(r.tasks[0]!.prompt).toContain(scene(2));
      expect(
        r.output.sounds!.filter((s) => s.by === "moment").map((s) => s.choices),
      ).toEqual(
        old.output
          .sounds!.filter((s) => s.by === "moment")
          .map((s) => s.choices),
      );
      expect(sounds.length).toBeGreaterThan(0);
    });

    test("a banned or expired recording goes; a silenced sound stays silent", async () => {
      const sounds = await first();
      const [one, two] = [byId(sounds, "m1"), byId(sounds, "m2")];
      // Only what did not play: nothing to ask.
      const spare = await run([], {
        input: again(sounds, {
          banned: [one.choices[1]!.sound],
          gone: [two.choices[0]!.assetId],
        }),
      });
      expect(spare.tasks).toHaveLength(0);
      expect(byId(spare.output.sounds!, "m1").choices).toEqual([
        one.choices[0],
      ]);
      expect(byId(spare.output.sounds!, "m2")).toMatchObject({
        chosen: null,
        choices: [two.choices[1]],
      });
      // What played: its scene is asked about again.
      for (const over of [
        { banned: [one.choices[0]!.sound] },
        { gone: [one.choices[0]!.assetId] },
      ]) {
        const r = await run([asked()], { input: again(sounds, over) });
        expect(r.tasks[0]!.prompt).toContain(
          `Only these scenes changed: ${scene(0)}.`,
        );
        expect(
          r.output.sounds!.some(
            (s) =>
              s.id !== "m1" &&
              s.choices.some((c) => c.sound === one.choices[0]!.sound),
          ),
        ).toBe(false);
        expect(r.output.sounds!.filter((s) => s.by === "moment")).toEqual([
          { ...two, id: "m1" },
        ]);
      }
    });

    test("what a comment is on is not kept", async () => {
      const sounds = await first();
      const r = await run([asked()], {
        input: again(sounds, { commented: [500] }),
      });
      expect(r.tasks[0]!.prompt).toContain(
        `Only these scenes changed: ${scene(0)}.`,
      );
      expect(r.output.sounds!.filter((s) => s.by === "moment")).toHaveLength(1);
    });

    test("the closing breath stays with its ending, and is chosen anew when the pause changes", async () => {
      const was = withClosingGap();
      const placed = await run(
        [
          asked(breath()),
          { choices: [pick(CLOSING_SOUND, [`${CLOSING_SOUND}-c1`])] },
        ],
        { input: was },
      );
      const sounds = placed.output.sounds!;
      const same = await run([], { input: again(sounds, { now: was }) });
      expect(same.output.sounds).toEqual(sounds);
      const r = await run([asked()], {
        input: again(sounds, { now: withClosingGap(200), was }),
      });
      expect(r.tasks[0]!.prompt).toContain(CLOSING_SOUND);
      expect(r.output.sounds!.some((s) => s.id === CLOSING_SOUND)).toBe(false);
    });

    describe("the breaths before a reveal (V12-70)", () => {
      const [FIRST, SECOND] = HOLD_SOUNDS;
      const sentence = /[.?!…]["»”’)]*$/;

      /** The job's take with `gap` ms after some of its sentences, marked `hold`. */
      function withHolds(
        holds: readonly number[],
        { gap = 500, base = withClosingGap() } = {},
      ) {
        const script = structuredClone(base.script);
        const words = base.voice.words.map((w) => ({ ...w }));
        const ends = words.flatMap((w, i) =>
          sentence.test(w.text) ? [i] : [],
        );
        let n = 0;
        for (const section of script.sections) {
          section.pauses = sentences(section.text).map(() =>
            holds.includes(n++) ? "hold" : "normal",
          );
        }
        let durationMs = base.voice.durationMs;
        for (const k of holds) {
          const i = ends[k]!;
          const shift = gap - (words[i + 1]!.startMs - words[i]!.endMs);
          for (const w of words.slice(i + 1)) {
            w.startMs += shift;
            w.endMs += shift;
          }
          durationMs += shift;
        }
        return { ...base, script, voice: { ...base.voice, words, durationMs } };
      }

      const under = (id: string) => ({ ...breath(), scene: id });
      const taken = (id: string) => pick(id, [`${id}-c1`]);

      test("each hold gets its window, clear of one another and of the ending's", () => {
        const ids = (payload: typeof input) =>
          breathWindows(payload).map((w) => w.id);
        expect(ids(withHolds([1, 4]))).toEqual([FIRST, SECOND, CLOSING_SOUND]);
        // Two at most; a take with the old long pause has none.
        expect(ids(withHolds([1, 4, 7]))).toEqual([
          FIRST,
          SECOND,
          CLOSING_SOUND,
        ]);
        expect(ids(withHolds([1], { gap: 900 }))).toEqual([CLOSING_SOUND]);
        // Pauses that are not one per sentence were not spoken.
        const edited = withHolds([1]);
        for (const section of edited.script.sections) section.pauses?.pop();
        expect(ids(edited)).toEqual([CLOSING_SOUND]);
        const [first] = breathWindows(withHolds([1]));
        expect(first!.ending - first!.before).toBe(500);
        expect(first).toMatchObject({
          start: first!.before - 1000,
          end: first!.ending + 400,
          peak: first!.before + 250,
          after: first!.ending - 100,
        });
        const closing = closingWindow(withHolds([1]))!;
        expect([closing.end, closing.after]).toEqual([
          closing.ending + 1400,
          closing.end + APART_MS,
        ]);
      });

      test("is cut and mixed as the closing one, in the same agent runs", async () => {
        const payload = withHolds([1, 4]);
        const [first, second] = breathWindows(payload);
        const r = await run(
          [
            asked(under(FIRST), under(SECOND), breath()),
            { choices: [taken(FIRST), taken(SECOND), taken(CLOSING_SOUND)] },
          ],
          { input: payload },
        );
        expect(r.tasks).toHaveLength(2);
        expect(r.tasks[0]!.prompt).toContain(`scene "${SECOND}" from`);
        expect(r.tasks[1]!.prompt).toContain(
          `For ${FIRST} and ${SECOND} and ${CLOSING_SOUND}, choose`,
        );
        const moments = r.output.sounds!.filter((s) => s.by === "moment");
        expect(moments.map((s) => [s.id, s.atMs, s.gainDb, s.goesOn])).toEqual([
          [FIRST, first!.start, -17, true],
          [SECOND, second!.start, -17, true],
          [CLOSING_SOUND, expect.any(Number), -17, true],
        ]);
        const cuts = r.calls.find((c) => c.what === "cut")!.ask as Cut[];
        expect(cuts.filter((c) => c.peakMs === 1250)).toHaveLength(3);
        for (const small of r.output.sounds!.filter((s) => s.by === "movement"))
          for (const w of [first!, second!])
            expect(
              small.atMs <= w.start - APART_MS || small.atMs >= w.after,
            ).toBe(true);
      });

      /** The take with its hold just before the first word of a scene: its cut is on the reveal. */
      function revealAtCut() {
        const base = withClosingGap();
        const board = composeStoryboard(
          base.plan,
          base.script,
          base.voice,
          resolveScene,
        ).storyboard;
        const ends = base.voice.words.filter((w) => sentence.test(w.text));
        const k = ends.findIndex((end) => {
          const next = base.voice.words[base.voice.words.indexOf(end) + 1];
          return board.scenes.some(
            (s, i) =>
              i > 1 &&
              next &&
              Math.abs(next.startMs - s.startMs) <= CUT_LEAD_MS,
          );
        });
        const payload = withHolds([k], { base });
        const [window] = breathWindows(payload);
        const composed = composeStoryboard(
          payload.plan,
          payload.script,
          payload.voice,
          resolveScene,
        ).storyboard;
        const reveal = composed.scenes.find(
          (s) => Math.abs(s.startMs - window!.ending) <= CUT_LEAD_MS,
        )!;
        return { payload, window: window!, composed, reveal };
      }

      test("the reveal's sound stays beside the breath; one in the pause gives way", async () => {
        const { payload, window, composed, reveal } = revealAtCut();
        const moments = async (scene: string) => {
          const r = await run(
            [
              asked(moment({ scene }), under(FIRST)),
              { choices: [pick("m1", ["m1-c1"]), taken(FIRST)] },
            ],
            { input: payload },
          );
          return r.output.sounds!.filter((s) => s.by === "moment");
        };
        expect((await moments(reveal.id)).map((s) => s.id)).toEqual([
          FIRST,
          "m1",
        ]);
        // A sound on the last word before the pause falls inside it.
        const last = payload.voice.words.findLast(
          (w) => w.startMs < window.ending,
        )!;
        const before = composed.scenes.findLast(
          (x) => x.startMs <= last.startMs,
        )!;
        const r = await run(
          [
            asked(moment({ scene: before.id, on: last.text }), under(FIRST)),
            { choices: [pick("m1", ["m1-c1"]), taken(FIRST)] },
          ],
          { input: payload },
        );
        expect(
          r.output.sounds!.filter((x) => x.by === "moment").map((x) => x.id),
        ).toEqual([FIRST]);

        // The movement at the cut on the reveal word stays too.
        const cut = window.ending - CUT_LEAD_MS + 80;
        expect(movements(composed, [], [window]).map((m) => m.atMs)).toContain(
          cut,
        );
      });

      test("left empty, the pause is plain", async () => {
        const { payload, reveal } = revealAtCut();
        const r = await run(
          [
            asked(moment({ scene: reveal.id })),
            { choices: [pick("m1", ["m1-c1"])] },
          ],
          { input: payload },
        );
        expect(r.output.noSounds).toBeUndefined();
        expect(
          r.output.sounds!.filter((s) => s.by === "moment").map((s) => s.id),
        ).toEqual(["m1"]);
      });

      test("kept sounds: it stays with its pause, and is chosen anew when that changes", async () => {
        const was = withHolds([1]);
        const placed = await run(
          [asked(under(FIRST)), { choices: [taken(FIRST)] }],
          { input: was },
        );
        const sounds = placed.output.sounds!;
        const same = await run([], { input: again(sounds, { now: was }) });
        expect(same.output.sounds).toEqual(sounds);
        const changed = await run([asked()], {
          input: again(sounds, { now: withHolds([1], { gap: 150 }), was }),
        });
        expect(changed.tasks[0]!.prompt).toContain(`scene "${FIRST}" from`);
        expect(changed.output.sounds!.some((s) => s.id === FIRST)).toBe(false);
      });
    });
  });
});
