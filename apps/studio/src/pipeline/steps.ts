import {
  effectiveMode,
  ThumbnailInput,
  ThumbnailOutput,
  type StepKind,
} from "@media/schema";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { channel, settings, step, video } from "../db/schema.js";
import {
  stepsAfter,
  thumbnailFits,
  transition,
  usesTheSame,
} from "../domain/index.js";
import { RejectedError } from "../errors.js";
import {
  OldFormatError,
  thumbnailInput,
  voiceInput,
  type InputContext,
} from "./inputs.js";

/** A file that expires within this is not used again. */
export const KEPT_FILES_LAST_MS = 24 * 60 * 60 * 1000;

export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type StepRow = typeof step.$inferSelect;

/**
 * Locks a step's video, then the step. Every change of a step takes its locks
 * in this order, and writes to the queue last (TRD §6): two changes of one
 * video come one after the other, and never wait for each other.
 */
export async function findStep(
  tx: Tx,
  stepId: string,
): Promise<StepRow | undefined> {
  const itsVideo = tx
    .select({ id: step.videoId })
    .from(step)
    .where(eq(step.id, stepId));
  await tx
    .select({ id: video.id })
    .from(video)
    .where(inArray(video.id, itsVideo))
    .for("update");
  const [row] = await tx
    .select()
    .from(step)
    .where(eq(step.id, stepId))
    .for("update");
  return row;
}

/** The same, for a step that must be there. */
export async function lockStep(tx: Tx, stepId: string): Promise<StepRow> {
  const row = await findStep(tx, stepId);
  if (!row) throw new RejectedError(`unknown step ${stepId}`);
  return row;
}

/** FR-PL-4, from the settings row, the step's video and its channel. */
export async function modeFor(tx: Tx, row: StepRow) {
  const [s] = await tx
    .select({ globalAuto: settings.globalAuto })
    .from(settings);
  const [c] = await tx
    .select({
      modes: video.modes,
      startAt: video.startAt,
      status: video.status,
      defaultModes: channel.defaultModes,
    })
    .from(video)
    .innerJoin(channel, eq(channel.id, video.channelId))
    .where(eq(video.id, row.videoId));
  // V12-99: the owner asked for another thumbnail of a finished video, so they
  // choose it. The cover it has stays until then.
  if (row.kind === "thumbnail" && c?.status === "done") return "manual";
  return effectiveMode({
    globalAuto: s?.globalAuto ?? false,
    stepOverride: c?.modes[row.kind],
    channelDefault: c?.defaultModes[row.kind],
    finalOfSetHour: row.kind === "final" && !!c?.startAt,
  });
}

/** As text: the database may not know the kind yet, and refuses a value it does not know. */
const isKind = (kind: StepKind) => sql`${step.kind}::text = ${kind}`;

/**
 * FR-PL-6: the latest version of every step that needs this one goes stale
 * (unless it has not started). Whether it is made again or kept is decided once
 * all it needs is approved (`PipelineService.advance`).
 */
export async function markDownstreamStale(tx: Tx, row: StepRow): Promise<void> {
  for (const kind of stepsAfter(row.kind)) {
    const [latest] = await tx
      .select()
      .from(step)
      .where(and(eq(step.videoId, row.videoId), isKind(kind)))
      .orderBy(desc(step.version))
      .limit(1)
      .for("update");
    if (!latest) continue;
    if (await saysTheSame(tx, row, latest)) continue;
    if (await stillFits(tx, row, latest)) continue;
    const next = transition(latest.status, { type: "upstream_approved" });
    if (next.to !== latest.status)
      await tx
        .update(step)
        .set({ status: next.to, stale: true, keepable: !!next.keepable })
        .where(eq(step.id, latest.id));
  }
}

/**
 * FR-PL-6: a voice that is being spoken, or waits for the owner, is left alone
 * by a new version of the script that changes nothing it says. One that was
 * approved is compared when the video gets back to it.
 */
async function saysTheSame(
  tx: Tx,
  script: StepRow,
  voice: StepRow,
): Promise<boolean> {
  if (
    script.kind !== "script" ||
    voice.kind !== "voice" ||
    !["running", "paused_usage_limit", "waiting_owner"].includes(voice.status)
  )
    return false;
  const [now] = await tx.select().from(step).where(eq(step.id, script.id));
  const [v] = await tx.select().from(video).where(eq(video.id, script.videoId));
  const [c] = await tx
    .select()
    .from(channel)
    .where(eq(channel.id, v!.channelId));
  // Not the row given: it may be older than the output just written.
  if (now?.status !== "approved") return false;
  return usesTheSame(
    "voice",
    voice.input,
    voiceInput({
      video: v!,
      channel: c!,
      approved: { script: { version: now.version, output: now.output } },
    }),
  );
}

/**
 * FR-PL-6: the same for a thumbnail that waits for the owner: a new storyboard
 * that changes nothing its option uses leaves it at its gate. While it is being
 * made there is no option to compare yet.
 */
async function stillFits(
  tx: Tx,
  board: StepRow,
  thumbnail: StepRow,
): Promise<boolean> {
  if (
    board.kind !== "storyboard" ||
    thumbnail.kind !== "thumbnail" ||
    thumbnail.status !== "waiting_owner"
  )
    return false;
  const output = ThumbnailOutput.safeParse(thumbnail.output).data;
  const made = ThumbnailInput.safeParse(thumbnail.input).data;
  if (!output || !made) return false;
  const [now] = await tx
    .select({ video, channel })
    .from(video)
    .innerJoin(channel, eq(channel.id, video.channelId))
    .where(eq(video.id, board.videoId));
  const approved: InputContext["approved"] = {};
  for (const { kind, version, output } of await tx
    .select()
    .from(step)
    .where(
      and(
        eq(step.videoId, board.videoId),
        eq(step.status, "approved"),
        inArray(step.kind, ["research", "script", "storyboard"]),
      ),
    )
    .orderBy(asc(step.version)))
    approved[kind] = { version, output };
  try {
    return thumbnailFits(output, made, thumbnailInput({ ...now!, approved }));
  } catch (error) {
    // An older format cannot be compared.
    if (error instanceof OldFormatError) return false;
    throw error;
  }
}
