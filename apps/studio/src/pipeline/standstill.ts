import type { Standstill } from "../jobs/service.js";
import type { Repair } from "./service.js";

/**
 * Says in the log what the repair pass did, and which videos stand still. A
 * video that stands still is looked at every few minutes: its reason is said
 * once, and again only when it changes or comes back.
 */
export class StandstillLog {
  private said = new Map<string, string>();

  constructor(
    private readonly warn: (
      fields: Record<string, unknown>,
      msg: string,
    ) => void,
  ) {}

  stands({ videoId, problem }: Standstill): void {
    if (this.said.get(videoId) === problem) return;
    this.said.set(videoId, problem);
    this.warn({ videoId, problem }, "the video's next step did not start");
  }

  /** The answer of one repair pass, which looked at every video. */
  pass(repairs: readonly Repair[]): void {
    const still = new Set(
      repairs.flatMap((r) => ("problem" in r ? r.videoId : [])),
    );
    for (const videoId of this.said.keys())
      if (!still.has(videoId)) this.said.delete(videoId);
    for (const found of repairs) this.tried(found);
  }

  /** What one attempt did for one video. */
  tried(found: Repair): void {
    if ("problem" in found) return this.stands(found);
    this.said.delete(found.videoId);
    this.warn({ ...found }, "video repaired");
  }
}
