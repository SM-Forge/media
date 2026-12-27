import type { AgentId } from "@media/schema";
import type { z } from "zod";
import type { ProcessResult } from "./process.js";
import type { AgentResult, AgentUsage } from "./types.js";
import { detectUsageLimit } from "./usage-limit.js";

const MAX_DETAIL = 2000;
export const clip = (text: string) =>
  text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL)}…` : text;

/** The failure every adapter checks first: timeout, then a usage limit in a failed run's output. */
export function processFailure<T>(
  agent: AgentId,
  r: ProcessResult,
  failed: boolean,
  timeoutMs: number,
  resetFromEvent?: () => string | undefined,
): AgentResult<T> | undefined {
  if (r.timedOut)
    return {
      ok: false,
      reason: "timeout",
      agent,
      detail: `no result after ${timeoutMs} ms`,
    };
  if (!failed) return undefined;
  // Only a failed run is checked, and only what the CLI itself says in it: a
  // valid script or a page it read may well talk about "rate limits".
  const limit = detectUsageLimit(
    `${r.stdout}\n${r.stderr}`,
    undefined,
    resetFromEvent,
  );
  if (limit) return { ok: false, reason: "usage_limit", agent, ...limit };
  return undefined;
}

/** Validates the structured output with the full Zod schema. */
export function validated<T>(
  agent: AgentId,
  schema: z.ZodType<T>,
  output: unknown,
  durationMs: number,
  usage?: AgentUsage,
): AgentResult<T> {
  if (output === undefined || output === null)
    return {
      ok: false,
      reason: "invalid_output",
      agent,
      detail: "no structured output",
    };
  const parsed = schema.safeParse(output);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    return { ok: false, reason: "invalid_output", agent, detail: clip(issues) };
  }
  return {
    ok: true,
    output: parsed.data,
    agent,
    durationMs,
    ...(usage && { usage }),
  };
}

/** The lines a CLI says itself, out of a stream of events: `mine` picks among those. */
export function ownWords(
  stdout: string,
  mine: (event: { type?: unknown }) => boolean,
): string {
  return stdout
    .split("\n")
    .filter((line) => {
      const event = tryJson(line);
      return !event || typeof event !== "object" || mine(event);
    })
    .join("\n")
    .trim();
}

export function tryJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
