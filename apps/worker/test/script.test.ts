import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeCliRunner } from "@media/agents";
import {
  HOOKS,
  scriptIssues,
  ScriptOutput,
  STORY_SHAPES,
  type ClaimedJob,
  type ResearchBrief,
  type ScriptInput,
  type Visual,
} from "@media/schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  JobFailure,
  SCRIPT_TIMEOUT_MS,
  createHandlers,
  scriptHandler,
  scriptPrompt,
  scriptReview,
  type JobContext,
  type StudioClient,
} from "../src/index.js";
import { artist, claudeReplay, fixture, type Answer } from "./helpers.js";

// V1-15 Done when: channel language respected. V12-23: a story that fits, and
// that the channel's last videos did not use.
// Scripts replay through the real ClaudeCliRunner, whose schema check is the
// script rules for the job's input.

let brief: ResearchBrief;
let workdir: string;
beforeAll(async () => {
  brief = (await fixture("research/text-brief")) as ResearchBrief;
  workdir = await mkdtemp(join(tmpdir(), "script-job-"));
});
afterAll(() => rm(workdir, { recursive: true, force: true }));

const input = (over: Partial<ScriptInput> = {}): ScriptInput => ({
  title: "Git aliases",
  language: "en",
  brief,
  styleMd: "",
  ctaKeyword: "GIT",
  agentOrder: ["claude-cli"],
  comment: null,
  ...over,
});
const job = (payload: unknown): ClaimedJob => ({
  id: "6f1c1b7e-0000-4000-8000-000000000011",
  kind: "script",
  stepId: "6f1c1b7e-0000-4000-8000-000000000012",
  stepVersion: 1,
  attempt: 1,
  input: payload,
});
const ctx = (): JobContext => ({
  workdir,
  runtime: "linux-cpu",
  signal: new AbortController().signal,
  report: () => {},
  studio: {} as StudioClient,
});

async function run(output: unknown, payload: unknown) {
  const exec = claudeReplay(output);
  const result = await scriptHandler({
    "claude-cli": new ClaudeCliRunner(exec),
  })(job(payload), ctx()).then(
    (r) => ({ ok: true as const, r }),
    (e: unknown) => ({ ok: false as const, e: e as JobFailure }),
  );
  return { result, exec };
}

/** A fixture that ends with a question: with nothing to send, no keyword (FR-SC-5). */
async function asking(name: "en-script" | "fr-script"): Promise<ScriptOutput> {
  const script = ScriptOutput.parse(await fixture(`script/${name}`));
  script.ending = "vote";
  script.sections.at(-1)!.text =
    name === "en-script"
      ? "Which one would save you the most typing?"
      : "Et toi, lequel te ferait gagner le plus de temps ?";
  return script;
}

