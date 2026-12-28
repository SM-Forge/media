import {
  autopilotSettings,
  FILM_BREAKS,
  filmFaults,
  isBroken,
  REPAIRS_PER_VIDEO,
  sourceDoubt,
  stepsBefore,
  type CheckedFilm,
  type FilmBreak,
  type ResearchBrief,
} from "@media/schema";
import { and, eq, gt, inArray, max } from "drizzle-orm";
import { recordEvent } from "../activity/events.js";
import type { Db } from "../db/client.js";
import {
  autopilotDecision,
  autopilotStart,
  event,
  step,
  video,
} from "../db/schema.js";
import type { StepRow, Tx } from "../pipeline/steps.js";
import { logDecision } from "./log.js";
import { videoFailed, type PausedChannel } from "./outcomes.js";
import { lockAutopilot } from "./settings.js";

// The checks that act (PRD FR-AP-3, FR-RD-4, ADR-M26). `judge` decides what
// follows when a step has its result; the repair itself is `repairs.ts`.
// The caller holds the video, and so this video's row of `autopilot_start`.

/**
 * `repair`: a fault is to be repaired, as soon as nothing holds the Autopilot
 * back. `asked`: the owner decides. `left_out`: it does not go out unless the
 * owner says yes after all.
 */
export type CheckState = NonNullable<
  (typeof autopilotStart.$inferSelect)["checkState"]
>;

/** Of a video the Autopilot began: what its checks wait for, and whether it was repaired. */
export interface VideoCheck {
  state: CheckState | null;
  /** What the state is about: the sources (`research`) or the film (`final`). */
  step: "research" | "final" | null;
  repairs: number;
}

/** For the planner and the page that asks for a yes. A video that is not here is the owner's own. */
export async function checksOf(
  db: Db | Tx,
  videoIds: readonly string[],
): Promise<ReadonlyMap<string, VideoCheck>> {
  if (videoIds.length === 0) return new Map();
  const rows = await db
    .select()
    .from(autopilotStart)
    .where(inArray(autopilotStart.videoId, [...videoIds]));
  return new Map(
    rows.map((r) => [
      r.videoId!,
      { state: r.checkState, step: r.checkStep, repairs: r.repairs },
    ]),
  );
}

/** Its row, when the Autopilot began the video and the channel is still there. */
async function begun(tx: Tx, videoId: string) {
  const [row] = await tx
    .select({ its: autopilotStart, title: video.title })
    .from(autopilotStart)
    .innerJoin(video, eq(video.id, autopilotStart.videoId))
    .where(eq(autopilotStart.videoId, videoId));
  const channelId = row?.its.channelId;
  return row && channelId
    ? { channelId, repairs: row.its.repairs, title: row.title }
    : undefined;
}

const save = (
  tx: Tx,
  videoId: string,
  checkState: CheckState | null,
  checkStep: VideoCheck["step"],
) =>
  tx
    .update(autopilotStart)
    .set({ checkState, checkStep })
    .where(eq(autopilotStart.videoId, videoId));

/** The owner has decided, or there is a new version: nothing waits any more. */
export const clearCheck = (tx: Tx, videoId: string) =>
  save(tx, videoId, null, null);

export interface Verdict {
  state: CheckState;
  /** What was found, for the message to the owner. */
  why: string;
  /** Its channel has paused itself: this was one fault too many. */
  paused?: PausedChannel | undefined;
}

/**
 * What the result of a step says about going on. Null: nothing holds it back,
 * and the step goes its usual way. Otherwise it stops at its gate, whatever the
 * mode. A video the owner began is only held when its film is broken.
 */
export async function judge(
  tx: Tx,
  row: Pick<StepRow, "videoId" | "kind">,
  output: unknown,
): Promise<Verdict | null> {
  const { videoId, kind } = row;
  if (kind === "research") return judgeSources(tx, videoId, output);
  if (kind !== "final") return null;
  const film = output as CheckedFilm;
  const faults = filmFaults(film);
  const its = await begun(tx, videoId);
  if (!faults) {
    // Made by a worker from before the update: nobody looked at it.
    if (its && film.broken === undefined)
      return askUnmeasured(tx, videoId, its);
    if (its) await clearCheck(tx, videoId);
    return null;
  }
  const why = faults.found[0]!.what;
  if (!its) return isBroken(film) ? { state: "asked", why } : null;
  const autopilot = await lockAutopilot(tx, its.channelId);
  const { check } = autopilotSettings(autopilot);
  const repaired = its.repairs >= REPAIRS_PER_VIDEO;
  // What the owner had made again is not left out without a word.
  const theirs = repaired && (await askedByOwner(tx, videoId));
  const state = ((): CheckState => {
    if (!autopilot.on || check === "ask") return "asked";
    if (!repaired) return "repair";
    return check === "leave" && !theirs ? "left_out" : "asked";
  })();
  await save(tx, videoId, state, "final");
  const about = { channelId: its.channelId, videoId };
  const details = { title: its.title, steps: faults.redo, fault: why };
  if (state === "left_out")
    await logDecision(tx, { ...about, kind: "video_left_out", details });
  if (state === "asked")
    await logDecision(tx, {
      ...about,
      kind: "video_asked",
      details: { ...details, repaired },
    });
  const { repairs } = its;
  const paused = await videoFailed(tx, { videoId, kind }, { repairs }, true);
  return { state, why, paused };
}

