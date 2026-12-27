import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Exec, ProcessRequest } from "@media/agents";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  CHECK_EVERY_MS,
  FAILED_FOR_MS,
  selfUpdate,
} from "../src/self-update.js";
import type { StudioClient } from "../src/studio-client.js";
import { Worker } from "../src/worker.js";

// V12-12 (ADR-M13, TRD §10.2): the native worker follows `main`. The scripts
// run on real Git repositories; npm, uv, infisical and node are stand-ins.

const LAUNCHD = new URL("../launchd/", import.meta.url).pathname;

let home: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "self-update-")));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const state = (name: string) => join(home, ".local/state/media-worker", name);
const setState = (name: string, body: string) => {
  mkdirSync(join(home, ".local/state/media-worker"), { recursive: true });
  writeFileSync(state(name), body);
};

describe("noticing a new commit", () => {
  const RUNNING = "a".repeat(40);
  const LATEST = "b".repeat(40);
  let clock: number;
  let latest: string | Error;
  const exec: Exec = async ({ args }: ProcessRequest) => {
    if (args[0] === "ls-remote" && latest instanceof Error) throw latest;
    const stdout =
      args[0] === "rev-parse"
        ? `${RUNNING}\n`
        : `${latest as string}\trefs/heads/main\n`;
    return { code: 0, stdout, stderr: "", timedOut: false, durationMs: 1 };
  };
  const later = () => (clock += CHECK_EVERY_MS);
  beforeEach(() => {
    clock = Date.now();
    latest = LATEST;
  });

  test("a new commit on main waits; the same one does not", async () => {
    const update = await selfUpdate(exec, home, home, () => clock);
    expect(update?.commit).toBe("aaaaaaa");
    later();
    expect(await update?.waits()).toBe(true);
    latest = RUNNING;
    later();
    expect(await update?.waits()).toBe(false);
  });

  test("main is looked at every 2 minutes at most", async () => {
    const spy = vi.fn(exec);
    const update = await selfUpdate(spy, home, home, () => clock);
    expect(await update?.waits()).toBe(false);
    clock += CHECK_EVERY_MS - 1;
    expect(await update?.waits()).toBe(false);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  test("no network means no update", async () => {
    const update = await selfUpdate(exec, home, home, () => clock);
    latest = new Error("offline");
    later();
    expect(await update?.waits()).toBe(false);
  });

  test("a commit that failed waits again after an hour only", async () => {
    setState("failed", `${LATEST}\n`);
    utimesSync(state("failed"), clock / 1000, clock / 1000);
    const update = await selfUpdate(exec, home, home, () => clock);
    later();
    expect(await update?.waits()).toBe(false);
    clock += FAILED_FOR_MS;
    expect(await update?.waits()).toBe(true);
  });

  test("outside a checkout there is nothing to update", async () => {
    const none: Exec = async () => ({
      code: 128,
      stdout: "",
      stderr: "not a git repository",
      timedOut: false,
      durationMs: 1,
    });
    expect(await selfUpdate(none, home, home)).toBeUndefined();
  });
});

test("the worker finishes its job, then stops for the update", async () => {
  const events: string[] = [];
  const studio = {
    claim: async () => {
      events.push("claim");
      return { id: "j1", kind: "research", attempt: 1, input: {} };
    },
    heartbeat: async () => true,
    complete: async () => void events.push("complete"),
  } as unknown as StudioClient;
  const waits = vi
    .fn<() => Promise<boolean>>()
    .mockResolvedValueOnce(false)
    .mockResolvedValue(true);
  const log = vi.fn();
  await new Worker(
    {
      studioUrl: "http://studio",
      workerToken: "t",
      runtime: "macos-gpu",
      workdirRoot: home,
      heartbeatMs: 1000,
      places: { ai: 1, voice: 0, render: 0 },
      handlers: "noop",
      drawingCorrection: "whole",
      storyboardWay: "whole",
      storyboardCorrectionEffort: undefined,
      whisperModel: undefined,
      youtubeApiKey: undefined,
      commit: "aaaaaaa",
    },
    studio,
    { research: async () => ({ output: {}, assetIds: [] }) },
    log,
    waits,
  ).run(new AbortController().signal);
  expect(events).toEqual(["claim", "complete"]);
  expect(log).toHaveBeenCalledWith(
    "info",
    "worker started",
    expect.objectContaining({ commit: "aaaaaaa" }),
  );
  expect(log).toHaveBeenLastCalledWith("info", "worker stopped");
});

describe("launchd/update.sh", () => {
  let origin: string;
  let checkout: string;
  let bin: string;
  let record: string;

  const env = () => ({
    HOME: home,
    PATH: `${bin}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: "0",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t",
  });
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", env: env() }).trim();
  const stub = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  /** Commits `files` on main, as a merge would. */
  const merge = (files: Record<string, string>): string => {
    for (const [name, body] of Object.entries(files)) {
      mkdirSync(join(origin, name, ".."), { recursive: true });
      writeFileSync(join(origin, name), body);
    }
    git(origin, "add", "-A");
    git(origin, "commit", "-q", "-m", "change");
    return git(origin, "rev-parse", "HEAD");
  };
  const update = () =>
    spawnSync("/bin/sh", ["apps/worker/launchd/update.sh"], {
      cwd: checkout,
      encoding: "utf8",
      env: env(),
    });
  const head = () => git(checkout, "rev-parse", "HEAD");
  const recorded = () =>
    existsSync(record) ? readFileSync(record, "utf8") : "";

  beforeEach(() => {
    origin = join(home, "origin");
    checkout = join(home, "media");
    bin = join(home, "bin");
    record = join(home, "record");
    mkdirSync(origin);
    mkdirSync(bin);
    // `npm` fails to build a checkout that holds a file named `broken`.
    stub("npm", `echo "npm $1" >> "${record}"\n[ ! -e broken ]`);
    stub("uv", `echo "uv $1" >> "${record}"`);
    git(origin, "init", "-q", "-b", "main");
    merge({
      "apps/worker/launchd/update.sh": readFileSync(
        join(LAUNCHD, "update.sh"),
        "utf8",
      ),
      "apps/worker/launchd/start.sh": readFileSync(
        join(LAUNCHD, "start.sh"),
        "utf8",
      ),
      "apps/worker/clone/uv.lock": "1",
      ".gitignore": ".venv\n",
    });
    git(home, "clone", "-q", origin, checkout);
    mkdirSync(join(checkout, "apps/worker/clone/.venv"));
  });

  test("builds the new commit once, without the clone's environment when it did not change", () => {
    const next = merge({ "a.txt": "1" });
    expect(update().status).toBe(0);
    expect(head()).toBe(next);
    expect(readFileSync(state("built"), "utf8").trim()).toBe(next);
    expect(recorded()).toBe("npm ci\nnpm run\n");
    expect(update().status).toBe(0);
    expect(recorded()).toBe("npm ci\nnpm run\n");
  });

  test("syncs the clone's environment when it changed", () => {
    merge({ "apps/worker/clone/uv.lock": "2" });
    expect(update().status).toBe(0);
    expect(recorded()).toBe("npm ci\nnpm run\nuv sync\nuv run\n");
  });

  test.each(["directed", "sounds"])(
    "syncs the %s environment only where it is installed",
    (project) => {
      merge({ [`apps/worker/${project}/uv.lock`]: "1" });
      expect(update().status).toBe(0);
      expect(recorded()).toBe("npm ci\nnpm run\n");
      mkdirSync(join(checkout, `apps/worker/${project}/.venv`));
      merge({ [`apps/worker/${project}/uv.lock`]: "2" });
      expect(update().status).toBe(0);
      expect(recorded()).toBe(
        "npm ci\nnpm run\nnpm ci\nnpm run\nuv sync\nuv run\n",
      );
    },
  );

  test("a build that fails goes back to the commit that worked, and is not tried again", () => {
    const good = head();
    const bad = merge({ broken: "" });
    const run = update();
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("failed");
    expect(head()).toBe(good);
    expect(readFileSync(state("failed"), "utf8").trim()).toBe(bad);
    const before = recorded();
    expect(update().status).toBe(0);
    expect(recorded()).toBe(before);
    // The next merge is.
    rmSync(join(origin, "broken"));
    const fixed = merge({ "a.txt": "1" });
    expect(update().status).toBe(0);
    expect(head()).toBe(fixed);
    expect(existsSync(state("failed"))).toBe(false);
  });

  test("without a network, the version it has stays", () => {
    setState("built", head());
    rmSync(origin, { recursive: true });
    const run = update();
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("could not be fetched");
    expect(recorded()).toBe("");
  });

  test("local changes are never overwritten", () => {
    const before = head();
    writeFileSync(join(checkout, "apps/worker/clone/uv.lock"), "mine");
    const next = merge({ "a.txt": "1" });
    expect(update().stdout).toContain("local changes");
    expect(head()).toBe(before);
    expect(
      readFileSync(join(checkout, "apps/worker/clone/uv.lock"), "utf8"),
    ).toBe("mine");
    expect(readFileSync(state("failed"), "utf8").trim()).toBe(next);
  });

  describe("start.sh", () => {
    const start = () =>
      spawnSync("/bin/sh", [join(checkout, "apps/worker/launchd/start.sh")], {
        cwd: checkout,
        encoding: "utf8",
        env: {
          ...env(),
          WORKER_PROJECT_ID: "6f1c1b7e-0000-4000-8000-000000000001",
        },
      });
    beforeEach(() => {
      const config = join(home, ".config/media-worker");
      mkdirSync(config, { recursive: true });
      writeFileSync(
        join(config, "identity"),
        "INFISICAL_UNIVERSAL_AUTH_CLIENT_ID=6f1c1b7e-0000-4000-8000-0000000000aa\nINFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET=client-secret\n",
      );
      chmodSync(join(config, "identity"), 0o600);
      stub(
        "infisical",
        `echo "infisical $1 update=$WORKER_SELF_UPDATE" >> "${record}"; echo token`,
      );
      stub(
        "npm",
        `echo "npm $1 token=\${INFISICAL_TOKEN:-none} secret=\${INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET:-none}" >> "${record}"\n[ ! -e broken ]`,
      );
    });

    test("updates before it reads any secret", () => {
      const next = merge({ "a.txt": "1" });
      expect(start().status).toBe(0);
      expect(head()).toBe(next);
      expect(recorded()).toBe(
        "npm ci token=none secret=none\nnpm run token=none secret=none\ninfisical login update=on\ninfisical run update=on\n",
      );
    });

    test("starts even when nothing builds", () => {
      stub("npm", "exit 1");
      merge({ "a.txt": "1" });
      expect(start().status).toBe(0);
      expect(recorded()).toContain("infisical run update=on");
    });

    test("one file switches it off", () => {
      const before = head();
      merge({ "a.txt": "1" });
      writeFileSync(join(home, ".config/media-worker/no-self-update"), "");
      expect(start().status).toBe(0);
      expect(head()).toBe(before);
      expect(recorded()).toBe(
        "infisical login update=off\ninfisical run update=off\n",
      );
    });
  });
});
