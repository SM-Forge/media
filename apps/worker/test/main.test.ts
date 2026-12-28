import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

// V12-12, V13-5: launchd starts the new version only when this process has
// ended, with all that runs beside the lanes. So the real `main` is run here.

/** Its clock runs a thousand times as fast: `main` is looked at every 2 minutes. */
const FAST = `const now = Date.now, start = now(); Date.now = () => start + (now() - start) * 1000;`;

test("a new version on main ends the whole process", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "worker-main-")));
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
      { cwd, stdio: "pipe" },
    );
  const commit = (cwd: string) =>
    git(cwd, "commit", "-q", "--allow-empty", "-m", "one");
  git(home, "init", "-q", "-b", "main", "origin");
  commit(join(home, "origin"));
  git(home, "clone", "-q", "origin", "checkout");
  commit(join(home, "origin"));
  const asked = new Set<string>();
  // Nothing to do, for the lanes and for the uploads.
  const server = createServer((req, res) => {
    asked.add(req.url!);
    req.resume();
    setTimeout(() => res.writeHead(204).end(), 20);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const main = new URL("../src/main.ts", import.meta.url).pathname;
  const child = spawn(
    process.execPath,
    [
      "--conditions=source",
      `--import=${import.meta.resolve("tsx")}`,
      `--import=data:text/javascript,${encodeURIComponent(FAST)}`,
      main,
    ],
    {
      cwd: join(home, "checkout"),
      env: {
        PATH: process.env.PATH,
        HOME: home,
        STUDIO_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        WORKER_TOKEN: "test",
        WORKER_HANDLERS: "noop",
        WORKER_SELF_UPDATE: "on",
      },
    },
  );
  let said = "";
  child.stdout.on("data", (d: Buffer) => (said += d.toString()));
  child.stderr.on("data", (d: Buffer) => (said += d.toString()));
  const late = setTimeout(() => child.kill("SIGKILL"), 40_000);
  try {
    const code = await new Promise((r) => child.on("exit", r));
    expect(said).toContain("restarting to update");
    expect(code, said).toBe(0);
    expect([...asked].some((url) => url.includes("uploads"))).toBe(true);
  } finally {
    clearTimeout(late);
    server.close();
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);
