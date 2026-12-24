import { z } from "zod";
import { Id, SceneRef, StepKind } from "./common.js";
import type { Storyboard } from "./storyboard.js";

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

const READERS: readonly StepKind[] = ["research", "script", "storyboard"];
/**
 * The steps whose agent gets the open comments: those that decide what the
 * video says and shows. The voice and the render have no agent, and the
 * publish pack writes about the video, it does not change it.
 */
export const readsComments = (kind: StepKind): boolean =>
  READERS.includes(kind);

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
 * What the agent reads as the owner's comment on a revision (FR-PL-9). An
 * agent sees neither the video nor its earlier answer, so each comment says
 * what was on screen and being said there, and `previous` is the answer to
 * change. Null when there is nothing to say.
 */
export function revisionComment({
  comment,
  open,
  previous,
}: {
  comment: string | null;
  open: readonly Pick<VideoComment, "atMs" | "text" | "context">[];
  /** The output being revised; left out when it no longer fits its input. */
  previous?: unknown;
}): string | null {
  if (open.length === 0) return comment;
  const lines = comment ? [comment, ""] : [];
  lines.push(
    "The owner watched the video made from the previous version and left these comments. Each has its time in that video, and what was shown and said there. Follow every comment that concerns what you write; leave the others to the other steps.",
  );
  for (const c of [...open].sort((a, b) => a.atMs - b.atMs)) {
    const where = [
      c.context.scene && `scene ${c.context.scene}`,
      c.context.words && `the voice says "${c.context.words}"`,
    ].filter(Boolean);
    lines.push(
      `- At ${timecode(c.atMs)}${where.length > 0 ? ` (${where.join("; ")})` : ""}: ${c.text.replace(/\s*\n\s*/g, " ")}`,
    );
  }
  if (previous !== undefined && previous !== null)
    lines.push(
      "",
      "Your previous version (JSON). Keep what no comment asks to change:",
      JSON.stringify(previous, null, 2),
    );
  return lines.join("\n");
}
