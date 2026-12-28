import { expect, test } from "vitest";
import {
  ClaudeCliRunner,
  CodexCliRunner,
  type Exec,
  type ProcessRequest,
  type ProcessResult,
} from "../src/index.js";

// POC-7: whether a CLI has a login, asked of the CLI itself; only yes or no.

const answer =
  (over: Partial<ProcessResult>): Exec =>
  async () => ({
    code: 0,
    stdout: "",
    stderr: "",
    timedOut: false,
    durationMs: 1,
    ...over,
  });
const fails =
  (code: string): Exec =>
  async () => {
    throw Object.assign(new Error(code), { code });
  };

const claude = (exec: Exec) => new ClaudeCliRunner(exec).loggedIn("/tmp", {});
const codex = (exec: Exec) => new CodexCliRunner(exec).loggedIn("/tmp", {});

test("claude: what `auth status` says, and nothing when it cannot be told", async () => {
  const says = (loggedIn: boolean) =>
    answer({
      code: loggedIn ? 0 : 1,
      stdout: JSON.stringify({ loggedIn, email: "someone@example.invalid" }),
    });
  expect(await claude(says(true))).toBe(true);
  expect(await claude(says(false))).toBe(false);
  expect(await claude(fails("ENOENT"))).toBe(false);
  expect(await claude(fails("EACCES"))).toBeUndefined();
  expect(await claude(answer({ timedOut: true }))).toBeUndefined();
  expect(
    await claude(answer({ code: 1, stderr: "unknown command" })),
  ).toBeUndefined();
});

test("codex: what `login status` says, and nothing when it cannot be told", async () => {
  expect(await codex(answer({ stderr: "Logged in using ChatGPT" }))).toBe(true);
  expect(await codex(answer({ code: 1, stderr: "Not logged in" }))).toBe(false);
  expect(await codex(fails("ENOENT"))).toBe(false);
  expect(await codex(answer({ timedOut: true }))).toBeUndefined();
  expect(
    await codex(answer({ code: 2, stderr: "bad config" })),
  ).toBeUndefined();
});

test("the token goes to claude only, and Codex's folder to both", async () => {
  const seen: ProcessRequest[] = [];
  const exec: Exec = async (request) => {
    seen.push(request);
    return answer({})(request);
  };
  const env = { CLAUDE_CODE_OAUTH_TOKEN: "t", CODEX_HOME: "/c", OTHER: "x" };
  await new ClaudeCliRunner(exec).loggedIn("/tmp", env);
  await new CodexCliRunner(exec).loggedIn("/tmp", env);
  expect(seen.map((r) => [r.command, ...r.args])).toEqual([
    ["claude", "auth", "status"],
    ["codex", "login", "status"],
  ]);
  expect(seen.map((r) => r.env.CLAUDE_CODE_OAUTH_TOKEN)).toEqual([
    "t",
    undefined,
  ]);
  expect(seen[1]!.env.CODEX_HOME).toBe("/c");
  expect(seen.some((r) => "OTHER" in r.env)).toBe(false);
});

test("Claude's token comes from the runner's own environment, and only claude gets it", async () => {
  const seen: Record<string, string>[] = [];
  const exec: Exec = async (request) => {
    seen.push(request.env);
    return {
      code: 0,
      stdout: '{"loggedIn":true}',
      stderr: "",
      timedOut: false,
      durationMs: 1,
    };
  };
  const own = { CLAUDE_CODE_OAUTH_TOKEN: "t" };
  await new ClaudeCliRunner(exec, "claude", own).loggedIn("/tmp");
  await new CodexCliRunner(exec).loggedIn("/tmp", own);
  expect(seen.map((env) => env.CLAUDE_CODE_OAUTH_TOKEN)).toEqual([
    "t",
    undefined,
  ]);
});
