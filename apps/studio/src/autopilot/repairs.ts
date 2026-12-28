import type { FilmFaults } from "@media/schema";
import { eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { autopilotStart } from "../db/schema.js";
import { ConflictError, reasonOf, RejectedError } from "../errors.js";
import type { PipelineEvent } from "../notify/notifications.js";
import { askInstead, atGate } from "./checks.js";
import { startByItself, type AiCheck, type MayStart } from "./start.js";

/** Every minute: a repair that a Stop, a pause or an AI limit held back goes on soon after it. */
export const REPAIRS_CRON = "* * * * *";

/** What a repair makes again, and why. */
export interface Repaired {
  title: string;
  steps: FilmFaults["redo"];
  fault: string;
}

/** The part of the pipeline that makes the steps again; null: nothing is due any more. */
export interface RepairsSteps {
  repairFault(
    may: MayStart<"repair">,
    videoId: string,
  ): Promise<Repaired | null>;
}

/**
 * Repairs the videos whose check asked for it (ADR-M26). Each goes through
 * `startByItself` like anything the Autopilot begins, which also counts it: once
 * for a video, ever. What holds it back for now leaves it due. What cannot
 * be repaired is the owner's to decide.
 */
export class Repairs {
  constructor(
    private readonly o: {
      db: Db;
      pipeline: RepairsSteps;
      /** Whether the AI has room (#398, `roomFor`); asked before the start, and only for what needs an AI. */
      room: () => Promise<AiCheck>;
      tell: (event: PipelineEvent) => void;
      /** A repair that went wrong for no reason of its own: tried again in a minute. */
      problem?: (videoId: string, why: string) => void;
    },
  ) {}

  /** The videos repaired now; with `only`, looks at one video. */
  async run(only?: string, now?: Date): Promise<string[]> {
    const due = await this.o.db
      .select({
        videoId: autopilotStart.videoId,
        channelId: autopilotStart.channelId,
      })
      .from(autopilotStart)
      .where(eq(autopilotStart.checkState, "repair"))
      .orderBy(autopilotStart.id);
    const repaired: string[] = [];
    for (const { videoId, channelId } of due) {
      if (!videoId || !channelId || (only && videoId !== only)) continue;
      try {
        if (await this.one(videoId, channelId, now)) repaired.push(videoId);
      } catch (error) {
        this.o.problem?.(videoId, reasonOf(error));
      }
    }
    return repaired;
  }

  private async one(
    videoId: string,
    channelId: string,
    now: Date | undefined,
  ): Promise<boolean> {
    const { db, pipeline, room } = this.o;
    // Drawing the film again needs no AI, so its limits do not hold that back.
    const redo = (await atGate(db, videoId))?.faults.redo;
    const drawsOnly = redo?.every((kind) => kind === "final") ?? false;
    try {
      const did = await startByItself(
        db,
        {
          what: "repair",
          channelId,
          videoId,
          ai: drawsOnly ? () => null : await room(),
          ...(now && { now }),
        },
        (may) => pipeline.repairFault(may, videoId),
      );
      if (did.started) return true;
      if (!["off", "no_channel", "asks_first"].includes(did.why)) return false;
    } catch (error) {
      // It cannot be made again as things are, however often it is tried.
      if (!(error instanceof ConflictError || error instanceof RejectedError))
        throw error;
    }
    const why = await db.transaction((tx) => askInstead(tx, videoId));
    if (why) this.o.tell({ type: "gate", videoId, kind: "final", why });
    return false;
  }
}
