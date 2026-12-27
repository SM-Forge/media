import { z } from "zod";
import { AGENT_IDS, type AgentId } from "./common.js";
import { THUMBNAIL_STEP } from "./thumbnail-switch.js";

const ALL_AGENT_WORK = [
  "research",
  "script",
  "storyboard",
  "drawing",
  "sounds",
  "thumbnail",
  "publish_pack",
  "trend_scan",
  "style",
] as const;
export type AgentWork = (typeof ALL_AGENT_WORK)[number];

/** The kinds of work an agent does, as the owner sets them (PRD FR-PL-11). */
export const AGENT_WORK: readonly AgentWork[] = ALL_AGENT_WORK.filter(
  (work) => THUMBNAIL_STEP || work !== "thumbnail",
);

/**
 * The models offered, the most capable first. Only those that the
 * subscriptions include: another would need paid credits (ADR-0001).
 */
export const AGENT_MODELS = {
  "claude-cli": [
    { id: "claude-opus-5-6", name: "Opus 5.6" },
    { id: "claude-sonnet-5-6", name: "Sonnet 5.6" },
    { id: "claude-haiku-5-5", name: "Haiku 5.5" },
  ],
  "codex-cli": [
    { id: "gpt-6.3-astra", name: "GPT-6.3 Astra" },
    { id: "gpt-6.2-sol", name: "GPT-6.2 Sol" },
    { id: "gpt-6-luna", name: "GPT-6 Luna" },
  ],
} as const satisfies Record<AgentId, readonly { id: string; name: string }[]>;

/** How hard the agent thinks: the levels both CLIs know. */
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

const choiceOf = <A extends AgentId>(agent: A) =>
  z.strictObject({
    model: z.enum(
      AGENT_MODELS[agent].map(
        (m) => m.id,
      ) as (typeof AGENT_MODELS)[A][number]["id"][],
    ),
    effort: z.enum(EFFORTS),
  });

/** Who does one kind of work: for each agent, its model and its effort. */
export const WorkChoice = z.strictObject({
  "claude-cli": choiceOf("claude-cli"),
  "codex-cli": choiceOf("codex-cli"),
});
export type WorkChoice = z.infer<typeof WorkChoice>;
export type AgentChoice = WorkChoice[AgentId];

export const AgentChoices = z.record(z.enum(AGENT_WORK), WorkChoice);
export type AgentChoices = z.infer<typeof AgentChoices>;

const best = (effort: Effort): WorkChoice => ({
  "claude-cli": { model: "claude-opus-5-6", effort },
  "codex-cli": { model: "gpt-6.3-astra", effort },
});
const steady: WorkChoice = {
  "claude-cli": { model: "claude-sonnet-5-6", effort: "medium" },
  "codex-cli": { model: "gpt-6.2-sol", effort: "medium" },
};
const quick: WorkChoice = {
  "claude-cli": { model: "claude-haiku-5-5", effort: "low" },
  "codex-cli": { model: "gpt-6-luna", effort: "low" },
};

/**
 * What the owner approved on 2026-12-26 (V12-37). The story and the plan
 * decide whether a video is good and cost little; the drawings are most of
 * what an agent writes; the choices among a few candidates are small.
 */
const RECOMMENDED: Record<AgentWork, WorkChoice> = {
  research: steady,
  script: best("high"),
  storyboard: best("high"),
  drawing: best("medium"),
  sounds: quick,
  // V12-99: the idea counts, and the agent looks at its own images.
  thumbnail: best("medium"),
  publish_pack: steady,
  trend_scan: quick,
  style: best("high"),
};
export const DEFAULT_AGENT_CHOICES = Object.fromEntries(
  AGENT_WORK.map((work) => [work, RECOMMENDED[work]]),
) as AgentChoices;

/** The choices of another version: without the work this one does not know, and with the recommended choice for work only this one knows. */
export function knownChoices(sent: unknown): unknown {
  if (typeof sent !== "object" || sent === null) return sent;
  const known = Object.entries(sent).filter(([work]) =>
    (AGENT_WORK as readonly string[]).includes(work),
  );
  return { ...DEFAULT_AGENT_CHOICES, ...Object.fromEntries(known) };
}

const same = (a: AgentChoice, b: AgentChoice) =>
  a.model === b.model && a.effort === b.effort;

/** What the owner changed; the rest follows the recommended choices, also when those change. */
export type ChangedChoices = Partial<Record<AgentWork, Partial<WorkChoice>>>;

export function changedChoices(choices: AgentChoices): ChangedChoices {
  const changed: ChangedChoices = {};
  for (const work of AGENT_WORK)
    for (const agent of AGENT_IDS)
      if (!same(choices[work][agent], DEFAULT_AGENT_CHOICES[work][agent]))
        changed[work] = { ...changed[work], [agent]: choices[work][agent] };
  return changed;
}

/** All the choices, from what is stored. A model that is offered no more gives way to the recommended one. */
export function agentChoices(stored: unknown): AgentChoices {
  const kept = (stored ?? {}) as Record<string, Record<string, unknown>>;
  const of = <A extends AgentId>(work: AgentWork, agent: A) =>
    (WorkChoice.shape[agent].safeParse(kept[work]?.[agent]).data ??
      DEFAULT_AGENT_CHOICES[work][agent]) as WorkChoice[A];
  return Object.fromEntries(
    AGENT_WORK.map((work): [AgentWork, WorkChoice] => [
      work,
      {
        "claude-cli": of(work, "claude-cli"),
        "codex-cli": of(work, "codex-cli"),
      },
    ]),
  ) as AgentChoices;
}