describe("script job (FR-SC-1…3)", () => {
  test("an English script that follows its story comes back as is", async () => {
    const expected = await asking("en-script");
    const { result, exec } = await run(expected, input());
    expect(result.ok && result.r).toEqual({
      output: { ...expected, sums: [] },
      assetIds: [],
    });
    const script = ScriptOutput.parse(expected);
    expect(script.sections.map((s) => s.kind)).toEqual([
      "hook",
      "context",
      "point",
      "point",
      "point",
      "outcome",
      "cta",
    ]);
    expect(script.hooks.length).toBeGreaterThanOrEqual(2);
    const call = exec.calls[0]!;
    expect(call.cwd).toBe(workdir);
    expect(call.timeoutMs).toBe(SCRIPT_TIMEOUT_MS);
    expect(call.args[call.args.indexOf("--tools") + 1]).toBe("");
  });

  test("a French channel gets a French script", async () => {
    const expected = await asking("fr-script");
    const { result, exec } = await run(expected, input({ language: "fr" }));
    expect(result.ok).toBe(true);
    expect(exec.calls[0]!.stdin).toContain(
      "write everything in French, and only in French",
    );
    expect(
      scriptIssues(ScriptOutput.parse(expected), input({ language: "fr" })),
    ).toEqual([]);
  });

  test("a script that lacks what its story needs is invalid output", async () => {
    const { result } = await run(
      await fixture("script/missing-sections"),
      input(),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.e.reason).toBe("invalid_output");
      expect(result.e.message).toContain("the story how_to needs");
    }
  });

  test("a script like the channel's last video is invalid output, unless the owner asked", async () => {
    const script = await asking("en-script");
    const recent = [
      { title: "Git undo", hook: "Undo it.", shape: "how_to" as const },
    ];
    const { result } = await run(script, input({ recent }));
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.e.message).toContain(
        "the same kind of story as “Git undo”",
      );
    const asked = await run(script, input({ recent, comment: "Shorter." }));
    expect(asked.result.ok).toBe(true);
  });

  test("an offer nobody asked for is invalid output (FR-SC-5)", async () => {
    const offer = await fixture("script/en-script");
    const { result } = await run(offer, input());
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.e.message).toContain("there is nothing to send");
    const asked = await run(offer, input({ comment: "Offer my alias list." }));
    expect(asked.result.ok).toBe(true);
  });

  test("a script that mixes languages is invalid output", async () => {
    const { result } = await run(
      await fixture("script/mixed-language"),
      input(),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.e.reason).toBe("invalid_output");
      expect(result.e.message).toContain(
        "this reads as French; the channel writes English",
      );
    }
  });

  test("an English script for a French channel is invalid output", async () => {
    const { result } = await run(
      await fixture("script/en-script"),
      input({ language: "fr" }),
    );
    expect(result.ok).toBe(false);
  });

  test("invalid input fails before any agent runs", async () => {
    const { result, exec } = await run({}, { brief: "none" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.e.message).toMatch(/^invalid script input/);
    expect(exec.calls).toHaveLength(0);
  });
});

describe("the second reading (FR-SC-7)", () => {
  const twice = async (...answers: Answer[]) => {
    const { runners, tasks } = artist(...answers);
    const result = await scriptHandler(runners)(job(input()), ctx()).then(
      (r) => r.output as ScriptOutput,
      (e: unknown) => e as Error,
    );
    return { result, tasks };
  };

  test("the agent reads its script again as a viewer, and its correction is kept", async () => {
    const first = await asking("en-script");
    const better = structuredClone(first);
    better.sections.at(-1)!.text = "Which one will you type first tomorrow?";
    const { result, tasks } = await twice(first, better);
    expect(result).toEqual({ ...better, sums: [] });
    expect(tasks).toHaveLength(2);
    expect(tasks[1]!.prompt).toContain("Which one would save you");
    expect(tasks[1]!.prompt).toContain("Now read it aloud");
    expect(tasks[1]!.prompt).not.toContain("It breaks these rules");
  });

  test("when it fails, a first version that keeps the rules stands", async () => {
    const first = await asking("en-script");
    for (const failure of ["limit", new Error("gone")] as const)
      expect((await twice(first, failure)).result).toEqual({
        ...first,
        sums: [],
      });
  });

  test("it corrects a rule the first version broke; if it cannot, the job fails", async () => {
    const good = await asking("en-script");
    const broken = structuredClone(good);
    broken.sections[2]!.text += " That is 77 times.";
    const { result, tasks } = await twice(broken, good);
    expect(result).toEqual({ ...good, sums: [] });
    expect(tasks[1]!.prompt).toContain(
      "It breaks these rules; correct that first:\n- the number 77",
    );
    expect((await twice(broken, "limit")).result).toBeInstanceOf(JobFailure);
  });

  test("a job that was stopped does not hide behind its first version", async () => {
    const { runners } = artist(await asking("en-script"), new Error("killed"));
    const stopped = new AbortController();
    const context: JobContext = {
      ...ctx(),
      signal: stopped.signal,
      report: (p) => {
        if (p.phase === "reviewing") stopped.abort(new Error("stopped"));
      },
    };
    await expect(scriptHandler(runners)(job(input()), context)).rejects.toThrow(
      "stopped",
    );
  });
});

