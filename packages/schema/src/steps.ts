import { z } from "zod";
import { AgentId, Id, Language, Mode, StepKind, StepStatus } from "./common.js";
import { ENDINGS, HOOK_KINDS, SECTION_KINDS, STORY_SHAPES } from "./stories.js";
import { Visual, VisualIdea, VisualLeftOut } from "./visuals.js";
import { Pause } from "./voice-lines.js";

/** PRD FR-TP-1: free text, a URL, or an app reference (an absolute repo path, or a repo URL; read-only). */
export const TopicInput = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("text"), text: z.string().min(3).max(500) }),
  z.strictObject({
    type: z.literal("url"),
    url: z.url({ protocol: /^https?$/ }),
  }),
  z.strictObject({
    type: z.literal("app"),
    repo: z
      .string()
      .max(500)
      .regex(
        /^(\/\S.*|https:\/\/\S+)$/,
        "an absolute repo path or an https:// repo URL",
      ),
  }),
]);
export type TopicInput = z.infer<typeof TopicInput>;

/** A folder in someone's home. macOS keeps `/Users/Shared` for everyone. */
const IN_A_HOME = /^(~|\/Users\/(?!Shared(\/|$))|\/home\/|\/root(\/|$))/;

/**
 * Why a new video cannot take this app reference, in words for the owner, or
 * null. The worker runs as its own user and cannot read a home, on purpose
 * (TRD §10.2). `TopicInput` still accepts such a folder: older videos have one.
 */
export function appRepoProblem(repo: string): string | null {
  if (IN_A_HOME.test(repo))
    return "The worker cannot read your home folder, on purpose. Give the web address of the repository instead, such as https://github.com/you/your-app.";
  if (!/^(\/|https:\/\/)\S/.test(repo))
    return "Give the web address of the repository. It starts with https://.";
  return null;
}

export const TopicOutput = z.strictObject({
  title: z.string().min(1).max(120),
  topic: TopicInput,
});
export type TopicOutput = z.infer<typeof TopicOutput>;

/** What the research job gets (TRD §7): the topic, the channel's language and agent order, and an owner comment on regeneration. */
export const ResearchInput = z.strictObject({
  title: z.string().min(1).max(120),
  topic: TopicInput,
  language: Language,
  agentOrder: z.array(AgentId).min(1),
  comment: z.string().min(1).nullable(),
  /** V14-7: it says whether its sources agree on the main point. Set when the job starts, for a video of the Autopilot. */
  weighs: z.literal(true).optional(),
});
export type ResearchInput = z.infer<typeof ResearchInput>;

/** A fact's source: a public http(s) URL, or `repo:<path>` for a file of the app repo (FR-TP-3). */
export const FactSource = z.union([
  z.url({ protocol: /^https?$/ }),
  z
    .string()
    .regex(/^repo:[^\s/][^\s]*$/, "expected repo:<path inside the repo>"),
]);

/**
 * V14-7 (FR-AP-3): what the sources say about the one thing the video turns on.
 * Written by an agent from web pages, so it is text to show and nothing more.
 */
export const SourceCheck = z.strictObject({
  /** The number or claim the video turns on. */
  point: z.string().min(1).max(500),
  verdict: z.enum(["agree", "one_source", "contradict", "unclear"]),
  /** Who says what about it. */
  sides: z
    .array(
      z.strictObject({ says: z.string().min(1).max(500), source: FactSource }),
    )
    .max(6),
});
export type SourceCheck = z.infer<typeof SourceCheck>;

/** PRD FR-TP-3: what an app promo is about, read from the app repo. */
export const AppProfile = z.strictObject({
  features: z.array(z.string().min(1)).min(1),
  benefits: z.array(z.string().min(1)).min(1),
  targetUser: z.string().min(1),
  keyScreens: z.array(z.string().min(1)),
});
export type AppProfile = z.infer<typeof AppProfile>;

const briefShape = {
  topic: z.string().min(1),
  angle: z.string().min(1),
  facts: z
    .array(z.strictObject({ claim: z.string().min(1), source: FactSource }))
    .min(1),
  avoid: z.array(z.string().min(1)),
};

/**
 * The numbers in a text, as digit strings with their separators removed, so
 * "1,250", "1.250" and "1250" match each other. Used to trace every number
 * back to a sourced fact (PRD FR-RS-1).
 */
export function numbersIn(text: string): string[] {
  return [...text.matchAll(/\d(?:[\d.,]*\d)?/g)].map((m) =>
    m[0].replace(/[.,]/g, ""),
  );
}

/**
 * PRD FR-RS-1: every number the brief states outside its facts (the angle,
 * the app profile) must appear in a fact, and every fact has a source. The
 * claims to avoid are exempt: they are what the video must not say.
 */
