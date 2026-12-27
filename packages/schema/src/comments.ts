import { z } from "zod";
import { Id, SceneRef, StepKind } from "./common.js";
import { isDrawing, type DrawingRequest } from "./drawing.js";
import { StoryboardOutput } from "./plan.js";
import { PreviewOutput } from "./preview.js";
import { PublishPackOutput } from "./publish.js";
import { ResearchBrief } from "./steps.js";
import { agentIdeas, ThumbnailOutput } from "./thumbnail.js";
import type { Storyboard } from "./storyboard.js";
import type { VisualIdea } from "./visuals.js";

// PRD FR-PL-9: comments the owner leaves on the preview, each at a time of
// the video. The ones still open go to the agent with the next revision.

export const COMMENT_MAX_LENGTH = 2_000;
const CONTEXT_MAX_LENGTH = 400;
const CommentText = z.string().trim().min(1, "a comment needs a text");

/** What was on screen and being said at the comment's time, as the owner saw it. */
export const CommentContext = z.strictObject({
  scene: SceneRef.nullable(),
  words: z.string().max(CONTEXT_MAX_LENGTH),
});
export type CommentContext = z.infer<typeof CommentContext>;

export const VideoComment = z.strictObject({
  id: Id,
  /** The version it was left on: the preview or the final. */
  kind: StepKind,
  version: z.number().int().min(1),
  atMs: z.number().int().min(0),
  text: z.string().min(1),
  context: CommentContext,
  resolved: z.boolean(),
  createdAt: z.iso.datetime(),
});
export type VideoComment = z.infer<typeof VideoComment>;

/** `POST /api/steps/:id/comments`, on a preview or a final. */
export const CommentCreate = z.strictObject({
  atMs: z.number().int().min(0).max(3_600_000),
  text: CommentText.max(COMMENT_MAX_LENGTH),
  context: CommentContext,
});
export type CommentCreate = z.infer<typeof CommentCreate>;

/** `PATCH /api/comments/:id` */
export const CommentUpdate = z
  .strictObject({
    text: CommentText.max(COMMENT_MAX_LENGTH).optional(),
    resolved: z.boolean().optional(),
  })
  .refine((u) => u.text !== undefined || u.resolved !== undefined, {
    message: "nothing to change",
  });
export type CommentUpdate = z.infer<typeof CommentUpdate>;

const COMMENTABLE: readonly StepKind[] = ["preview", "final"];
/** Comments are left where the video plays with its picture. */
export const isCommentable = (kind: StepKind): boolean =>
  COMMENTABLE.includes(kind);

const READERS: readonly StepKind[] = [
  "research",
  "script",
  "storyboard",
  "preview",
];
/**
 * The steps whose agent gets the open comments: those that decide what the
 * video says, shows and sounds like. The voice and the render have no agent, and the
 * publish pack and the thumbnail are about the video, they do not change it.
 */
export const readsComments = (kind: StepKind): boolean =>
  READERS.includes(kind);

/**
 * The steps an agent makes: it reads what the owner asks for when one is made
 * again (FR-PL-3). The voice and the render have no agent to read it.
 */
export const hasAgent = (kind: StepKind): boolean =>
  kind === "publish_pack" || kind === "thumbnail" || readsComments(kind);

