import { z } from "zod";
import { MouthCue, PresenterBeat } from "./avatar.js";
import { Language, SceneRef } from "./common.js";
import { LookName, Side } from "./looks.js";
import { SECTION_KINDS } from "./stories.js";
import type { Visual } from "./visuals.js";

/** Bumped on breaking changes; old storyboards keep validating (packages/schema AGENTS.md). */
export const STORYBOARD_SCHEMA_VERSION = 1 as const;

export const CaptionWord = z.strictObject({
  text: z.string().min(1),
  startMs: z.number().int().min(0),
  endMs: z.number().int().min(0),
  highlight: z.boolean(),
});
export type CaptionWord = z.infer<typeof CaptionWord>;

export const SceneUse = z.strictObject({
  id: z.string().min(1),
  scene: SceneRef,
  startMs: z.number().int().min(0),
  endMs: z.number().int().min(1),
  props: z.unknown(),
  /** The side of the video's look this scene is on (V12-25). */
  side: Side.optional(),
});
export type SceneUse = z.infer<typeof SceneUse>;

/** The structure of a storyboard (TRD §4.3), without the catalogue-dependent checks. */
export const StoryboardShape = z.strictObject({
  schemaVersion: z.literal(STORYBOARD_SCHEMA_VERSION),
  channelId: z.string().min(1),
  language: Language,
  width: z.literal(1080),
  height: z.literal(1920),
  fps: z.literal(30),
  audio: z.strictObject({
    assetId: z.string().min(1),
    durationMs: z.number().int().positive(),
  }),
  captions: z.strictObject({
    style: z.string().min(1),
    words: z.array(CaptionWord),
    /** When each script section starts, for the headline style's labels (V11-02g). */
    sections: z
      .array(
        z.strictObject({
          kind: z.enum(SECTION_KINDS),
          startMs: z.number().int().min(0),
        }),
      )
      .optional(),
  }),
  scenes: z.array(SceneUse).min(1),
  /** V12-25: the video's look; without one, the scenes take the brand kit's colours as they are. */
  look: LookName.optional(),
  /** Deaths and disasters: nothing shakes, slams or gets stamped. */
  sober: z.boolean().optional(),
  /** The take's lip-sync cues, for avatar scenes (V11-02b); without them the mouth follows the words. */
  mouthCues: z.array(MouthCue).optional(),
  /** V11-02f: the presenter's pose and expression from each scene's start; without them it stands still. */
  presenterBeats: z.array(PresenterBeat).optional(),
  music: z
    .strictObject({ item: z.string().min(1), gainDb: z.number().max(0) })
    .optional(),
});
export type Storyboard = z.infer<typeof StoryboardShape>;

/** What the invariants need to know about a scene (TRD §4.4 contract subset). */
export interface SceneBounds {
  minMs: number;
  maxMs: number;
  propsSchema: z.ZodType;
  /** "avatar": the scene draws the channel's avatar (FR-AV-2). */
  requires?: "avatar";
  /** It shows real things: a photo, a clip, a page (FR-SB-7). */
  real?: true;
  /** What it shows is the thing itself, without a picture: a terminal, a map (FR-SB-7). */
  itself?: true;
  /** Its `visual` is a small part of the frame: a small picture stays sharp there. */
  insets?: true;
  /** It moves by itself all the time, so it needs no word to change on (FR-SB-7). */
  moves?: true;
  /** Nothing is on screen until its first cue (FR-SB-7). */
  bare?: true;
  /** What valid props can still get wrong: told to the agent, never a reason not to play (FR-SB-7). */
  untrue?(props: unknown): string | undefined;
  /** What the viewer would not see on these pictures: told with a correction that runs anyway, never a reason for one (V12-44). */
  unclear?(props: unknown, visuals: readonly Visual[]): string | undefined;
}
export type SceneResolver = (ref: string) => SceneBounds | undefined;

/** Checks every TRD §4.3 invariant and returns human-readable issues (empty = valid). */
export function storyboardIssues(
  sb: Storyboard,
  resolve?: SceneResolver,
): { path: (string | number)[]; message: string }[] {
  const issues: { path: (string | number)[]; message: string }[] = [];
  let cursor = 0;
  sb.scenes.forEach((s, i) => {
    if (s.startMs !== cursor) {
      issues.push({
        path: ["scenes", i, "startMs"],
        message: `scene ${s.id} starts at ${s.startMs} ms, expected ${cursor} ms (scenes are contiguous from 0)`,
      });
    }
    if (s.endMs <= s.startMs) {
      issues.push({
        path: ["scenes", i, "endMs"],
        message: `scene ${s.id} ends before it starts`,
      });
    }
    cursor = s.endMs;
    if (!resolve) return;
    const def = resolve(s.scene);
    if (!def) {
      issues.push({
        path: ["scenes", i, "scene"],
        message: `scene ${s.id} uses ${s.scene}, which is not in the library`,
      });
      return;
    }
    const d = s.endMs - s.startMs;
    if (d < def.minMs || d > def.maxMs) {
      issues.push({
        path: ["scenes", i],
        message: `scene ${s.id} (${s.scene}) lasts ${d} ms, allowed ${def.minMs}–${def.maxMs} ms`,
      });
    }
    const props = def.propsSchema.safeParse(s.props);
    if (!props.success) {
      const detail = props.error.issues
        .map((x) => `${x.path.join(".") || "props"}: ${x.message}`)
        .join("; ");
      issues.push({
        path: ["scenes", i, "props"],
        message: `scene ${s.id} (${s.scene}) props are invalid: ${detail}`,
      });
    }
  });
  if (cursor !== sb.audio.durationMs) {
    issues.push({
      path: ["scenes"],
      message: `scenes end at ${cursor} ms, expected audio.durationMs ${sb.audio.durationMs} ms`,
    });
  }
  let previousEnd = 0;
  sb.captions.words.forEach((w, i) => {
    if (w.endMs < w.startMs || w.startMs < previousEnd) {
      issues.push({
        path: ["captions", "words", i],
        message: `caption word ${i} ("${w.text}") is not monotonic`,
      });
    }
    if (w.endMs > sb.audio.durationMs) {
      issues.push({
        path: ["captions", "words", i],
        message: `caption word ${i} ("${w.text}") ends after the audio`,
      });
    }
    previousEnd = w.endMs;
  });
  return issues;
}

/** Full Storyboard schema; pass the library resolver to also check scenes, bounds and props. */
export function storyboardSchema(resolve?: SceneResolver) {
  return StoryboardShape.superRefine((sb, ctx) => {
    for (const issue of storyboardIssues(sb, resolve))
      ctx.addIssue({ code: "custom", ...issue });
  });
}

/** Structure plus timing invariants; scene existence, bounds and props need a resolver. */
export const Storyboard = storyboardSchema();
