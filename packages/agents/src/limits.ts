import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { freshReading, type AiLimits, type AiReading } from "@media/schema";
import { z } from "zod";
import { type Exec } from "./process.js";

const claudeWindow = z
  .object({
    utilization: z.number(),
    resets_at: z.iso.datetime({ offset: true }).nullable(),
  })
  .transform((w) => ({
    used: w.utilization,
    reset: w.resets_at === null ? null : Date.parse(w.resets_at),
  }));
const cache = z.object({
  cachedUsageUtilization: z.object({
    fetchedAtMs: z.int(),
    utilization: z.object({ five_hour: claudeWindow, seven_day: claudeWindow }),
  }),
});

/** The same restricted environment as ClaudeCliRunner. Only the worker's
 * fixed OAuth token, never a request to refresh an interactive login. */
export async function claudeLimits(
  exec: Exec,
  command: string,
  cwd: string,
  env: Record<string, string>,
  read = (path: string) =>
    readFile(path, { encoding: "utf8", signal: AbortSignal.timeout(2000) }),
) {
  if (!env.HOME || !env.CLAUDE_CODE_OAUTH_TOKEN) return null;
  const start = Date.now();
  const result = await exec({
    command,
    args: ["-p", "/usage", "--no-session-persistence", "--tools", ""],
    stdin: "",
    cwd,
    env,
    timeoutMs: 20000,
  });
  if (result.code !== 0 || result.timedOut) return null;
  const { fetchedAtMs: at, utilization: u } = cache.parse(
    JSON.parse(await read(join(env.HOME, ".claude.json"))),
  ).cachedUsageUtilization;
  return at < start
    ? null
    : freshReading(
        { at, fiveHours: u.five_hour, week: u.seven_day },
        Date.now(),
      );
}

const codexWindow = (minutes: number) =>
  z
    .object({
      windowDurationMins: z.literal(minutes),
      usedPercent: z.number(),
      resetsAt: z.int().nullable(),
    })
    .transform((w) => ({
      used: w.usedPercent,
      reset: w.resetsAt === null ? null : w.resetsAt * 1000,
    }));
const response = z.object({
  id: z.literal(2),
  result: z.object({
    rateLimits: z.object({
      primary: codexWindow(300),
      secondary: codexWindow(10080),
    }),
  }),
});
const line = (message: unknown) => JSON.stringify(message) + "\n";

export async function codexLimits(
  exec: Exec,
  command: string,
  cwd: string,
  env: Record<string, string>,
) {
  let reading: AiReading | null = null;
  let ready = false;
  const result = await exec({
    command,
    args: ["app-server"],
    cwd,
    timeoutMs: 15000,
    // Same CODEX_HOME as CodexCliRunner. Disable token rotation and revocation
    // for this process only. An expired login must simply yield no reading.
    env: {
      ...env,
      CODEX_REFRESH_TOKEN_URL_OVERRIDE: "disabled:",
      CODEX_REVOKE_TOKEN_URL_OVERRIDE: "disabled:",
    },
    stdin: line({
      id: 1,
      method: "initialize",
      params: { clientInfo: { name: "limits", version: "1" } },
    }),
    rpc(raw, send, finish) {
      const message: unknown = JSON.parse(raw);
      if (
        !ready &&
        z.object({ id: z.literal(1), result: z.object({}) }).safeParse(message)
          .success
      ) {
        ready = true;
        send(
          line({ method: "initialized" }) +
            line({ id: 2, method: "account/rateLimits/read" }),
        );
      } else if (
        ready &&
        z.object({ id: z.literal(2) }).safeParse(message).success
      ) {
        const { primary, secondary } =
          response.parse(message).result.rateLimits;
        const at = Date.now();
        reading = freshReading({ at, fiveHours: primary, week: secondary }, at);
        finish();
      }
    },
  });
  return result.timedOut ? null : reading;
}

/** No prompts, CLI output or errors leave the adapter (TC-5, NFR-5). */
export async function readAiLimits(
  cwd: string,
  runners: Record<
    keyof Omit<AiLimits, "checkedAt">,
    { readLimits(cwd: string): Promise<AiReading | null> }
  >,
): Promise<AiLimits> {
  const [first, second] = await Promise.all([
    runners["claude-cli"].readLimits(cwd).catch(() => null),
    runners["codex-cli"].readLimits(cwd).catch(() => null),
  ]);
  return { checkedAt: Date.now(), "claude-cli": first, "codex-cli": second };
}
