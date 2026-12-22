import type { AgentId } from "@media/schema";
import type { z } from "zod";
import type { ProcessResult } from "./process.js";
import type { AgentResult } from "./types.js";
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
): AgentResult<T> | undefined {
  if (r.timedOut)
    return {
      ok: false,
      reason: "timeout",
      agent,
      detail: `no result after ${timeoutMs} ms`,
    };
  if (!failed) return undefined;
  // Only a failed run is checked: a valid script may well talk about "rate limits".
  const limit = detectUsageLimit(`${r.stdout}\n${r.stderr}`);
  if (limit) return { ok: false, reason: "usage_limit", agent, ...limit };
  return undefined;
}

/** Validates the structured output with the full Zod schema. */
export function validated<T>(
  agent: AgentId,
  schema: z.ZodType<T>,
  output: unknown,
  durationMs: number,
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
  return { ok: true, output: parsed.data, agent, durationMs };
}

export function tryJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
