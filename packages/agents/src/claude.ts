import { claudeLimits } from "./limits.js";
import { dirname } from "node:path";
import { cliJsonSchema } from "./json-schema.js";
import { cliEnv, execProcess, type Exec } from "./process.js";
import { claudeActivity } from "./activity.js";
import {
  clip,
  ownWords,
  processFailure,
  tryJson,
  validated,
} from "./result.js";
import type {
  AgentResult,
  AgentRunner,
  AgentTask,
  AgentUsage,
} from "./types.js";

interface ClaudeJson {
  type?: string;
  rate_limit_info?: { status?: string; resetsAt?: unknown };
  subtype?: string;
  is_error?: boolean;
  result?: string;
  errors?: string[];
  api_error_status?: number;
  structured_output?: unknown;
  usage?: Partial<
    Record<
      | "input_tokens"
      | "cache_creation_input_tokens"
      | "cache_read_input_tokens"
      | "output_tokens",
      number
    >
  >;
}

function rejectedReset(stdout: string): string | undefined {
  // The top-level status describes the window that refused the request.
  // Allowed observations can report a different window.
  const rejected = stdout
    .split("\n")
    .filter((line) => line.includes('"rate_limit_event"'))
    .map((line) => tryJson(line) as ClaudeJson | undefined)
    .findLast(
      (event) =>
        event?.type === "rate_limit_event" &&
        event.rate_limit_info?.status === "rejected",
    );
  const seconds = rejected?.rate_limit_info?.resetsAt;
  if (
    typeof seconds !== "number" ||
    !Number.isSafeInteger(seconds) ||
    seconds <= 0
  )
    return undefined;
  const reset = new Date(seconds * 1000);
  return Number.isNaN(reset.getTime()) ? undefined : reset.toISOString();
}

const usageOf = ({ usage: u }: ClaudeJson): AgentUsage | undefined =>
  u && {
    input: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
    cached: u.cache_read_input_tokens ?? 0,
    output: u.output_tokens ?? 0,
  };

/** The tools a web task gets: fetch a page and search, never a shell or a write. */
export const CLAUDE_WEB_TOOLS = ["WebFetch", "WebSearch"] as const;

/**
 * `claude -p` with structured output (finding of T5), as a stream of events
 * that says what it does while it works (V12-14). No tools unless the
 * task names read-only paths, images or web access: then only the read-only
 * file tools, on those folders (Claude reads an image with its Read tool),
 * and the web tools, pre-approved because a print run cannot ask.
 */
export function claudeArgs(task: AgentTask<unknown>): string[] {
  const choice = task.choices?.["claude-cli"];
  const args = [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--json-schema",
    JSON.stringify(cliJsonSchema(task.outputSchema)),
    "--strict-mcp-config",
    "--setting-sources",
    "project",
    "--no-session-persistence",
    ...(choice ? ["--model", choice.model, "--effort", choice.effort] : []),
  ];
  const paths = [
    ...new Set([
      ...(task.readOnlyPaths ?? []),
      ...(task.images ?? []).map((i) => dirname(i)),
    ]),
  ];
  const tools = [
    ...(paths.length > 0 ? ["Read", "Glob", "Grep"] : []),
    ...(task.web ? CLAUDE_WEB_TOOLS : []),
  ];
  return [
    ...args,
    "--tools",
    tools.join(","),
    ...(task.web ? ["--allowedTools", CLAUDE_WEB_TOOLS.join(",")] : []),
    ...paths.flatMap((p) => ["--add-dir", p]),
  ];
}

export class ClaudeCliRunner implements AgentRunner {
  readonly id = "claude-cli" as const;

  constructor(
    private readonly exec: Exec = execProcess,
    private readonly command = "claude",
  ) {}

  private environment(source = process.env) {
    return cliEnv(source, ["CLAUDE_CODE_OAUTH_TOKEN"]);
  }

  readLimits(
    cwd: string,
    source = process.env,
    read?: (path: string) => Promise<string>,
  ) {
    return claudeLimits(
      this.exec,
      this.command,
      cwd,
      this.environment(source),
      read,
    );
  }

  async run<T>(task: AgentTask<T>): Promise<AgentResult<T>> {
    let r;
    try {
      r = await this.exec({
        command: this.command,
        args: claudeArgs(task),
        stdin: task.prompt,
        cwd: task.cwd,
        timeoutMs: task.timeoutMs,
        signal: task.signal,
        onLine: (line) => {
          const activity = claudeActivity(line);
          if (activity) task.onActivity?.(activity);
        },
        // Claude's own login when it cannot read the Keychain (the launchd
        // worker, V1-26b); Codex never gets it.
        env: this.environment(),
      });
    } catch (error) {
      return {
        ok: false,
        reason: "error",
        agent: this.id,
        detail: `cannot start claude: ${(error as Error).message}`,
      };
    }
    const said = ownWords(r.stdout, (e) => e.type === "result");
    const json = said
      .split("\n")
      .map((line) => tryJson(line) as ClaudeJson | undefined)
      .findLast((e) => e?.type === "result");
    const failed = r.code !== 0 || !json || json.is_error === true;
    // Read a result's text after JSON decoding so its clock and zone are
    // parsed as printed. A non-error result can contain the agent's answer.
    const errorWords = [ownWords(said, () => false)];
    if (json?.is_error === true) {
      errorWords.push(json.result ?? "");
      if (Array.isArray(json.errors)) errorWords.push(json.errors.join("\n"));
      if (json.api_error_status === 429) errorWords.push("429");
    }
    const failure = processFailure<T>(
      this.id,
      { ...r, stdout: errorWords.join("\n") },
      failed,
      task.timeoutMs,
      () => rejectedReset(r.stdout),
    );
    if (failure) return failure;
    if (!json)
      return {
        ok: false,
        reason: "error",
        agent: this.id,
        detail: clip(`exit ${r.code}: ${r.stderr || said}`),
      };
    if (failed)
      return {
        ok: false,
        reason: "error",
        agent: this.id,
        detail: clip(json.result ?? json.subtype ?? r.stderr),
      };
    task.onActivity?.({ doing: "checking" });
    return validated(
      this.id,
      task.outputSchema,
      json.structured_output,
      r.durationMs,
      usageOf(json),
    );
  }
}