/** `0:07.4` */
export function timecode(ms: number): string {
  const tenths = Math.floor(ms / 100);
  const s = Math.floor(tenths / 10);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}.${tenths % 10}`;
}

/** How far around a comment its words are heard. */
const CONTEXT_MS = 1_500;

/** What the composed video shows and says around `atMs`; empty without one. */
export function commentContext(
  storyboard: Storyboard | undefined,
  atMs: number,
): CommentContext {
  if (!storyboard) return { scene: null, words: "" };
  return {
    scene: storyboard.scenes.findLast((s) => s.startMs <= atMs)?.scene ?? null,
    words: storyboard.captions.words
      .filter(
        (w) => w.endMs >= atMs - CONTEXT_MS && w.startMs <= atMs + CONTEXT_MS,
      )
      .map((w) => w.text)
      .join(" ")
      .slice(0, CONTEXT_MAX_LENGTH),
  };
}

/**
 * A step's output as its agent wrote it, to be changed in a revision
 * (FR-PL-3): without the files the worker made from it, which the agent cannot
 * name. Undefined for a step with no agent, or an output that is not one.
 */
export function agentAnswer(kind: StepKind, output: unknown): unknown {
  switch (kind) {
    case "research": {
      const brief = ResearchBrief.safeParse(output).data;
      if (!brief) return undefined;
      const { visuals = [], ...rest } = brief;
      return {
        ...rest,
        leftOut: undefined,
        visualIdeas: visuals.map((v): VisualIdea => ({
          kind: v.kind,
          shows: v.shows,
          url: v.kind === "logo" ? null : v.source,
          quote: v.quote ?? null,
        })),
      };
    }
    case "script":
      return output ?? undefined;
    case "storyboard": {
      const board = StoryboardOutput.safeParse(output).data;
      if (!board) return output ?? undefined;
      const { scenes, ...plan } = board.plan;
      return {
        ...board,
        plan: {
          ...plan,
          // What each drawing was to show, not the picture: the worker has it, and keeps it when nothing in it changed (V12-52).
          scenes: scenes.map((s) => {
            if (!isDrawing(s.scene)) return s;
            const { brief, instead } = s.props as DrawingRequest;
            return { ...s, props: { brief, instead } };
          }),
        },
      };
    }
    case "preview": {
      const sounds = PreviewOutput.safeParse(output).data?.sounds;
      // The small movement sounds are the worker's, not the agent's.
      return sounds
        ?.filter((s) => s.by === "moment")
        .map((s) => ({
          atSeconds: s.atMs / 1000,
          hear: s.hear,
          plays:
            s.chosen === null
              ? "silenced by the owner"
              : s.choices[s.chosen]!.title,
        }));
    }
    case "thumbnail": {
      const made = ThumbnailOutput.safeParse(output).data;
      return made && agentIdeas(made);
    }
    case "publish_pack": {
      const pack = PublishPackOutput.safeParse(output).data;
      return (
        pack && {
          coverTitle: pack.coverTitle,
          posts: pack.posts,
          hashtags: pack.hashtags,
        }
      );
    }
    default:
      return undefined;
  }
}

type LeftComment = Pick<VideoComment, "atMs" | "text" | "context">;

/** A timecoded comment as an agent reads it: when, what was shown and said there, and its text. */
export function commentLine(c: LeftComment): string {
  const where = [
    c.context.scene && `scene ${c.context.scene}`,
    c.context.words && `the voice says "${c.context.words}"`,
  ].filter(Boolean);
  return `- At ${timecode(c.atMs)}${where.length > 0 ? ` (${where.join("; ")})` : ""}: ${c.text.replace(/\s*\n\s*/g, " ")}`;
}

const TIMECODED =
  "The owner watched the video made from the previous version and left these comments. Each has its time in that video, and what was shown and said there. Follow every comment that concerns what you write; leave the others to the other steps.";
const PREVIOUS = "Your previous version (JSON).";
/** The earlier answer in what `revisionComment` wrote; undefined when it was given none. */
export function previousIn(comment: string | null): string | undefined {
  const at = comment?.lastIndexOf(`\n${PREVIOUS}`) ?? -1;
  return at < 0 ? undefined : comment!.slice(at);
}

/** Reads the scene-comment block and previous storyboard already sent by Studio. */
export function storyboardRevision(
  comment: string | null,
): StoryboardOutput | undefined {
  const previous = previousIn(comment);
  if (!previous) return undefined;
  const lines = comment!.slice(0, -previous.length).split("\n");
  const timed = lines.lastIndexOf(TIMECODED);
  if (
    timed < 0 ||
    !lines
      .slice(timed + 1)
      .some((line) => /^- At [0-9:.]+ \(scene [^;)]+[;)]/.test(line))
  )
    return undefined;
  try {
    return StoryboardOutput.safeParse(
      JSON.parse(previous.slice(previous.indexOf("\n", 1) + 1)),
    ).data;
  } catch {
    return undefined;
  }
}

/**
 * What the agent reads as the owner's comment on a revision (FR-PL-3,
 * FR-PL-9). An agent sees neither the video nor its earlier answer, so each
 * timecoded comment says what was on screen and being said there, and
 * `previous` is the answer to change. Null when there is nothing to say.
 */
export function revisionComment({
  comment,
  open,
  previous,
}: {
  comment: string | null;
  open: readonly LeftComment[];
  /** The output being revised; left out when it no longer fits its input. */
  previous?: unknown;
}): string | null {
  if (!comment && open.length === 0) return null;
  const lines = comment ? [comment] : [];
  if (open.length > 0) {
    if (comment) lines.push("");
    lines.push(TIMECODED);
    lines.push(...[...open].sort((a, b) => a.atMs - b.atMs).map(commentLine));
  }
  if (previous !== undefined && previous !== null)
    lines.push(
      "",
      `${PREVIOUS} Change only what the owner asks for, and what that makes necessary; keep everything else word for word:`,
      JSON.stringify(previous, null, 2),
    );
  return lines.join("\n");
}
