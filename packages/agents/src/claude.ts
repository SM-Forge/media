import {
  DEFAULT_AGENT_CHOICES,
  freshClaude,
  PROBE_INTERVAL,
  type AiReading,
} from "@media/schema";
import { z } from "zod";
import { claudeReading } from "./limits.js";
import { dirname } from "node:path";
import { cliJsonSchema } from "./json-schema.js";
import { cliEnv, execProcess, type Exec } from "./process.js";
import { loginStatus } from "./login.js";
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
    /** Where its environment comes from, its token included. */
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  onLimits?: (reading: AiReading | null) => void;
  private active = 0;
  private latest: AiReading | null = null;
  private blockedUntil = 0;
  private nextProbe = 0;

  /**
   * Whether the program has a login, asked of the program itself; only yes or no
   * is read from what it says. Undefined: it cannot be told.
   */
  async loggedIn(cwd: string, source = this.env) {
    const r = await loginStatus(this.exec, this.command, ["auth", "status"], {
      cwd,
      env: cliEnv(source, ["CLAUDE_CODE_OAUTH_TOKEN"]),
    });
    if (!r || typeof r === "boolean") return r;
    const said = tryJson(r.stdout) as { loggedIn?: unknown } | undefined;
    return typeof said?.loggedIn === "boolean" ? said.loggedIn : undefined;
  }

  /** Only the planner can request this. Bypass the job measurement wrapper. */
  async probe(cwd: string) {
    const now = Date.now();
    if (
      this.active ||
      now < this.nextProbe ||
      now < this.blockedUntil ||
      freshClaude(this.latest, now)
    )
      return;
    this.nextProbe = now + PROBE_INTERVAL;
    await this.run({
      kind: "limits",
      cwd,
      prompt: "Ready?",
      timeoutMs: 15000,
      outputSchema: z.object({ ok: z.boolean() }),
      choices: { "claude-cli": DEFAULT_AGENT_CHOICES.trend_scan["claude-cli"] },
    });
  }

  async run<T>(task: AgentTask<T>): Promise<AgentResult<T>> {
    this.active++;
    let last: AiReading | null = null;
    try {
      const result = await this.execute(task, (reading) => {
        last = reading;
      });
      if (!result.ok && result.reason === "usage_limit") {
        this.blockedUntil = Math.max(
          this.blockedUntil,
          result.resetsAt
            ? Date.parse(result.resetsAt)
            : Date.now() + PROBE_INTERVAL,
        );
      }
      return result;
    } finally {
      this.active--;
      this.observe(last);
    }
  }

  private observe(reading: AiReading | null) {
    if (reading && reading.at >= (this.latest?.at ?? 0)) {
      this.latest = reading;
      for (const window of [reading.fiveHours, reading.week]) {
        if (window.used === 100)
          this.blockedUntil = Math.max(this.blockedUntil, window.reset ?? 0);
      }
    }
    this.onLimits?.(reading);
  }

  private async execute<T>(
    task: AgentTask<T>,
    observe: (reading: AiReading) => void,
  ): Promise<AgentResult<T>> {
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
          if (line.includes('"rate_limit_event"')) {
            const rejected = rejectedReset(line);
            if (rejected)
              this.blockedUntil = Math.max(
                this.blockedUntil,
                Date.parse(rejected),
              );
            const reading = claudeReading(tryJson(line), Date.now());
            if (reading) observe(reading);
          }
          const activity = claudeActivity(line);
          if (activity) task.onActivity?.(activity);
        },
        // Claude's own login when it cannot read the Keychain (the launchd
        // worker, V1-26b); Codex never gets it.
        env: cliEnv(this.env, ["CLAUDE_CODE_OAUTH_TOKEN"]),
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
