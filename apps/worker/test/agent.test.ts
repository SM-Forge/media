import type { AgentRunner, AgentTask } from "@media/agents";
import type { JobProgress } from "@media/schema";
import { z } from "zod";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { QUIET_MS, runAgent } from "../src/agent.js";

// FR-PL-10, V12-14: the Studio shows what the agent itself says it does.
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const task = {
  kind: "research",
  prompt: "",
  cwd: "/work",
  outputSchema: z.string(),
  timeoutMs: 1,
};
type Work = (say: NonNullable<AgentTask<unknown>["onActivity"]>) => unknown;
const runner = (id: AgentRunner["id"], work: Work): AgentRunner => ({
  id,
  run: async <T>(t: AgentTask<T>) => {
    const output = await work(t.onActivity!);
    return output === "limit"
      ? { ok: false, reason: "usage_limit", agent: id }
      : { ok: true, output: output as T, agent: id, durationMs: 1 };
  },
});

async function reports(claude: Work, codex: Work = () => "done") {
  const said: JobProgress[] = [];
  await runAgent(
    {
      "claude-cli": runner("claude-cli", claude),
      "codex-cli": runner("codex-cli", codex),
    },
    ["claude-cli", "codex-cli"],
    { signal: new AbortController().signal, report: (p) => said.push(p) },
    task,
  );
  return said;
}

test("each page counts once; only the name of its site is told", async () => {
  const said = await reports((say) => {
    say({ doing: "searching" });
    say({ doing: "reading", url: "https://www.git-scm.com/docs?token=x#a" });
    say({ doing: "reading", url: "https://git-scm.com/book" });
    say({ doing: "reading", url: "https://git-scm.com/book" });
    say({ doing: "reading", url: "http://[::1]/private" });
    say({ doing: "writing" });
    return "done";
  });
  const agent = "claude-cli";
  expect(said).toEqual([
    { phase: "working", agent },
    { phase: "searching", agent },
    { phase: "reading", agent, site: "git-scm.com", pages: 1 },
    { phase: "reading", agent, site: "git-scm.com", pages: 2 },
    { phase: "reading", agent, site: "git-scm.com", pages: 2 },
    { phase: "reading", agent, pages: 3 },
    { phase: "writing", agent, pages: 3 },
  ]);
});

test("a page is not still being read long after the agent's last word", async () => {
  const said = await reports(async (say) => {
    say({ doing: "reading", url: "https://git-scm.com/" });
    await vi.advanceTimersByTimeAsync(QUIET_MS);
    return "done";
  });
  expect(said.at(-1)).toEqual({
    phase: "working",
    agent: "claude-cli",
    pages: 1,
  });
  const last = await reports((say) => say({ doing: "searching" }));
  await vi.advanceTimersByTimeAsync(2 * QUIET_MS);
  expect(last.at(-1)!.phase).toBe("searching"); // the job is over: no more news
});

test("the agent that takes over starts from no page", async () => {
  const said = await reports((say) => {
    say({ doing: "reading", url: "https://git-scm.com/" });
    return "limit";
  });
  expect(said.at(-1)).toEqual({
    phase: "working",
    agent: "codex-cli",
    tookOverFrom: "claude-cli",
  });
});