export function unsourcedNumbers(brief: {
  angle: string;
  facts: readonly { claim: string }[];
  app?: AppProfile | undefined;
}): { path: (string | number)[]; number: string }[] {
  const sourced = new Set(brief.facts.flatMap((f) => numbersIn(f.claim)));
  const texts: { path: (string | number)[]; text: string }[] = [
    { path: ["angle"], text: brief.angle },
  ];
  if (brief.app) {
    const { features, benefits, targetUser, keyScreens } = brief.app;
    for (const [key, list] of [
      ["features", features],
      ["benefits", benefits],
      ["keyScreens", keyScreens],
    ] as const)
      list.forEach((text, i) => texts.push({ path: ["app", key, i], text }));
    texts.push({ path: ["app", "targetUser"], text: targetUser });
  }
  return texts.flatMap(({ path, text }) =>
    numbersIn(text)
      .filter((n) => !sourced.has(n))
      .map((number) => ({ path, number })),
  );
}

function checkNumbers(
  brief: Parameters<typeof unsourcedNumbers>[0],
  ctx: z.core.$RefinementCtx,
): void {
  for (const { path, number } of unsourcedNumbers(brief))
    ctx.addIssue({
      code: "custom",
      path,
      message: `the number ${number} is not in any sourced fact`,
    });
}

/**
 * PRD FR-RS-1: key facts with sources, an angle, and the claims to avoid; an
 * app promo adds its app profile. FR-RS-2: the real things the worker
 * collected, and what it left out; none in a brief from before V12-22.
 */
export const ResearchBrief = z
  .strictObject({
    ...briefShape,
    app: AppProfile.optional(),
    visuals: z.array(Visual).optional(),
    leftOut: z.array(VisualLeftOut).optional(),
    /** Null: the agent could not say. Absent: it was not asked. */
    sources: SourceCheck.nullable().optional(),
  })
  .superRefine(checkNumbers);
export type ResearchBrief = z.infer<typeof ResearchBrief>;

/**
 * Why the owner decides whether this brief is good enough (FR-AP-3), or null.
 * What is missing, or not clear, counts as a reason: nobody guesses.
 */
export const sourceDoubt = (
  brief: Pick<ResearchBrief, "sources" | "facts"> | undefined,
): "contradict" | "unclear" | null => {
  const { verdict = "unclear", sides = [] } = brief?.sources ?? {};
  if (verdict === "one_source") return null;
  if (verdict !== "agree") return verdict;
  // Only two pages the brief works with can agree.
  const pages = new Set(brief!.facts.map((f) => pageOf(f.source)));
  const agree = new Set(
    sides.map((s) => pageOf(s.source)).filter((page) => pages.has(page)),
  );
  return agree.size >= 2 ? null : "unclear";
};

/** Says where a reader came from, not which page it is. */
const TRACKING =
  /^(utm_.*|fbclid|gclid|msclkid|dclid|igshid|mc_cid|mc_eid|ref_src)$/i;

/** The page an address opens, however it is written. */
function pageOf(source: string): string {
  if (!URL.canParse(source) || source.startsWith("repo:")) return source;
  const { host, pathname, search } = new URL(source);
  const kept = new URLSearchParams(search);
  for (const key of [...kept.keys()]) if (TRACKING.test(key)) kept.delete(key);
  return `${host.replace(/^www\./, "")}${pathname.replace(/\/+$/, "")}?${kept}`;
}

/** What the agent would show (FR-RS-2): the worker turns it into `visuals`. */
const ideas = { visualIdeas: z.array(VisualIdea).default([]) };

/** The brief asked of an agent for a text or URL topic: no app profile. */
export const TopicResearchBrief = z
  .strictObject({ ...briefShape, ...ideas })
  .superRefine(checkNumbers);

/** The brief asked of an agent for an app promo: the app profile is required (FR-TP-3). */
export const AppResearchBrief = z
  .strictObject({ ...briefShape, app: AppProfile, ...ideas })
  .superRefine(checkNumbers);

const weighed = { sources: SourceCheck.nullable() };
const WeighedTopicBrief = z
  .strictObject({ ...briefShape, ...weighed, ...ideas })
  .superRefine(checkNumbers);
const WeighedAppBrief = z
  .strictObject({ ...briefShape, app: AppProfile, ...weighed, ...ideas })
  .superRefine(checkNumbers);

/** The output schema of a research run: without its ideas, a valid `ResearchBrief`. */
export function researchBriefFor(
  topic: TopicInput,
  /** `ResearchInput.weighs` */
  weighs = false,
):
  | typeof TopicResearchBrief
  | typeof AppResearchBrief
  | typeof WeighedTopicBrief
  | typeof WeighedAppBrief {
  if (topic.type === "app") return weighs ? WeighedAppBrief : AppResearchBrief;
  return weighs ? WeighedTopicBrief : TopicResearchBrief;
}

