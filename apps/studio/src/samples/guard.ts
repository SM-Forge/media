import { ConflictError } from "../errors.js";

/**
 * Nothing runs in the sample workspace: called wherever a job could start for
 * a channel, so looking around never uses the owner's agents.
 */
export function notInSample(c: { sample: boolean }): void {
  if (c.sample)
    throw new ConflictError(
      "this is the sample workspace, where nothing runs: use a channel of your own",
    );
}
