import { dirname } from "node:path";
import { cliJsonSchema } from "./json-schema.js";
import { cliEnv, execProcess, type Exec } from "./process.js";
import { clip, processFailure, tryJson, validated } from "./result.js";
import type { AgentResult, AgentRunner, AgentTask } from "./types.js";

interface ClaudeJson {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  result?: string;
  structured_output?: unknown;
}

/** The tools a web task gets: fetch a page and search, never a shell or a write. */
export const CLAUDE_WEB_TOOLS = ["WebFetch", "WebSearch"] as const;

/**
 * `claude -p` with structured output (finding of T5). No tools unless the
 * task names read-only paths, images or web access: then only the read-only
 * file tools, on those folders (Claude reads an image with its Read tool),
 * and the web tools, pre-approved because a print run cannot ask.
 */
export function claudeArgs(task: AgentTask<unknown>): string[] {
  const args = [
    "-p",
    "--output-format",
    "json",
    "--json-schema",
    JSON.stringify(cliJsonSchema(task.outputSchema)),
    "--strict-mcp-config",
    "--setting-sources",
    "project",
    "--no-session-persistence",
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
    const json = tryJson(r.stdout) as ClaudeJson | undefined;
    const failed = r.code !== 0 || !json || json.is_error === true;
    const failure = processFailure<T>(this.id, r, failed, task.timeoutMs);
    if (failure) return failure;
    if (!json)
      return {
        ok: false,
        reason: "error",
        agent: this.id,
        detail: clip(`exit ${r.code}: ${r.stderr || r.stdout}`),
      };
    if (failed)
      return {
        ok: false,
        reason: "error",
        agent: this.id,
        detail: clip(json.result ?? json.subtype ?? r.stderr),
      };
    return validated(
      this.id,
      task.outputSchema,
      json.structured_output,
      r.durationMs,
    );
  }
}
