import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentResult, AgentRunner, AgentTask } from "@media/agents";
import { DEFAULT_BRAND_KIT } from "@media/scenes";
import {
  DEFAULT_AGENT_CHOICES,
  revisionComment,
  StoryboardInput,
  StoryboardOutput,
  type AgentId,
  type ClaimedJob,
  type StoryboardAnswer,
  type StoryboardOutline,
} from "@media/schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  groupsOf,
  MAX_GROUPS,
  measured,
  storyboardHandler,
  type DrawingTools,
  type JobContext,
  type JobFailure,
  type RunReport,
  type StoryboardOptions,
  type StoryboardReport,
  type StudioClient,
} from "../src/index.js";
import { fixture } from "./helpers.js";

// V12-68 (FR-SB-7), a test, off by default: the first plan as an outline, then
// groups of scenes at the same time. The recorded plan, cut into its parts.

const PHOTO = "6f1c1b7e-0000-4000-8000-0000000000b1";
let input: StoryboardInput;
let workdir: string;
let whole: StoryboardAnswer;
let outline: StoryboardOutline;
beforeAll(async () => {
  input = StoryboardInput.parse({
    channelId: "6f1c1b7e-0000-4000-8000-0000000000c1",
    language: "en",
    script: await fixture("script/en-script"),
    styleMd: "",
    captionStyle: "pop",
    agentOrder: ["claude-cli"],
    comment: null,
    brandKit: DEFAULT_BRAND_KIT,
  });
  whole = ((await fixture("storyboard/answers")) as StoryboardAnswer[])[2]!;
  const { scenes, ...rest } = whole;
  outline = {
    ...rest,
    rhythm: "Fast, then faster.",
    scenes: scenes.map(({ section, from, scene, side }) => ({
      ...{ section, from, scene, side },
      pictures: [],
      words: "",
      part: "a beat",
    })),
  };
  workdir = await mkdtemp(join(tmpdir(), "storyboard-parts-"));
});
afterAll(() => rm(workdir, { recursive: true, force: true }));

type Task = AgentTask<unknown> & { way?: string };
type Reply = object | "limit" | "timeout" | "hang";
type Asked = { task: Task; agent: AgentId; first?: number; last?: number };

/** Ends when its signal does, as a killed CLI. */
const killed = ({ signal }: Task) =>
  new Promise<void>((done) => {
    if (signal!.aborted) done();
    else signal!.addEventListener("abort", () => done(), { once: true });
  });

/** A worker that draws: the look at the stills asks for a correction. */
const draws: DrawingTools = {
  exec: async () => ({
    ...{ code: 0, stdout: "", stderr: "" },
    ...{ timedOut: false, durationMs: 1 },
  }),
  stills: async () => undefined,
};

const group = (first: number, last: number) => ({
  scenes: whole.scenes
    .slice(first - 1, last)
    .map(({ props }, i) => ({ number: first + i, props })),
});

