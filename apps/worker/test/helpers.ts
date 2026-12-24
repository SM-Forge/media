import { readFile } from "node:fs/promises";
import type { Exec, ProcessRequest } from "@media/agents";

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
