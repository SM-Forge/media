import { freshReading, type AiReading } from "@media/schema";
import { z } from "zod";
import type { Exec } from "./process.js";

const claudeWindow = z
  .object({
    utilization: z.number().min(0).max(1),
    resetsAt: z.int().positive(),
  })
  .transform((w) => ({
    used: Number((100 * w.utilization).toFixed(8)),
    reset: w.resetsAt * 1000,
  }));
const event = z.object({
  type: z.literal("rate_limit_event"),
  rate_limit_info: z.object({
    unifiedWindows: z.object({
      five_hour: claudeWindow,
      seven_day: claudeWindow,
    }),
  }),
});

export function claudeReading(message: unknown, at: number) {
  const windows = event.safeParse(message).data?.rate_limit_info.unifiedWindows;
  return windows
    ? freshReading(
        { at, fiveHours: windows.five_hour, week: windows.seven_day },
        at,
      )
    : null;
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
): Promise<AiReading | null> {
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
