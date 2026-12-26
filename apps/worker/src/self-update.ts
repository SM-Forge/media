import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { cliEnv, type Exec } from "@media/agents";

// The native worker follows `main` (V12-12, ADR-M13). It only notices a new
// commit here; `launchd/update.sh` fetches and builds it at the next start.

/** How often `main` is looked at, by all the claim loops together. */
export const CHECK_EVERY_MS = 2 * 60 * 1000;
/** update.sh leaves a commit it could not update to alone for this long. */
export const FAILED_FOR_MS = 60 * 60 * 1000;
const GIT_TIMEOUT_MS = 20_000;

export interface SelfUpdate {
  /** The short commit the worker runs. */
  commit: string;
  /** Whether `main` has a commit to update to. Never throws: no network means no. */
  waits: () => Promise<boolean>;
}

/** The commit update.sh could not update to, while it should not be tried again. */
async function failedCommit(
  home: string,
  now: number,
): Promise<string | undefined> {
  const file = join(home, ".local/state/media-worker/failed");
  try {
    const { mtimeMs } = await stat(file);
    if (now - mtimeMs >= FAILED_FOR_MS) return undefined;
    return (await readFile(file, "utf8")).trim();
  } catch {
    return undefined;
  }
}

/** Reads the commit of the checkout `root`; `undefined` when it is not one. */
export async function selfUpdate(
  exec: Exec,
  root: string,
  home: string,
  now: () => number = Date.now,
): Promise<SelfUpdate | undefined> {
  const git = async (...args: string[]): Promise<string | undefined> => {
    try {
      const run = await exec({
        command: "git",
        args,
        stdin: "",
        cwd: root,
        env: cliEnv(),
        timeoutMs: GIT_TIMEOUT_MS,
      });
      return run.code === 0 ? run.stdout.trim() : undefined;
    } catch {
      return undefined;
    }
  };
  const running = await git("rev-parse", "HEAD");
  if (!running) return undefined;
  let checkedAt = now();
  return {
    commit: running.slice(0, 7),
    waits: async () => {
      if (now() - checkedAt < CHECK_EVERY_MS) return false;
      checkedAt = now();
      const line = await git("ls-remote", "origin", "refs/heads/main");
      const latest = line?.split(/\s/)[0];
      if (!latest || latest === running) return false;
      return latest !== (await failedCommit(home, now()));
    },
  };
}
