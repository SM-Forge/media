import { z } from "zod";
import { Expression, PresenterPose } from "./avatar.js";
import { AgentId, Id, Language, SceneRef } from "./common.js";
import { ScriptOutput } from "./steps.js";
import { STORYBOARD_SCHEMA_VERSION, type SceneResolver } from "./storyboard.js";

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
  > & { avatar?: boolean; presenter?: boolean },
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
  const scene = input.presenter
    ? planned.extend({
        presenter: z.strictObject({
          pose: PresenterPose,
          expression: Expression,
        }),
      })
    : planned.omit({ presenter: true });
  return StoryboardOutput.extend({
    plan: StoryboardPlan.omit({ music: true }).extend({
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
