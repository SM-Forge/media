import { z } from "zod";
import { Expression, PresenterPose } from "./avatar.js";
import { AgentId, Id, Language, SceneRef } from "./common.js";
import {
  findCue,
  propsHave,
  propsNamed,
  shownBy,
  spokenWords,
} from "./cues.js";
import { DrawingRequest, isDrawing, MAX_DRAWINGS } from "./drawing.js";
import { BrandKit } from "./channel.js";
import { LookName, MAX_SAME_SIDE, Side } from "./looks.js";
import { ScriptOutput } from "./steps.js";
import { STORYBOARD_SCHEMA_VERSION, type SceneResolver } from "./storyboard.js";
import { Visual } from "./visuals.js";

// ADR-M10: the storyboard step runs before the voice exists, so it plans
// scenes against the script's sections with estimated durations. The §4.3
// Storyboard (audio, captions, exact times) is composed from this plan and
// the voice's word timings at preview and final render.

/** One scene of the plan: which script section it illustrates, for about how long. */
export const PlannedScene = z.strictObject({
  id: z.string().min(1),
  scene: SceneRef,
  /** Index of the script section this scene is shown during. */
  section: z.number().int().min(0),
  /** Estimated duration; the voice timings set the real one. */
  durationMs: z.number().int().positive(),
  props: z.unknown(),
  /**
   * V12-25: the spoken word the scene starts on (see `findCue`). Without it,
   * the scene shares its section's time by its planned length.
   */
  from: z.string().min(1).max(60).optional(),
  /** The side of the plan's look; only with a look. */
  side: Side.optional(),
  /**
   * V11-02f: what the presenter does during the scene, when it is on screen
   * for the whole video; left out otherwise.
   */
  presenter: z
    .strictObject({ pose: PresenterPose, expression: Expression })
    .optional(),
});
export type PlannedScene = z.infer<typeof PlannedScene>;

/** PRD FR-SB-2: no scene fits, so the closest one is used and a new scene is asked for. */
export const SceneRequest = z.strictObject({
  description: z.string().min(10),
  closestScene: SceneRef,
  section: z.number().int().min(0),
});
export type SceneRequest = z.infer<typeof SceneRequest>;

export const StoryboardPlan = z.strictObject({
  schemaVersion: z.literal(STORYBOARD_SCHEMA_VERSION),
  channelId: Id,
  language: Language,
  captions: z.strictObject({ style: z.string().min(1) }),
  scenes: z.array(PlannedScene).min(1),
  /** V12-25: how the whole video looks; plans from before have none. */
  look: LookName.optional(),
  sober: z.boolean().optional(),
  music: z
    .strictObject({ item: z.string().min(1), gainDb: z.number().max(0) })
    .optional(),
});
export type StoryboardPlan = z.infer<typeof StoryboardPlan>;

/** What the storyboard job gets (TRD §7): the approved script, the channel's style and caption style. */
export const StoryboardInput = z.strictObject({
  channelId: Id,
  language: Language,
  script: ScriptOutput,
  styleMd: z.string(),
  captionStyle: z.string().min(1),
  agentOrder: z.array(AgentId).min(1),
  comment: z.string().min(1).nullable(),
  /** The channel has an avatar: avatar scenes are offered (FR-AV-2, V11-02c). */
  avatar: z.boolean().default(false),
  /** The avatar is on screen for the whole video (V11-02e): no avatar scenes then. */
  presenter: z.boolean().default(false),
  /** The research's pictures, clips and pages: the only ones a scene may show (V12-25). */
  visuals: z.array(Visual).default([]),
  /** The research's facts, so that a drawing is true (V12-27, FR-SB-6). */
  facts: z.array(z.string()).default([]),
  /** The channel's colours and fonts, for the pictures an agent checks its drawing on. */
  brandKit: BrandKit.optional(),
});
export type StoryboardInput = z.infer<typeof StoryboardInput>;

export interface PlanIssue {
  path: (string | number)[];
  message: string;
}

/**
 * The rules a plan must meet (PRD FR-SB-1, FR-SB-2, TRD §4.3): it belongs to
 * the channel, in its language and caption style; its scenes follow the
 * script's sections in order, covering each; ids are unique; and, with a
 * resolver, every scene exists in the library, lasts within its bounds and
 * gets valid props. A scene request's closest scene must be used in its
 * section.
 */
