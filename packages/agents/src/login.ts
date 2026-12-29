import type { Exec, ProcessResult } from "./process.js";

/**
 * Runs a CLI's own login check. `false`: there is no such program, so no login
 * either. Undefined: it did not answer. What it prints can name the account:
 * a caller reads only whether there is a login, and never logs it.
 */
export async function loginStatus(
  exec: Exec,
  command: string,
  args: string[],
  at: { cwd: string; env: Record<string, string> },
): Promise<ProcessResult | false | undefined> {
  try {
    const result = await exec({
      ...at,
      command,
      args,
      stdin: "",
      timeoutMs: 15_000,
    });
    return result.timedOut ? undefined : result;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? false
      : undefined;
  }
}
