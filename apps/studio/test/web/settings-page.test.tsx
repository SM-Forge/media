// @vitest-environment jsdom
import type { StudioStatus, SystemInfo } from "@media/schema";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { runMigrations } from "../../src/db/migrate.js";
import { buildServer } from "../../src/index.js";
import { createApi, type StudioApi } from "../../src/web/api.js";
import { themeChoice } from "../../src/web/theme.js";
import { freshDatabase } from "../helpers/db.js";
import { button, cleanup, click, render, text, until } from "./harness.js";

// V12-08a: the Settings page says what is connected, stored and running.

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let app: FastifyInstance;
let api: StudioApi;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  app = buildServer({ db: fresh.database.db });
  api = createApi(await app.listen({ port: 0, host: "127.0.0.1" }));
}, 60_000);
afterEach(cleanup);
afterAll(async () => {
  await app?.close();
  await fresh?.drop();
});

const card = (name: string) =>
  document.querySelector(`.card[aria-label="${name}"]`)?.textContent ?? "";

test("a studio with nothing connected says so", async () => {
  await render(api, "/settings");
  await until(() => expect(card("Storage")).toContain("No object storage"));
  expect(card("Pipeline")).toContain("Messages are off");
  await until(() =>
    expect(card("Worker")).toContain("No worker has connected yet."),
  );
});

test("shows the storage per class, warns when it fills up, and the worker", async () => {
  const system: SystemInfo = {
    telegram: true,
    storage: {
      bytes: { keep: 310e6, "14d": 500, "60d": 8.2e9 },
      limitBytes: 10e9,
      alertBytes: 8e9,
    },
  };
  const status: StudioStatus = {
    jobs: [],
    workers: [
      {
        id: "w1",
        runtime: "macos-gpu",
        commit: "0123456789abcdef",
        state: "idle",
        lastSeenAt: new Date().toISOString(),
      },
      {
        id: "w0",
        runtime: null,
        commit: null,
        state: "offline",
        lastSeenAt: "2026-12-01T00:00:00.000Z",
      },
    ],
  };
  await render(
    {
      ...api,
      system: () => Promise.resolve(system),
      status: () => Promise.resolve(status),
    },
    "/settings",
  );
  await until(() => expect(card("Storage")).toContain("8.51 GB of 10 GB"));
  expect(card("Storage")).toContain("Kept: 310 MB");
  expect(card("Storage")).toContain("Drafts: 1 KB");
  expect(card("Storage")).toContain("Finished: 8.2 GB");
  expect(card("Storage")).toContain("Almost full.");
  expect(card("Pipeline")).toContain("Connected");
  expect(card("Worker")).toContain("version 0123456");
  expect(card("Worker")).toContain("Ready");
  expect(card("Worker")).not.toContain("Not connected");
});

test("the theme is chosen here", async () => {
  await render(api, "/settings");
  await until(() => expect(button("Light")).toBeTruthy());
  await click(button("Light"));
  expect(document.documentElement.dataset.theme).toBe("light");
  expect(button("Light")!.getAttribute("aria-pressed")).toBe("true");
  await click(button("As the Mac"));
  expect(themeChoice()).toBe("system");
  expect(text()).toContain("Appearance");
});
