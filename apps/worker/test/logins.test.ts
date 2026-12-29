import { ClaimRequest, hasLogin, WorkerInfo } from "@media/schema";
import { expect, test, vi } from "vitest";
import { z } from "zod";
import { Logins } from "../src/logins.js";
import { StudioClient } from "../src/studio-client.js";

// POC-7: a worker says at each claim which AIs it has the login of.

test("logins appear and go; only found or not found is logged", async () => {
  const has: Record<string, boolean | undefined> = {
    claude: false,
    codex: undefined,
  };
  const log = vi.fn();
  const logins = new Logins(
    {
      "claude-cli": async () => has.claude,
      "codex-cli": async () => has.codex,
    },
    log,
  );
  expect(logins.now()).toEqual({});
  await logins.check();
  // One that cannot be told is left out.
  expect(logins.now()).toEqual({ "claude-cli": false });
  has.claude = true;
  has.codex = true;
  await logins.check();
  expect(logins.now()).toEqual({ "claude-cli": true, "codex-cli": true });
  // No answer keeps what was known.
  has.claude = undefined;
  has.codex = false;
  await logins.check();
  expect(logins.now()).toEqual({ "claude-cli": true, "codex-cli": false });
  expect(log.mock.calls.map((c) => c[2])).toEqual([
    { agent: "claude-cli", login: "not found" },
    { agent: "claude-cli", login: "found" },
    { agent: "codex-cli", login: "found" },
    { agent: "codex-cli", login: "not found" },
  ]);
});

test("it looks again by itself until stopped", async () => {
  vi.useFakeTimers();
  try {
    const check = vi.fn(async () => true);
    const logins = new Logins(
      { "claude-cli": check, "codex-cli": async () => Promise.reject() },
      () => undefined,
    );
    const stop = logins.watch(1000);
    await vi.advanceTimersByTimeAsync(2000);
    stop();
    await vi.advanceTimersByTimeAsync(2000);
    expect(check).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

test("each claim says the logins, which an older Studio drops", async () => {
  const bodies: unknown[] = [];
  let found = false;
  const studio = new StudioClient(
    "http://s",
    "t",
    async (_url, init) => {
      bodies.push(JSON.parse(init!.body as string));
      return new Response(null, { status: 204 });
    },
    undefined,
    undefined,
    undefined,
    () => ({ "claude-cli": found }),
  );
  await studio.claim(undefined, { runtime: "linux-cpu" });
  found = true;
  await studio.claim(undefined, { runtime: "linux-cpu" });
  expect(bodies).toMatchObject([
    { worker: { logins: { "claude-cli": false } } },
    { worker: { logins: { "claude-cli": true } } },
  ]);
  // As a Studio from before reads it: the schema takes and drops what it does not know.
  const before = z.object(
    Object.fromEntries(
      Object.entries(WorkerInfo.shape).filter(([name]) => name !== "logins"),
    ),
  );
  expect(before.parse((bodies[1] as { worker: unknown }).worker)).toEqual({
    runtime: "linux-cpu",
  });
  // A field a Studio cannot read does not cost the claim its worker.
  expect(
    ClaimRequest.parse({ worker: { runtime: "linux-cpu", logins: "yes" } })
      .worker,
  ).toEqual({ runtime: "linux-cpu" });
});

test("a worker that does not say is taken as before", () => {
  expect(hasLogin(undefined, "claude-cli")).toBe(false);
  expect(hasLogin({ runtime: "macos-gpu" }, "codex-cli")).toBe(true);
  expect(hasLogin({ runtime: "linux-cpu" }, "codex-cli")).toBe(false);
});
