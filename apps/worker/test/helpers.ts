import { readFile } from "node:fs/promises";
import type {
  AgentRunner,
  AgentTask,
  Exec,
  ProcessRequest,
} from "@media/agents";

/** A fixture from test/fixtures, e.g. `research/text-brief`. */
export async function fixture(name: string): Promise<unknown> {
  return JSON.parse(
    await readFile(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8"),
  );
}

/** Replays the last line of a `claude -p --output-format stream-json` run that returned `output`; `calls` keeps the requests. */
export function claudeReplay(
  output: unknown,
): Exec & { calls: ProcessRequest[] } {
  const calls: ProcessRequest[] = [];
  const exec: Exec = async (request) => {
    calls.push(request);
    return {
      code: 0,
      stdout: JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "",
        structured_output: output,
      }),
      stderr: "",
      timedOut: false,
      durationMs: 1200,
    };
  };
  return Object.assign(exec, { calls });
}

export type Answer = object | "limit" | Error;
/** An agent that gives these answers, one after the other; `tasks` keeps what it was asked. */
export function artist(...answers: Answer[]) {
  const tasks: AgentTask<unknown>[] = [];
  const runner: AgentRunner = {
    id: "claude-cli",
    run: async (task) => {
      tasks.push(task as AgentTask<unknown>);
      const answer = answers[tasks.length - 1];
      if (answer instanceof Error) throw answer;
      if (answer === "limit")
        return { ok: false, reason: "usage_limit", agent: "claude-cli" };
      const parsed = task.outputSchema.safeParse(answer);
      return parsed.success
        ? { ok: true, output: parsed.data, agent: "claude-cli", durationMs: 1 }
        : {
            ok: false,
            reason: "invalid_output",
            agent: "claude-cli",
            detail: parsed.error.message,
          };
    },
  };
  return { runners: { "claude-cli": runner }, tasks };
}