export function planIssues(
  output: { plan: StoryboardPlan; sceneRequests: SceneRequest[] },
  input: Pick<
    StoryboardInput,
    "channelId" | "language" | "script" | "captionStyle"
  > & {
    avatar?: boolean;
    presenter?: boolean;
    visuals?: readonly Visual[];
  },
  resolve?: SceneResolver,
): PlanIssue[] {
  const { plan, sceneRequests } = output;
  const issues: PlanIssue[] = [];
  const sections = input.script.sections.length;
  if (plan.channelId !== input.channelId)
    issues.push({
      path: ["plan", "channelId"],
      message: "the plan belongs to another channel",
    });
  if (plan.language !== input.language)
    issues.push({
      path: ["plan", "language"],
      message: `the plan is in ${plan.language}; the channel writes ${input.language}`,
    });
  if (plan.captions.style !== input.captionStyle)
    issues.push({
      path: ["plan", "captions", "style"],
      message: `the caption style is the channel's: ${input.captionStyle}`,
    });

  const ids = new Set<string>();
  let previous = 0;
  const covered = new Set<number>();
  plan.scenes.forEach((s, i) => {
    const at = ["plan", "scenes", i];
    if (ids.has(s.id))
      issues.push({
        path: [...at, "id"],
        message: `the scene id ${s.id} is used twice`,
      });
    ids.add(s.id);
    if (s.section >= sections)
      issues.push({
        path: [...at, "section"],
        message: `scene ${s.id} points to section ${s.section}; the script has ${sections}`,
      });
    else if (s.section < previous)
      issues.push({
        path: [...at, "section"],
        message: `scene ${s.id} goes back to section ${s.section}: scenes follow the script in order`,
      });
    previous = Math.max(previous, s.section);
    covered.add(s.section);
    if (input.presenter && !s.presenter)
      issues.push({
        path: [...at, "presenter"],
        message: `scene ${s.id} needs the presenter's pose and expression: the presenter is on screen for the whole video`,
      });
    else if (!input.presenter && s.presenter)
      issues.push({
        path: [...at, "presenter"],
        message: `scene ${s.id} has a presenter pose, but no presenter is on screen: leave out presenter`,
      });
    if (!resolve) return;
    const def = resolve(s.scene);
    if (!def) {
      issues.push({
        path: [...at, "scene"],
        message: `scene ${s.id} uses ${s.scene}, which is not in the library`,
      });
      return;
    }
    if (def.requires === "avatar" && !input.avatar)
      issues.push({
        path: [...at, "scene"],
        message: `scene ${s.id} uses ${s.scene}, an avatar scene; the channel has no avatar`,
      });
    else if (def.requires === "avatar" && input.presenter)
      issues.push({
        path: [...at, "scene"],
        message: `scene ${s.id} uses ${s.scene}, an avatar scene; the presenter is already on screen for the whole video`,
      });
    if (s.durationMs < def.minMs || s.durationMs > def.maxMs)
      issues.push({
        path: [...at, "durationMs"],
        message: `scene ${s.id} (${s.scene}) lasts ${s.durationMs} ms, allowed ${def.minMs}–${def.maxMs} ms`,
      });
    const props = def.propsSchema.safeParse(s.props);
    if (!props.success)
      issues.push({
        path: [...at, "props"],
        message: `scene ${s.id} (${s.scene}) props are invalid: ${props.error.issues
          .map((x) => `${x.path.join(".") || "props"}: ${x.message}`)
          .join("; ")}`,
      });
  });
  issues.push(
    ...timingIssues(plan, input.script),
    ...lookIssues(plan),
    ...drawingIssues(plan, resolve),
  );
  plan.scenes.forEach((s, i) => {
    for (const id of shownBy(s.props))
      if (!input.visuals?.some((v) => v.assetId === id))
        issues.push({
          path: ["plan", "scenes", i, "props"],
          message: `scene ${s.id} shows ${id}, which is not one of the research's visuals`,
        });
  });
  for (let section = 0; section < sections; section += 1)
    if (!covered.has(section))
      issues.push({
        path: ["plan", "scenes"],
        message: `no scene covers section ${section} (${input.script.sections[section]!.kind})`,
      });

  sceneRequests.forEach((r, i) => {
    const used = plan.scenes.some(
      (s) => s.section === r.section && s.scene === r.closestScene,
    );
    if (!used)
      issues.push({
        path: ["sceneRequests", i],
        message: `the request's closest scene ${r.closestScene} must be used in section ${r.section}`,
      });
  });
  return issues;
}

