// @vitest-environment jsdom
import {
  DEFAULT_AGENT_CHOICES,
  type StudioStatus,
  type SystemInfo,
} from "@media/schema";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { runMigrations } from "../../src/db/migrate.js";
import { buildServer } from "../../src/index.js";
import { createApi, type StudioApi } from "../../src/web/api.js";
import { themeChoice } from "../../src/web/theme.js";
import { freshDatabase } from "../helpers/db.js";
import {
  button,
  cleanup,
  click,
  field,
  render,
  text,
  type,
  until,
} from "./harness.js";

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
  expect(card("Autopilot and messages")).toContain("Messages are off");
  expect(card("Storage")).toContain("There is no database backup.");
  await until(() =>
    expect(card("Worker")).toContain("No worker has connected yet."),
  );
});

test("shows the storage per class, warns when it fills up, and the worker", async () => {
  const system: SystemInfo = {
    telegram: true,
    lastBackupAt: "2026-12-27T15:00:00.000Z",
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
  expect(card("Storage")).toContain("Last successful backup");
  expect(card("Storage")).toContain("Final videos, voice samples");
  expect(card("Autopilot and messages")).toContain("Connected");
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

test("the model and the effort of each kind of work, per agent (FR-PL-11)", async () => {
  const shown = (name: string) => field<HTMLSelectElement>(name)?.value;
  const saved = async () => (await api.settings()).agents;
  await render(api, "/settings");
  await until(() => expect(shown("model-script")).toBe("claude-opus-5-6"));
  expect(shown("effort-script")).toBe("high");
  expect(button("Use the recommended ones")).toBeFalsy();

  await type(field("model-drawing"), "claude-sonnet-5-6");
  await until(() => expect(card("Models")).toContain("Recommended: Opus 5.6"));
  await type(field("effort-drawing"), "high");
  await until(async () =>
    expect((await saved()).drawing["claude-cli"]).toEqual({
      model: "claude-sonnet-5-6",
      effort: "high",
    }),
  );

  // For both agents: the next real videos are the comparison (#134).
  expect(card("Models")).toMatch(/not\s+compared on real videos yet/);
  await click(button("Codex"));
  expect(card("Models")).toMatch(/not\s+compared on real videos yet/);
  expect(shown("model-drawing")).toBe("gpt-6.3-astra");
  await type(field("effort-trend_scan"), "medium");
  await until(async () =>
    expect((await saved()).trend_scan["codex-cli"].effort).toBe("medium"),
  );

  // It shows at once, and can be clicked when the save before it is answered.
  await until(() =>
    expect(button("Use the recommended ones")!.disabled).toBe(false),
  );
  await click(button("Use the recommended ones"));
  await until(async () => expect(await saved()).toEqual(DEFAULT_AGENT_CHOICES));
});

test("a choice that could not be saved goes back, and says so", async () => {
  await render(
    { ...api, updateSettings: () => Promise.reject(new Error("no answer")) },
    "/settings",
  );
  await until(() => expect(field("model-script")).toBeTruthy());
  await type(field("model-script"), "claude-haiku-5-5");
  await until(() =>
    expect(document.body.textContent).toContain("The choice did not change"),
  );
  expect(field<HTMLSelectElement>("model-script").value).toBe(
    "claude-opus-5-6",
  );
});

test("Settings says when the backup status could not be checked", async () => {
  await render(
    {
      ...api,
      system: async () => ({
        telegram: false,
        storage: null,
        lastBackupAt: "unavailable",
      }),
    },
    "/settings",
  );
  await until(() =>
    expect(card("Storage")).toContain(
      "The Studio could not check the last backup.",
    ),
  );
});
