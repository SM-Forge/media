import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { build } from "vite";
import { test, type TestAPI } from "vitest";
import { startLab } from "../helpers/lab.js";

// A real Studio and its built pages, for check.ts to look at in a real browser:
// jsdom has no layout. GitHub's runners have Chrome; elsewhere, CHROME says
// where one is, and without it these tests are skipped.

export type Lab = Awaited<ReturnType<typeof startLab>>;
export const chrome =
  process.env.CHROME ??
  ["/usr/bin/google-chrome"].find((path) => existsSync(path));
/** In CI it runs without Chrome too, and fails. */
export const there: TestAPI = test.skipIf(
  !chrome && !process.env.CI,
) as TestAPI;
const run = promisify(execFile);

/** The browser never opened its first tab, so no page was looked at yet. */
const NOT_UP = "Target.createTarget: Chrome did not answer";

/** What check.ts says, and the code it ends with. A busy machine now and then
    does not get its browser up in time: that one starts once more. */
export const check = async (...args: string[]) => {
  const first = await checkOnce(args);
  return first.code !== 0 && first.said.includes(NOT_UP)
    ? checkOnce(args)
    : first;
};

const checkOnce = (args: string[]) =>
  run(
    process.execPath,
    [
      "--experimental-strip-types",
      fileURLToPath(new URL("check.ts", import.meta.url)),
      ...["--chrome", chrome!],
      ...args,
    ],
    { maxBuffer: 64 * 1024 * 1024 },
  ).then(
    ({ stdout }) => ({ code: 0, said: stdout }),
    (error: { code: number; stdout: string; stderr: string }) => ({
      code: error.code,
      said: error.stdout + error.stderr,
    }),
  );

/** The Studio on its own database, with what `fill` puts in it. */
export async function openStudio(fill: (lab: Lab) => Promise<unknown>) {
  const web = mkdtempSync(join(tmpdir(), "media-pages-"));
  const lab = await startLab();
  await build({
    root: fileURLToPath(new URL("../..", import.meta.url)),
    logLevel: "error",
    build: { outDir: web, emptyOutDir: true },
  });
  await fill(lab);
  const { port } = lab.app.server.address() as AddressInfo;
  const at = ["--web", web, "--api", `http://127.0.0.1:${port}`];
  return {
    args: at,
    look: (...args: string[]) => check(...at, ...args),
    close: async () => {
      rmSync(web, { recursive: true, force: true });
      await lab.stop();
    },
  };
}