/**
 * V12-35, PRD FR-SC-6: a number the script works out itself, so that a viewer
 * can feel one they cannot picture. A script without any is as good.
 */
export const Sum = z.strictObject({
  /** As the script says it: "28,500 years". */
  number: z.string().trim().min(1).max(80),
  /** The calculation, in figures: "15,000,000,000 / 60 / 24 / 365". */
  how: z.string().trim().min(1).max(200),
  /** What it takes for granted, and the script says aloud: "at 60 miles an hour". */
  assumes: z.string().trim().min(1).max(200).nullable(),
});
export type Sum = z.infer<typeof Sum>;

/**
 * PRD FR-SC-1: 2–3 hooks, one chosen with its rationale (FR-PL-8). FR-SC-2:
 * the story it tells, the kind of each hook and the ending; none of the three
 * in a script from before V12-23.
 */
export const ScriptOutput = z
  .strictObject({
    hooks: z
      .array(
        z.strictObject({
          text: z.string().min(1).max(160),
          why: z.string().min(1),
          kind: z.enum(HOOK_KINDS).optional(),
        }),
      )
      .min(2)
      .max(3),
    chosenHook: z.number().int().min(0),
    rationale: z.string().min(1),
    /** The shape chosen for this subject, and why it fits better than the others. */
    story: z
      .strictObject({ shape: z.enum(STORY_SHAPES), why: z.string().min(1) })
      .optional(),
    ending: z.enum(ENDINGS).optional(),
    sections: z
      .array(
        z.strictObject({
          kind: z.enum(SECTION_KINDS),
          text: z.string().min(1),
          /** How to say each sentence, in order (FR-VO-10); none in a script from before V12-21. */
          moods: z.array(z.string().trim().min(1).max(80)).max(40).optional(),
          /** The pause after each sentence, in order (FR-VO-10). */
          pauses: z.array(Pause).max(40).optional(),
        }),
      )
      .min(1),
    /** What the script worked out itself (FR-SC-6); most need nothing. */
    sums: z.array(Sum).max(3).optional(),
  })
  .refine((s) => s.chosenHook < s.hooks.length, {
    message: "chosenHook must point to one of the hooks",
    path: ["chosenHook"],
  });
export type ScriptOutput = z.infer<typeof ScriptOutput>;

/**
 * Why a failure cannot fix itself (TRD §6): such a job is not tried again. A
 * fixed list and never free text, so events and messages may carry it (NFR-5).
 */
export const FailCause = z.enum(["app_folder", "bad_input", "worker_setup"]);
export type FailCause = z.infer<typeof FailCause>;

/** The end of a sentence: "The research failed: …". */
export const CAUSE_LABELS: Record<FailCause, string> = {
  app_folder: "the worker cannot read the folder of the app",
  bad_input: "the worker cannot use what the step was given",
  worker_setup: "the worker is missing a part it needs",
};

/** Why the last attempt of a step failed (TRD §4.2 fail reasons), or that the owner cancelled it (FR-PL-10); shown at the gate. */
export const StepFailure = z.strictObject({
  reason: z.enum([
    "usage_limit",
    "invalid_output",
    "timeout",
    "error",
    "cancelled",
  ]),
  detail: z.string().max(4000),
  cause: FailCause.optional(),
});
export type StepFailure = z.infer<typeof StepFailure>;

export const Step = z.strictObject({
  id: Id,
  videoId: Id,
  kind: StepKind,
  version: z.number().int().min(1),
  status: StepStatus,
  input: z.unknown(),
  output: z.unknown().nullable(),
  comment: z.string().nullable(),
  rationale: z.string().nullable(),
  stale: z.boolean(),
  failure: StepFailure.nullable(),
  createdAt: z.iso.datetime(),
});
export type Step = z.infer<typeof Step>;

/**
 * PRD FR-PL-3 gate actions. A regeneration needs something for the agent to
 * go by: a comment here, or open timecoded comments (FR-PL-9).
 */
export const GateAction = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("approve") }),
  z.strictObject({ action: z.literal("edit"), output: z.unknown() }),
  z.strictObject({
    action: z.literal("regenerate"),
    comment: z.string().trim(),
  }),
  z.strictObject({
    action: z.literal("reject"),
    reason: z.string().nullable(),
  }),
]);
export type GateAction = z.infer<typeof GateAction>;

/** PRD FR-PL-4: a video's own mode for one of its steps; `null` falls back to the channel default. */
export const StepModeUpdate = z.strictObject({ mode: Mode.nullable() });
export type StepModeUpdate = z.infer<typeof StepModeUpdate>;
