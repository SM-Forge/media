import type { Tx } from "../pipeline/steps.js";

/** What a report gets when its attempt is no longer the job's. */
export interface Ignored {
  status: "ignored";
}

/**
 * Runs what a worker's report changes, in the transaction that has locked what
 * the job is about. The Studio's own reports (a job that expired) are `direct`.
 */
export type Report = <T extends { status: string }>(
  tx: Tx,
  change: () => Promise<T>,
) => Promise<T | Ignored>;

export const direct: Report = (_tx, change) => change();
