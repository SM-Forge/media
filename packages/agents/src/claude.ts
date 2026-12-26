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
  subtype?: string;
  is_error?: boolean;
  result?: string;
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
        env: cliEnv(process.env, ["CLAUDE_CODE_OAUTH_TOKEN"]),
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
    const failure = processFailure<T>(
      this.id,
      { ...r, stdout: said },
      failed,
      task.timeoutMs,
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