async function run({
  reply = () => undefined,
  payload = input,
  options = {},
  agents,
  lastFailure,
  tools = draws,
  signal = new AbortController().signal,
}: {
  /** Undefined: what a good agent answers. */
  reply?: (asked: Asked) => Reply | undefined;
  payload?: StoryboardInput;
  options?: StoryboardOptions;
  agents?: JobContext["agents"];
  lastFailure?: string;
  tools?: DrawingTools;
  signal?: AbortSignal;
} = {}) {
  const asked: Asked[] = [];
  const running = { now: 0, most: 0 };
  const runner = (id: AgentId): AgentRunner => ({
    id,
    run: async <T>(t: AgentTask<T>): Promise<AgentResult<T>> => {
      const task = t as unknown as Task;
      const range = /You write the scenes (\d+) to (\d+) only/.exec(t.prompt);
      const [first, last] = range ? [+range[1]!, +range[2]!] : [];
      const mine: Asked = {
        ...{ task, agent: id },
        ...(first && last && { first, last }),
      };
      asked.push(mine);
      running.now += 1;
      running.most = Math.max(running.most, running.now);
      await new Promise((r) => setTimeout(r, 2));
      const answer =
        reply(mine) ??
        (task.way === "outline"
          ? outline
          : task.way === "group"
            ? group(first!, last!)
            : whole);
      if (answer === "hang") await killed(task);
      running.now -= 1;
      if (answer === "limit")
        return { ok: false, reason: "usage_limit", agent: id };
      if (typeof answer === "string")
        return { ok: false, reason: "timeout", agent: id, detail: answer };
      const read = t.outputSchema.safeParse(answer);
      return read.success
        ? { ok: true, output: read.data, agent: id, durationMs: 1 }
        : {
            ok: false,
            reason: "invalid_output",
            agent: id,
            detail: read.error.message,
          };
    },
  });
  const runs: RunReport[] = [];
  const said: StoryboardReport[] = [];
  const job: ClaimedJob = {
    id: "6f1c1b7e-0000-4000-8000-000000000021",
    kind: "storyboard",
    stepId: "6f1c1b7e-0000-4000-8000-000000000022",
    stepVersion: 1,
    attempt: 1,
    input: payload,
    ...(lastFailure && { lastFailure }),
  };
  const ctx: JobContext = {
    workdir,
    runtime: "linux-cpu",
    signal,
    agents,
    report: () => undefined,
    studio: {
      assetUrl: async (id: string) => `https://studio.test/${id}`,
      download: async () => new Uint8Array([1]),
    } as unknown as StudioClient,
  };
  const result = await storyboardHandler(
    measured(
      { "claude-cli": runner("claude-cli"), "codex-cli": runner("codex-cli") },
      (r) => runs.push(r),
    ),
    tools,
    { way: "parts", say: (r) => said.push(r), ...options },
  )(job, ctx).then(
    ({ output }) => ({ output: output as StoryboardOutput, why: undefined }),
    (e: JobFailure) => ({ output: undefined, why: e }),
  );
  const ways = asked.map(({ task }) => task.way);
  return { ...result, asked, ways, runs, said, running };
}