/**
 * V12-25: where each scene starts among its section's words, when it says so
 * (`from`): null for a scene that does not, -1 when the word is not there or
 * comes before the scene ahead of it.
 */
export function sceneWordStarts(
  scenes: readonly Pick<PlannedScene, "section" | "from">[],
  script: ScriptOutput,
): (number | null)[] {
  let section = -1;
  let next = 0;
  return scenes.map((s) => {
    if (s.section !== section) next = 0;
    section = s.section;
    if (s.from === undefined) return null;
    const words = spokenWords(script.sections[s.section]?.text ?? "");
    const at = findCue(words.slice(next), s.from);
    if (at < 0) return -1;
    next += at + 1;
    return next - 1;
  });
}

/** The words spoken while a scene is on screen, as far as the plan says. */
export function wordsDuring(
  plan: Pick<StoryboardPlan, "scenes">,
  script: ScriptOutput,
  scene: number,
): string[] {
  const starts = sceneWordStarts(plan.scenes, script);
  const { section } = plan.scenes[scene]!;
  const until = plan.scenes.findIndex(
    (n, k) => k > scene && n.section === section && (starts[k] ?? -1) >= 0,
  );
  return spokenWords(script.sections[section]?.text ?? "").slice(
    Math.max(0, starts[scene] ?? 0),
    until < 0 ? undefined : starts[until]!,
  );
}

/** V12-27: few drawings, each with a scene of the library that can take its place (FR-SB-6). */
function drawingIssues(
  plan: StoryboardPlan,
  resolve?: SceneResolver,
): PlanIssue[] {
  const drawings = plan.scenes.flatMap((s, i) =>
    isDrawing(s.scene) ? [{ s, at: ["plan", "scenes", i, "props"] }] : [],
  );
  const issues: PlanIssue[] =
    drawings.length > MAX_DRAWINGS
      ? [
          {
            path: ["plan", "scenes"],
            message: `${drawings.length} drawings: a video has at most ${MAX_DRAWINGS}`,
          },
        ]
      : [];
  if (resolve)
    for (const { s, at } of drawings) {
      const props = s.props as Partial<DrawingRequest> & { drawing?: unknown };
      const asked = DrawingRequest.safeParse({
        brief: props.brief,
        instead: props.instead,
      }).data;
      if (!asked) continue; // its props are already named as wrong
      const { instead } = asked;
      if (!instead) {
        if (!props.drawing)
          issues.push({
            path: [...at, "instead"],
            message: `scene ${s.id}: name the scene that is shown if the drawing fails`,
          });
        continue;
      }
      const def = resolve(instead.scene);
      const wrong =
        !def || isDrawing(instead.scene) || def.requires
          ? "is not a scene that can take its place"
          : def.propsSchema.safeParse(instead.props).success
            ? s.durationMs < def.minMs || s.durationMs > def.maxMs
              ? `cannot last ${s.durationMs} ms (${def.minMs}–${def.maxMs} ms)`
              : undefined
            : "has props that are not valid";
      if (wrong)
        issues.push({
          path: [...at, "instead"],
          message: `scene ${s.id}: ${instead.scene}, shown if the drawing fails, ${wrong}`,
        });
    }
  return issues;
}

