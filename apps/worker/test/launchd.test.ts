import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

// V1-26b (TRD §10.2): launchd starts the worker as `media-worker` through
// start.sh. It signs in to Infisical as a machine identity (no Keychain under
// launchd) and hands the worker its secrets, never the identity or the token.
// `infisical` and `node` are stand-ins that record what they were given.

const START = new URL("../launchd/start.sh", import.meta.url).pathname;
const PLIST = new URL(
  "../launchd/com.sm-forge.media-worker.plist",
  import.meta.url,
).pathname;

let home: string;
let bin: string;
let record: string;

const stub = (name: string, body: string) => {
  const path = join(bin, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
};

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "media-worker-home-"));
  bin = join(home, "bin");
  record = join(home, "record");
  mkdirSync(bin);
  mkdirSync(join(home, ".config/media-worker"), { recursive: true });
  // `infisical login` prints a token if it got the identity; `infisical run`
  // passes WORKER_TOKEN on, as the real one injects the project's secrets.
  stub(
    "infisical",
    `echo "infisical $*" >> "${record}"
case "$1" in
  login) [ "$INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET" = "client-secret" ] && echo "access-token" ;;
  run) shift; while [ "$1" != "--" ]; do shift; done; shift
       echo "token-seen-by-run=$INFISICAL_TOKEN" >> "${record}"
       WORKER_TOKEN=worker-secret exec "$@" ;;
esac`,
  );
  stub(
    "node",
    `echo "node $* | token=\${INFISICAL_TOKEN:-none} id=\${INFISICAL_UNIVERSAL_AUTH_CLIENT_ID:-none} secret=\${INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET:-none} worker=\${WORKER_TOKEN:-none}" >> "${record}"`,
  );
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const CLIENT_ID = "6f1c1b7e-0000-4000-8000-0000000000aa";
const identity = (
  mode: number,
  body = `INFISICAL_UNIVERSAL_AUTH_CLIENT_ID=${CLIENT_ID}\nINFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET=client-secret\n`,
) => {
  const path = join(home, ".config/media-worker/identity");
  writeFileSync(path, body);
  chmodSync(path, mode);
};

const start = () =>
  spawnSync("/bin/sh", [START], {
    cwd: home,
    encoding: "utf8",
    env: {
      HOME: home,
      PATH: `${bin}:/usr/bin:/bin`,
      WORKER_PROJECT_ID: "6f1c1b7e-0000-4000-8000-000000000001",
    },
  });

describe("launchd start.sh (V1-26b)", () => {
  test("signs in as the identity, then runs the worker with its secrets only", () => {
    identity(0o600);
    const run = start();
    expect(run.status).toBe(0);
    const lines = readFileSync(record, "utf8").trim().split("\n");
    expect(lines[0]).toBe(
      "infisical login --method=universal-auth --silent --plain",
    );
    expect(lines[1]).toBe(
      "infisical run --projectId=6f1c1b7e-0000-4000-8000-000000000001 --env=dev --path=/ --silent -- env -u INFISICAL_TOKEN node apps/worker/dist/main.js",
    );
    expect(lines[2]).toBe("token-seen-by-run=access-token");
    // The worker sees its secrets, never the identity or the Infisical token.
    expect(lines[3]).toBe(
      "node apps/worker/dist/main.js | token=none id=none secret=none worker=worker-secret",
    );
  });

  test("refuses to start without the identity file, or with one others can read", () => {
    const missing = start();
    expect(missing.status).toBe(78);
    expect(missing.stderr).toContain("identity is missing");
    identity(0o644);
    const open = start();
    expect(open.status).toBe(78);
    expect(open.stderr).toContain("must be mode 600");
  });

  test("a failed sign-in stops before the worker starts (launchd retries)", () => {
    identity(
      0o600,
      `INFISICAL_UNIVERSAL_AUTH_CLIENT_ID=${CLIENT_ID}\nINFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET=wrong\n`,
    );
    const run = start();
    expect(run.status).not.toBe(0);
    expect(readFileSync(record, "utf8")).not.toContain("node ");
  });

  test("the identity file is read as values, never run: a pasted <…> id is refused, unprinted", () => {
    identity(
      0o600,
      `INFISICAL_UNIVERSAL_AUTH_CLIENT_ID=<${CLIENT_ID}>\nINFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET=client-secret\n`,
    );
    const run = start();
    expect(run.status).toBe(78);
    expect(run.stderr).toContain("is not a UUID (no < > around it");
    expect(run.stderr).not.toContain(CLIENT_ID);
    expect(() => readFileSync(record, "utf8")).toThrow();
  });

  test("a secret with shell characters stays a value; a missing secret is refused", () => {
    // The stand-in signs in only with the exact secret, and $(…) never runs.
    stub(
      "infisical",
      `case "$1" in
  login) [ "$INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET" = '$(touch pwned) <a>' ] && echo "access-token" ;;
  run) echo ran >> "${record}" ;;
esac`,
    );
    identity(
      0o600,
      `INFISICAL_UNIVERSAL_AUTH_CLIENT_ID=${CLIENT_ID}\nINFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET=$(touch pwned) <a>`,
    );
    const run = start();
    expect(run.status).toBe(0);
    expect(readFileSync(record, "utf8")).toBe("ran\n");
    expect(() => readFileSync(join(home, "pwned"))).toThrow();
    identity(0o600, `INFISICAL_UNIVERSAL_AUTH_CLIENT_ID=${CLIENT_ID}\n`);
    const none = start();
    expect(none.status).toBe(78);
    expect(none.stderr).toContain("has no client secret");
  });

  test("the plist runs start.sh as media-worker and holds no secret", () => {
    const plist = readFileSync(PLIST, "utf8");
    expect(plist).toContain("<string>media-worker</string>");
    expect(plist).toContain("/apps/worker/launchd/start.sh");
    expect(plist).toContain("<string>@PROJECT_ID@</string>");
    // The worker's tools, Rhubarb included (V11-02b), are on its PATH.
    expect(plist).toContain("/Users/media-worker/.local/opt/rhubarb:");
    // V12-42: as Standard, macOS delays its timers and a film takes 3 times as long.
    expect(plist).toMatch(
      /<key>ProcessType<\/key>\s*<string>Interactive<\/string>/,
    );
    expect(plist).not.toMatch(/TOKEN|SECRET|KEY<\/key>/);
  });
});