describe("a storyboard in parts (V12-68, FR-SB-7)", () => {
  test("an outline, then its groups at once, make the plan one run would have given", async () => {
    const one = await run({ options: { way: "whole" } });
    const parts = await run();
    expect(parts.why).toBeUndefined();
    expect(parts.output).toEqual(one.output);
    expect(StoryboardOutput.safeParse(parts.output).error).toBeUndefined();
    expect(parts.ways.slice(0, 4)).toEqual([
      "outline",
      "group",
      "group",
      "group",
    ]);
    expect(parts.running).toEqual({ now: 0, most: 3 });
    // The checks of the whole ask for the same corrections, in as many runs.
    const corrections = (r: typeof one) =>
      r.asked
        .filter(({ task }) => task.way === "correction")
        .map(({ task }) => task.prompt.replace(/board-\w+/g, "board"));
    expect(corrections(parts)).toEqual(corrections(one));
    expect(corrections(one).length).toBeGreaterThan(0);
  });

  test("each group reads the whole outline, and only what its scenes need", async () => {
    const { asked } = await run();
    const [first, ...groups] = asked.slice(0, 4);
    expect(first!.task.prompt).toContain("only its outline");
    expect(groups.map((g) => [g.first, g.last])).toEqual([
      [1, 4],
      [5, 8],
      [9, 12],
    ]);
    for (const { task } of groups) {
      expect(task.prompt).toContain("Rhythm: Fast, then faster.");
      expect(task.prompt).toContain("\n1. big-words@1, dark, section 0, 0.0–");
      expect(task.prompt).toContain("\n12. ending@1, light, section 6,");
    }
    expect(groups[0]!.task.prompt).toContain("code-snippet@1 (");
    expect(groups[1]!.task.prompt).not.toContain("code-snippet@1 (");
  });

  test("a group sees the pictures of its own scenes", async () => {
    const payload = StoryboardInput.parse({
      ...input,
      visuals: [
        {
          kind: "image",
          assetId: PHOTO,
          shows: "a desk",
          source: "https://example.com/a",
          licence: "CC0",
          credit: null,
          width: 1200,
          height: 1600,
        },
      ],
    });
    const { asked } = await run({
      payload,
      reply: ({ task }) =>
        task.way === "outline"
          ? {
              ...outline,
              scenes: outline.scenes.map((s, i) =>
                i === 5 ? { ...s, pictures: ["v1"], words: "git" } : s,
              ),
            }
          : undefined,
    });
    expect(asked.slice(0, 4).map((a) => a.task.images!.length)).toEqual([
      1, 0, 1, 0,
    ]);
    expect(asked[1]!.task.prompt).toContain("Pictures: v1. On screen: git.");
  });

  test("with a drawing, its group may choose any scene to take its place", async () => {
    const { asked } = await run({
      reply: ({ task }) =>
        task.way === "outline"
          ? {
              ...outline,
              scenes: outline.scenes.map((s, i) =>
                i === 0 ? { ...s, scene: "drawing@1" } : s,
              ),
            }
          : undefined,
    });
    expect(asked[1]!.task.prompt).toContain("before-after@1 (");
    expect(asked[3]!.task.prompt).not.toContain("before-after@1 (");
  });

  test("a presenter is posed by the groups", async () => {
    const presenter = { pose: "wave", expression: "smile" } as const;
    const { output, said } = await run({
      payload: { ...input, avatar: true, presenter: true },
      reply: ({ task, first, last }) => {
        if (task.way === "outline") return undefined;
        const posed = <S extends object>(scenes: S[]) =>
          scenes.map((s) => ({ ...s, presenter }));
        return task.way === "group"
          ? { scenes: posed(group(first!, last!).scenes) }
          : { ...whole, scenes: posed(whole.scenes) };
      },
    });
    expect(said).toEqual([{ way: "parts", seconds: 0 }]);
    expect(output!.plan.scenes.map((s) => s.presenter)).toEqual(
      Array(12).fill(presenter),
    );
  });

  test("a rule broken by a group is told to the correction, as today", async () => {
    const { output, asked } = await run({
      reply: ({ task, first, last }) => {
        if (first !== 1) return undefined;
        const { scenes } = group(first, last!);
        scenes[0]!.props = scenes[0]!.props.replace("Less typing", "77 fewer");
        return task.way === "group" ? { scenes } : undefined;
      },
    });
    expect(asked[4]!.task.way).toBe("correction");
    expect(asked[4]!.task.prompt).toContain("shows the number 77");
    expect(output!.plan.scenes).toHaveLength(12);
  });

  test.each<[string, (o: StoryboardOutline) => void, string]>([
    [
      "the same scene three times",
      (o) => [0, 5, 7].forEach((i) => (o.scenes[i]!.scene = "terminal@1")),
      "terminal is there more than 2 times",
    ],
    [
      "one side for too long",
      (o) => o.scenes.forEach((s) => (s.side = "dark")),
      "scenes in a row are dark",
    ],
    [
      "a word nobody says",
      (o) => (o.scenes[3]!.from = "Zebra"),
      'starts on "Zebra"',
    ],
    [
      "a scene that does not exist",
      (o) => (o.scenes[3]!.scene = "nope@1"),
      "nope@1, which is not in the library",
    ],
    [
      "a picture nobody found",
      (o) => (o.scenes[3]!.pictures = ["v9"]),
      "shows v9, which is not one of",
    ],
  ])(
    "an outline with %s is not used: one whole plan, and the log says why",
    async (_, change, why) => {
      const bad = structuredClone(outline);
      change(bad);
      const { output, ways, said } = await run({
        reply: ({ task }) => (task.way === "outline" ? bad : undefined),
      });
      expect(ways.slice(0, 3)).toEqual(["outline", "whole", "correction"]);
      expect(said.map((s) => s.way)).toEqual(["parts", "whole"]);
      expect(said[0]!.unusable).toContain(why);
      expect(said[1]!.unusable).toBeUndefined();
      expect(output!.plan.scenes).toHaveLength(12);
    },
  );

  test.each<[string, Reply, string]>([
    ["runs out of time", "timeout", "claude-cli: timeout"],
    ["returns another's scenes", { scenes: [] }, "claude-cli"],
    [
      "leaves a scene out",
      { scenes: [{ number: 5, props: "{}" }] },
      "scenes 5 to 8 returned 5",
    ],
    [
      "returns one of another group",
      { scenes: [4, 5, 6, 7].map((number) => ({ number, props: "{}" })) },
      "returned 4, 5, 6, 7",
    ],
  ])("a group that %s ends the others: one whole plan", async (_, bad, why) => {
    const { output, ways, said, running, asked } = await run({
      reply: ({ first }) =>
        first === 5 ? bad : first === undefined ? undefined : "hang",
    });
    expect(ways.slice(0, 5)).toEqual([
      ...["outline", "group", "group", "group"],
      "whole",
    ]);
    expect(ways.filter((w) => w === "whole")).toHaveLength(1);
    expect(said[0]!.unusable).toContain(why);
    expect(asked[1]!.task.signal!.aborted).toBe(true);
    expect(asked[4]!.task.signal!.aborted).toBe(false);
    expect(running.now).toBe(0);
    expect(output!.plan.scenes).toHaveLength(12);
  });

  test("a usage limit in one group ends the others, and the job waits", async () => {
    const { why, ways, said, running } = await run({
      reply: ({ first }) =>
        first === 5 ? "limit" : first === undefined ? undefined : "hang",
    });
    expect(why!.reason).toBe("usage_limit");
    expect(ways).toEqual(["outline", "group", "group", "group"]);
    expect(said).toEqual([]);
    expect(running.now).toBe(0);
  });

  test("each run falls back from Claude to Codex on its own", async () => {
    const { output, asked, said } = await run({
      payload: { ...input, agentOrder: ["claude-cli", "codex-cli"] },
      reply: ({ first, agent }) =>
        first === 5 && agent === "claude-cli" ? "limit" : undefined,
    });
    const by = (n: number) =>
      asked.filter((a) => a.first === n).map((a) => a.agent);
    expect([by(1), by(5), by(9)]).toEqual([
      ["claude-cli"],
      ["claude-cli", "codex-cli"],
      ["claude-cli"],
    ]);
    expect(said).toEqual([{ way: "parts", seconds: 0 }]);
    expect(output).toBeDefined();
  });

  test("a stop ends every group, and nothing runs after it", async () => {
    const stop = new AbortController();
    const { why, ways, running, said } = await run({
      signal: stop.signal,
      reply: ({ first }) => {
        if (first === undefined) return undefined;
        if (first === 9) stop.abort(new Error("cancelled"));
        return first === 9 ? "timeout" : "hang";
      },
    });
    expect(why!.message).toBe("cancelled");
    expect(ways).toEqual(["outline", "group", "group", "group"]);
    expect(running.now).toBe(0);
    expect(said).toEqual([]);
  });

  test("a version made again is asked for whole", async () => {
    const plan = (await run()).output!;
    const { ways } = await run({
      payload: {
        ...input,
        comment: revisionComment({
          comment: "The end is dull.",
          open: [],
          previous: plan,
        }),
      },
    });
    expect(ways[0]).toBe("whole");
    const retried = await run({ lastFailure: "no scene covers section 5" });
    expect(retried.ways[0]).toBe("whole");
    expect(retried.asked[0]!.task.prompt).toContain(
      "no scene covers section 5",
    );
  });

  test("the way of today is the default", async () => {
    const { ways, said } = await run({ options: { way: undefined } });
    expect(ways[0]).toBe("whole");
    expect(ways).not.toContain("outline");
    expect(said).toEqual([{ way: "whole", seconds: 0 }]);
  });

  test.each(["whole", "parts"] as const)(
    "the corrections alone get another effort (%s)",
    async (way) => {
      for (const agents of [undefined, DEFAULT_AGENT_CHOICES]) {
        const { asked } = await run({
          agents,
          options: { way, correctionEffort: "medium" },
        });
        const efforts = asked.map(({ task }) => [
          task.way === "correction",
          task.choices!["claude-cli"]!.effort,
          task.choices!["codex-cli"]!.effort,
        ]);
        expect(efforts).toContainEqual([true, "medium", "medium"]);
        for (const [correction, ...both] of efforts)
          expect(both).toEqual(
            correction ? ["medium", "medium"] : ["high", "high"],
          );
      }
    },
  );

  test("the log says each run's way and how many scenes it returned", async () => {
    const { runs } = await run();
    expect(
      runs.slice(0, 4).map((r) => [r.way, r.scenesReturned, r.scenesTotal]),
    ).toEqual([
      ["outline", 12, 12],
      ["group", 4, 12],
      ["group", 4, 12],
      ["group", 4, 12],
    ]);
  });
});

test("two or three groups of neighbours, about the same size", () => {
  const sizes = (n: number) => groupsOf(n).map((g) => g.last - g.first + 1);
  expect([1, 2, 11, 12, 17, 40].map(sizes)).toEqual([
    [1],
    [1, 1],
    [6, 5],
    [4, 4, 4],
    [6, 5, 6],
    [13, 14, 13],
  ]);
  expect(groupsOf(40)).toHaveLength(MAX_GROUPS);
  expect(groupsOf(17).map((g) => g.first)).toEqual([1, 7, 12]);
});