/** The words a scene waits for are spoken while it is on screen. */
function timingIssues(plan: StoryboardPlan, script: ScriptOutput): PlanIssue[] {
  const starts = sceneWordStarts(plan.scenes, script);
  return plan.scenes.flatMap((s, i) => {
    const text = script.sections[s.section]?.text;
    if (text === undefined) return [];
    const at = ["plan", "scenes", i];
    const from = starts[i]!;
    if (from === -1)
      return [
        {
          path: [...at, "from"],
          message: `scene ${s.id} starts on "${s.from}", which is not spoken in section ${s.section} after the scene before it: use the script's exact words`,
        },
      ];
    const words = wordsDuring(plan, script, i);
    return propsNamed(s.props, "on")
      .filter((cue) => findCue(words, cue) < 0)
      .map((cue) => ({
        path: [...at, "props"],
        message: `scene ${s.id} waits for "${cue}", which is not spoken while it is on screen ("${words.join(" ")}"): use the script's exact words`,
      }));
  });
}

/** A look needs a side for every scene, changes sides, and stays sober when asked. */
function lookIssues(plan: StoryboardPlan): PlanIssue[] {
  const issues: PlanIssue[] = [];
  let same = 0;
  plan.scenes.forEach((s, i) => {
    const at = ["plan", "scenes", i];
    if (plan.look && !s.side)
      issues.push({
        path: [...at, "side"],
        message: `scene ${s.id} needs a side, dark or light: the video has a look`,
      });
    else if (!plan.look && s.side)
      issues.push({
        path: [...at, "side"],
        message: `scene ${s.id} has a side, but the video has no look`,
      });
    same = s.side && s.side === plan.scenes[i - 1]?.side ? same + 1 : 1;
    if (s.side && same === MAX_SAME_SIDE + 1)
      issues.push({
        path: [...at, "side"],
        message: `more than ${MAX_SAME_SIDE} scenes in a row are ${s.side}: change sides`,
      });
    if (plan.sober && propsHave(s.props, "stamp"))
      issues.push({
        path: [...at, "props"],
        message: `scene ${s.id} has a stamp; a sober video has none`,
      });
  });
  return issues;
}

/** PRD FR-SB-1/2: the plan, the requests for missing scenes, and why (FR-PL-8). */
export const StoryboardOutput = z.strictObject({
  rationale: z.string().min(1),
  plan: StoryboardPlan,
  sceneRequests: z.array(SceneRequest),
});
export type StoryboardOutput = z.infer<typeof StoryboardOutput>;

/**
 * What the storyboard agent answers. The CLIs' strict structured-output mode
 * makes every property required (`cliJsonSchema`), so an optional field there
 * is one the agent must fill. This schema keeps only the fields it should:
 * the presenter's pose and expression on every scene when the presenter is on
 * screen, and none otherwise; no music, which the prompt leaves out. The
 * answer is a StoryboardOutput, and passes `storyboardOutputFor` too.
 *
 * `sceneProps`: the props JSON Schema of each scene the agent may use. Codex
 * refuses a schema with a field of no type, which `props` is without them. A
 * scene with another scene's props is caught by the plan rules, which say so.
 */
export function storyboardAgentOutputFor(
  input: StoryboardInput,
  resolve?: SceneResolver,
  sceneProps: readonly unknown[] = [],
) {
  const planned =
    sceneProps.length === 0
      ? PlannedScene
      : PlannedScene.extend({ props: z.unknown().meta({ anyOf: sceneProps }) });
  // V12-25: word starts, looks and sides are offered to the agent with the
  // scenes that need them (quality pass, step 4, part d).
  const today = planned.omit({ from: true, side: true });
  const scene = input.presenter
    ? today.extend({
        presenter: z.strictObject({
          pose: PresenterPose,
          expression: Expression,
        }),
      })
    : today.omit({ presenter: true });
  return StoryboardOutput.extend({
    plan: StoryboardPlan.omit({ music: true, look: true, sober: true }).extend({
      scenes: z.array(scene).min(1),
    }),
  }).superRefine((output, ctx) => {
    for (const issue of planIssues(output, input, resolve))
      ctx.addIssue({ code: "custom", ...issue });
  });
}

/** The storyboard schema for this input: the shape plus every plan rule (scene checks need the resolver). */
export function storyboardOutputFor(
  input: StoryboardInput,
  resolve?: SceneResolver,
) {
  return StoryboardOutput.superRefine((output, ctx) => {
    for (const issue of planIssues(output, input, resolve))
      ctx.addIssue({ code: "custom", ...issue });
  });
}
