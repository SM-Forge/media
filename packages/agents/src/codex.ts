import { codexLimits } from "./limits.js";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { cliJsonSchema } from "./json-schema.js";
import { cliEnv, execProcess, type Exec } from "./process.js";
import { loginStatus } from "./login.js";
import { codexActivity } from "./activity.js";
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

interface CodexEvent {
  type?: string;
  message?: string;
  error?: { message?: string };
  usage?: Partial<
    Record<"input_tokens" | "cached_input_tokens" | "output_tokens", number>
  >;
}

/** Codex counts the cached tokens in its input. */
function usageOf(events: readonly CodexEvent[]): AgentUsage | undefined {
  const u = events.findLast((e) => e.type === "turn.completed")?.usage;
  if (!u) return undefined;
  const cached = u.cached_input_tokens ?? 0;
  return {
    input: Math.max(0, (u.input_tokens ?? 0) - cached),
    cached,
    output: u.output_tokens ?? 0,
  };
}

/**
 * `codex exec` read-only, with structured output (finding of T5). A web task
 * adds the native web search (`--search`, a top-level flag); the shell stays
 * in the read-only sandbox, without network.
 */
export function codexArgs(
  task: AgentTask<unknown>,
  schemaFile: string,
  lastFile: string,
): string[] {
  const choice = task.choices?.["codex-cli"];
  return [
    ...(task.web ? ["--search"] : []),
    "exec",
    "--sandbox",
    "read-only",
    "--skip-git-repo-check",
    "--ephemeral",
    "--ignore-user-config",
    "--ignore-rules",
    ...(choice ? ["--model", choice.model, "--effort", choice.effort] : []),
    // Never wait for a human: a command needing approval fails instead (non-interactive).
    "-c",
    'approval_policy="never"',
    "-C",
    task.cwd,
    ...(task.readOnlyPaths ?? []).flatMap((p) => ["--add-dir", p]),
    ...(task.images ?? []).flatMap((p) => ["--image", p]),
    "--output-schema",
    schemaFile,
    "--json",
    "-o",
    lastFile,
    "-",
  ];
}

export class CodexCliRunner implements AgentRunner {
  readonly id = "codex-cli" as const;

  constructor(
    private readonly exec: Exec = execProcess,
    private readonly command = "codex",
  ) {}

  /** As Claude's: `codex login status` ends with 0 when there is a login. */
  async loggedIn(cwd: string, source = process.env) {
    const r = await loginStatus(this.exec, this.command, ["login", "status"], {
      cwd,
      env: cliEnv(source),
    });
    if (!r || typeof r === "boolean") return r;
    if (r.code === 0) return true;
    return /not logged in/i.test(r.stdout + r.stderr) ? false : undefined;
  }

  readLimits(cwd: string, source = process.env) {
    return codexLimits(this.exec, this.command, cwd, cliEnv(source));
  }

  async run<T>(task: AgentTask<T>): Promise<AgentResult<T>> {
    // The schema and the last message go to a private folder inside the job's workdir.
    const io = await mkdtemp(join(task.cwd, ".codex-io-"));
    try {
      const schemaFile = join(io, "schema.json");
      const lastFile = join(io, "last-message.json");
      await writeFile(
        schemaFile,
        JSON.stringify(cliJsonSchema(task.outputSchema)),
      );
      let r;
      try {
        r = await this.exec({
          command: this.command,
          args: codexArgs(task, schemaFile, lastFile),
          stdin: task.prompt,
          cwd: task.cwd,
          timeoutMs: task.timeoutMs,
          signal: task.signal,
          onLine: (line) => {
            const activity = codexActivity(line);
            if (activity) task.onActivity?.(activity);
          },
          env: cliEnv(),
        });
      } catch (error) {
        return {
          ok: false,
          reason: "error",
          agent: this.id,
          detail: `cannot start codex: ${(error as Error).message}`,
        };
      }
      const events = r.stdout
        .split("\n")
        .map((line) => tryJson(line) as CodexEvent | undefined)
        .filter((e): e is CodexEvent => !!e && typeof e === "object");
      const isError = (e: { type?: unknown }) =>
        e.type === "error" || e.type === "turn.failed";
      const errors = events
        .filter(isError)
        .map((e) => e.message ?? e.error?.message ?? "")
        .filter(Boolean);
      const completed = events.some((e) => e.type === "turn.completed");
      const failed = r.code !== 0 || errors.length > 0 || !completed;
      const failure = processFailure<T>(
        this.id,
        { ...r, stdout: ownWords(r.stdout, isError) },
        failed,
        task.timeoutMs,
      );
      if (failure) return failure;
      if (failed)
        return {
          ok: false,
          reason: "error",
          agent: this.id,
          detail: clip(errors.join("; ") || `exit ${r.code}: ${r.stderr}`),
        };
      const last = await readFile(lastFile, "utf8").catch(() => "");
      task.onActivity?.({ doing: "checking" });
      return validated(
        this.id,
        task.outputSchema,
        tryJson(last),
        r.durationMs,
        usageOf(events),
      );
    } finally {
      await rm(io, { recursive: true, force: true });
    }
  }
}