describe("script prompt", () => {
  test("names the families, the budgets, the keyword, the brief and the owner's comment", () => {
    const text = scriptPrompt(input({ comment: "Shorter points." }));
    for (const shape of STORY_SHAPES)
      expect(text).toContain(`  - \`${shape}\`: for when`);
    expect(text).toContain("  - `rescue`: event, turn, outcome");
    expect(text).toContain("at most 10 words");
    expect(text).toContain("comment the keyword GIT, in capitals");
    expect(text).toContain("  - `offer`:");
    expect(text).toContain("75–225 words");
    expect(text).toContain('"claim": "A developer runs git status');
    expect(text).toContain("Shorter points.");
    expect(text).not.toContain("STYLE.md (its rules");
  });

  test("with no word from the owner there is no offer and no keyword (FR-SC-5)", () => {
    const text = scriptPrompt(
      input({ styleMd: "20. **CTA:** Ask for 1 keyword of 7 letters. _(4)_" }),
    );
    expect(text).not.toContain("`offer`");
    expect(text).not.toContain("GIT,");
    expect(text).not.toContain("7 letters");
    expect(text).toContain("There is nothing to send to viewers");
  });

  test("a task set for the viewer may keep its answer for the comments, as an option (V12-81)", () => {
    const text = scriptPrompt(input());
    expect(text).toContain("What the hook opens is answered late");
    expect(text).toContain("its answer may be left to the comments");
    expect(text).toContain("asks for it in the comments once");
    expect(text).toContain("Never promise the answer");
    // The second reading must not put the answer back.
    expect(scriptReview(text, {} as ScriptOutput)).toContain(
      "then do not add the answer",
    );
  });

  test("a STYLE.md with a Structure section fixes the order", () => {
    const text = scriptPrompt(
      input({ styleMd: "## Structure\n\nHook, 2 tips, CTA." }),
    );
    expect(text).toContain("follow the Structure section");
    expect(text).not.toContain("Each shape needs these kinds");
    expect(text).toContain("Hook, 2 tips, CTA.");
  });

  test("leaves out what the last videos used, and says what they opened with", () => {
    const recent = [
      {
        title: "The flood",
        hook: "A tank burst.",
        shape: "chain" as const,
        hookKind: "event" as const,
        ending: "vote" as const,
      },
    ];
    const text = scriptPrompt(input({ recent }));
    expect(text).not.toContain("`chain`");
    expect(text).not.toContain(HOOKS.event.how);
    expect(text).not.toContain("`vote`");
    expect(text).toContain('- "A tank burst." (The flood)');
    // The owner's comment may ask for the same again: nothing rests then.
    const asked = scriptPrompt(input({ recent, comment: "As a chain." }));
    expect(asked).toContain("`chain`");
    expect(asked).not.toContain("A tank burst.");
  });

  test("says what the research can show, without its files", () => {
    const visual: Visual = {
      kind: "image",
      assetId: "6f1c1b7e-0000-4000-8000-0000000000aa",
      shows: "the first commit",
      source: "https://example.org/page",
      licence: "CC0",
      credit: "someone",
      width: 1200,
      height: 800,
    };
    const text = scriptPrompt(
      input({ brief: { ...brief, visuals: [visual] } }),
    );
    expect(text).toContain('- image: "the first commit"');
    expect(text).not.toContain("0000000000aa");
  });

  test("what is new steps aside where it does not fit (V12-35)", () => {
    const text = scriptPrompt(input());
    expect(text).toContain("whatever kind of video it is");
    expect(text).toContain("then `sums` is empty");
    expect(text).toContain("seldom has one: do without");
    expect(text).toContain("never a list of things to add");
  });

  test("the production registry handles script jobs", () => {
    expect(Object.keys(createHandlers({}))).toContain("script");
  });
});