const UNMEASURED = "Nobody checked whether this film is broken.";

/** The Autopilot sends nothing by itself that was not measured (FR-AP-3). It was not repaired, so it is no failure. */
async function askUnmeasured(
  tx: Tx,
  videoId: string,
  { channelId, title }: { channelId: string; title: string },
): Promise<Verdict> {
  await save(tx, videoId, "asked", "final");
  await logDecision(tx, {
    kind: "film_unchecked",
    channelId,
    videoId,
    details: { title },
  });
  return { state: "asked", why: UNMEASURED };
}

/** Whether the owner had something of the video made again after its repair began. */
async function askedByOwner(tx: Tx, videoId: string): Promise<boolean> {
  const [repair] = await tx
    .select({ at: max(autopilotDecision.at) })
    .from(autopilotDecision)
    .where(
      and(
        eq(autopilotDecision.videoId, videoId),
        eq(autopilotDecision.kind, "video_repaired"),
      ),
    );
  if (!repair?.at) return false;
  const [theirs] = await tx
    .select({ id: event.id })
    .from(event)
    .where(
      and(
        eq(event.videoId, videoId),
        eq(event.actor, "owner"),
        gt(event.at, repair.at),
        inArray(event.type, [
          "step_regenerated",
          "step_retried",
          "step_edited",
        ]),
        // Another thumbnail or text says nothing about the film.
        inArray(event.stepKind, [...stepsBefore("final"), "final"]),
      ),
    )
    .limit(1);
  return theirs !== undefined;
}

const DOUBTS = {
  contradict: "Its sources contradict each other on the main point.",
  unclear: "It is not clear whether its sources agree on the main point.",
} as const;

/** Every number has its source already (`scriptIssues`); whether they agree, the owner decides, in every mode. */
async function judgeSources(
  tx: Tx,
  videoId: string,
  output: unknown,
): Promise<Verdict | null> {
  const its = await begun(tx, videoId);
  if (!its) return null;
  const why = sourceDoubt(output as ResearchBrief);
  if (!why) {
    await clearCheck(tx, videoId);
    return null;
  }
  await save(tx, videoId, "asked", "research");
  await logDecision(tx, {
    kind: "sources_asked",
    channelId: its.channelId,
    videoId,
    details: { title: its.title, why },
  });
  return { state: "asked", why: DOUBTS[why] };
}

/**
 * A repair that cannot be made, as when the Autopilot was switched off
 * meanwhile: the owner is asked. Undefined when nothing is due any more.
 */
export async function askInstead(
  tx: Tx,
  videoId: string,
): Promise<string | undefined> {
  await tx
    .select({ id: video.id })
    .from(video)
    .where(eq(video.id, videoId))
    .for("update");
  const check = (await checksOf(tx, [videoId])).get(videoId);
  if (check?.state !== "repair") return undefined;
  const final = await atGate(tx, videoId);
  const its = await begun(tx, videoId);
  if (!final || !its) {
    await clearCheck(tx, videoId);
    return undefined;
  }
  const { redo, found } = final.faults;
  const why = found[0]!.what;
  await save(tx, videoId, "asked", "final");
  await logDecision(tx, {
    kind: "video_asked",
    channelId: its.channelId,
    videoId,
    details: { title: its.title, steps: redo, fault: why, repaired: false },
  });
  await recordEvent(tx, {
    type: "gate_opened",
    actor: "worker",
    videoId,
    step: { kind: "final", version: final.version },
  });
  return why;
}

/** The latest final, while it waits at its gate with a fault. */
export async function atGate(db: Db | Tx, videoId: string) {
  const finals = await db
    .select()
    .from(step)
    .where(eq(step.videoId, videoId))
    .then((all) =>
      all
        .filter((s) => s.kind === "final")
        .sort((a, b) => b.version - a.version),
    );
  const [latest] = finals;
  if (latest?.status !== "waiting_owner") return undefined;
  const faults = filmFaults(latest.output as CheckedFilm);
  return faults ? { ...latest, faults } : undefined;
}

/** Why a broken film stops here, for whoever wants to approve or plan it. */
export const brokenBecause = (breaks: readonly FilmBreak[]): string =>
  `This film is broken: ${breaks.map((b) => FILM_BREAKS[b.what]).join(" ")} It cannot be approved or posted. Make the final again. If that does not help, make the storyboard again.`;

/** The part that posts found a broken film. Only the Autopilot's videos have a line in its log. */
export async function filmBlocked(
  tx: Tx,
  videoId: string,
  breaks: readonly FilmBreak[],
): Promise<void> {
  const its = await begun(tx, videoId);
  if (!its) return;
  await logDecision(tx, {
    kind: "film_blocked",
    channelId: its.channelId,
    videoId,
    details: {
      title: its.title,
      faults: [...new Set(breaks.map((b) => b.what))],
    },
  });
}
