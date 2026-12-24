// @vitest-environment jsdom
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { buildServer } from "../../src/index.js";
import { runMigrations } from "../../src/db/migrate.js";
import { AssetService } from "../../src/storage/assets.js";
import type { ObjectStore } from "../../src/storage/object-store.js";
import { createApi, type StudioApi } from "../../src/web/api.js";
import { NEW_CHANNEL } from "../../src/web/channel-form.js";
import { freshDatabase } from "../helpers/db.js";
import { freshStore } from "../helpers/storage.js";
import {
  alert,
  button,
  choose,
  cleanup,
  click,
  field,
  heading,
  link,
  location,
  render,
  text,
  type,
  until,
} from "./harness.js";

// V1-12 in the browser: list, resolve, add (with a file) and delete library items.

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let store: ObjectStore;
let app: FastifyInstance;
let api: StudioApi;
let channelId: string;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  store = await freshStore();
  app = buildServer({
    db: fresh.database.db,
    store,
    assets: new AssetService(fresh.database.db, store),
  });
  api = createApi(await app.listen({ port: 0, host: "127.0.0.1" }));
  channelId = (
    await api.createChannel({
      ...NEW_CHANNEL,
      slug: "lib-page",
      name: "Lib Page",
      ctaKeyword: "LIB",
    })
  ).id;
  const base = {
    meta: {},
    assetId: null,
    licence: "own",
    source: "owner",
    channelId: null,
    scope: "global" as const,
  };
  await api.createLibraryItem({
    ...base,
    kind: "prompt",
    key: "hook",
    version: 1,
  });
  await api.createLibraryItem({
    ...base,
    kind: "prompt",
    key: "hook",
    version: 2,
  });
  await api.createLibraryItem({
    ...base,
    kind: "prompt",
    key: "hook",
    version: 1,
    scope: "channel",
    channelId,
  });
}, 60_000);
afterEach(cleanup);
afterAll(async () => {
  await app?.close();
  store?.destroy();
  await fresh?.drop();
});

const rows = () =>
  [...document.querySelectorAll("tbody tr")].map((tr) =>
    [...tr.querySelectorAll("td")].slice(0, 3).map((td) => td.textContent),
  );

test("global items, then what a channel sees, with the item in use marked", async () => {
  await render(api, "/channels");
  await click(link("Library"));
  // The "in use" marks come from a second query: wait for the whole table.
  await until(() =>
    expect(rows()).toEqual([
      ["prompt hook@2 in use", "global", "own"],
      ["prompt hook@1", "global", "own"],
    ]),
  );
  expect(heading()).toBe("Library");
  await type(field<HTMLSelectElement>("channel"), channelId);
  await until(() =>
    expect(rows().slice(0, 2)).toEqual([
      ["prompt hook@1 in use", "channel", "own"],
      ["prompt hook@2", "global", "own"],
    ]),
  );
  expect(location()).toBe(`/library?channel=${channelId}`);
});

test("adds a channel music item with its file", async () => {
  await render(api, `/library?channel=${channelId}`);
  await until(() => expect(rows()).toHaveLength(3));
  await type(field<HTMLSelectElement>("scope"), "channel");
  await type(field<HTMLSelectElement>("kind"), "music");
  await type(field("key"), "lofi");
  await type(field<HTMLSelectElement>("licence"), "Pixabay");
  await type(field("source"), "https://example.org/lofi");
  await type(field<HTMLTextAreaElement>("meta"), '{"bpm": 90}');
  await choose(
    field("file"),
    new File([new Uint8Array([1, 2, 3])], "lofi.mp3", { type: "audio/mpeg" }),
  );
  await click(button("Add the item"));
  await until(() => expect(text()).toContain("music lofi@1 in use (file)"));
  const [lofi] = await api.library({ channelId, kind: "music" });
  expect(lofi).toMatchObject({
    scope: "channel",
    channelId,
    key: "lofi",
    licence: "Pixabay",
    meta: { bpm: 90 },
    assetId: expect.any(String),
  });
});

test("warns about, and shows the refusal of, a non-commercial music licence", async () => {
  await render(api, "/library");
  await until(() => expect(rows()).toHaveLength(2));
  await type(field<HTMLSelectElement>("kind"), "music");
  await type(field("key"), "nc-track");
  await type(field<HTMLSelectElement>("licence"), "__other__");
  await type(field("otherLicence"), "Free for YouTube");
  await type(field("source"), "https://example.org/nc");
  expect(text()).toContain(
    "A music item needs a licence that allows commercial use",
  );
  await click(button("Add the item"));
  await until(() =>
    expect(alert()).toContain(
      "a music item needs a licence that allows commercial use; Free for YouTube does not",
    ),
  );
  await type(field<HTMLTextAreaElement>("meta"), "{oops");
  await click(button("Add the item"));
  await until(() => expect(alert()).toContain("Meta must be a JSON object."));
});

test("deletes an item after a confirmation", async () => {
  await render(api, "/library");
  await until(() => expect(rows()).toHaveLength(2));
  const del = () =>
    document.querySelector('[aria-label="Delete prompt hook@1"]');
  await click(del());
  await click(button("Cancel"));
  expect(rows()).toHaveLength(2);
  await click(del());
  await click(button("Delete the item"));
  await until(() => expect(rows()).toHaveLength(1));
  await until(() =>
    expect(rows()[0]).toEqual(["prompt hook@2 in use", "global", "own"]),
  );
});

test("an empty library says so", async () => {
  const bare = await freshDatabase();
  await runMigrations(bare.database);
  const server = buildServer({ db: bare.database.db });
  try {
    await render(
      createApi(await server.listen({ port: 0, host: "127.0.0.1" })),
      "/library",
    );
    await until(() => expect(text()).toContain("No items yet."));
    await cleanup();
  } finally {
    await server.close();
    await bare.drop();
  }
});
