// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { buildServer } from "../../src/index.js";
import { runMigrations } from "../../src/db/migrate.js";
import { AssetService } from "../../src/storage/assets.js";
import type { ObjectStore } from "../../src/storage/object-store.js";
import { createApi, type StudioApi } from "../../src/web/api.js";
import { NEW_CHANNEL } from "../../src/web/channel-form.js";
import { freshDatabase } from "../helpers/db.js";
import { soundChoice } from "../helpers/sounds.js";
import { freshStore } from "../helpers/storage.js";
import {
  alert,
  button,
  choose,
  cleanup,
  click,
  dialog,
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

/** The item with its version and details, whom it is for, and its licence with its source. */
const rows = () =>
  [...document.querySelectorAll("tbody tr")].map((tr) => {
    // One word for each line of a cell.
    const said = (e: Element) =>
      [...e.childNodes].map((n) => n.textContent).join(" | ");
    return [...tr.querySelectorAll("td")].slice(0, -1).map(said);
  });
const OWN = "Made by the owner | owner";
const REPLACED = "replaced by the channel’s own";

test("opens on the scenes, drawn as the default brand or as the channel", async () => {
  await render(api, "/channels");
  await click(link("Library"));
  await until(() =>
    expect(document.querySelectorAll(".scene-card").length).toBeGreaterThan(8),
  );
  expect(heading()).toBe("Library");
  const names = [...document.querySelectorAll(".scene-card b")].map(
    (b) => b.textContent,
  );
  // The latest version of each, once.
  expect(new Set(names.map((n) => n!.split("@")[0])).size).toBe(names.length);
  expect(names).toContain("presenter@3");
  // Replaced since: older videos still play them, nobody is offered them.
  expect(names).not.toContain("avatar-talk@2");
  expect(text()).toContain("Shown for a channel with an avatar");
  await type(field<HTMLSelectElement>("channel"), channelId);
  await until(() => expect(location()).toBe(`/library?channel=${channelId}`));
  await until(() =>
    expect(document.querySelectorAll(".scene-card").length).toBeGreaterThan(8),
  );
});

test("global items, then what a channel sees, with what it does not use marked", async () => {
  await render(api, "/library?kind=prompt");
  await until(() =>
    expect(rows()).toEqual([
      ["hook | Version 2", "Every channel", OWN],
      ["hook | Version 1, older version", "Every channel", OWN],
    ]),
  );
  await type(field<HTMLSelectElement>("channel"), channelId);
  await until(() =>
    expect(rows()).toEqual([
      ["hook | Version 1", "Lib Page", OWN],
      [`hook | Version 2, ${REPLACED}`, "Every channel", OWN],
      [`hook | Version 1, ${REPLACED}`, "Every channel", OWN],
    ]),
  );
  expect(location()).toBe(`/library?kind=prompt&channel=${channelId}`);
});

test("adds a channel music item with its file, and shows it", async () => {
  await render(api, `/library?channel=${channelId}`);
  await until(() => expect(button("Prompts3")).toBeTruthy());
  await click(button("Add an item"));
  await type(field<HTMLSelectElement>("scope"), "channel");
  await type(field<HTMLSelectElement>("kind"), "music");
  await type(field("key"), "lofi");
  await type(field<HTMLSelectElement>("licence"), "Pixabay");
  await type(field("source"), "https://example.org/lofi");
  await type(
    field<HTMLTextAreaElement>("meta"),
    '{"bpm": 90, "tags": ["calm"]}',
  );
  await choose(
    field("file"),
    new File([new Uint8Array([1, 2, 3])], "lofi.mp3", { type: "audio/mpeg" }),
  );
  await click(button("Add the item"));
  await until(() =>
    expect(rows()).toEqual([
      [
        'lofi | Version 1 | File, bpm: 90, tags: ["calm"]',
        "Lib Page",
        "Pixabay Content License | https://example.org/lofi",
      ],
    ]),
  );
  expect(dialog()).toBeNull();
  const [lofi] = await api.library({ channelId, kind: "music" });
  expect(lofi).toMatchObject({
    scope: "channel",
    channelId,
    key: "lofi",
    licence: "Pixabay",
    meta: { bpm: 90, tags: ["calm"] },
    assetId: expect.any(String),
  });
});

test("warns about, and shows the refusal of, a non-commercial music licence", async () => {
  await render(api, "/library?kind=music");
  await until(() => expect(text()).toContain("No music yet."));
  await click(button("Add an item"));
  await type(field("key"), "nc-track");
  await type(field<HTMLSelectElement>("licence"), "__other__");
  await type(field("otherLicence"), "Free for YouTube");
  await type(field("source"), "https://example.org/nc");
  expect(dialog()!.textContent).toContain(
    "An item of the kind “Music” needs a licence that allows commercial use",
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
  await click(button("Cancel"));
  expect(dialog()).toBeNull();
});

test("deletes an item after a confirmation", async () => {
  await render(api, "/library?kind=prompt");
  await until(() => expect(rows()).toHaveLength(2));
  const del = () =>
    document.querySelector('[aria-label="Delete hook, version 1"]');
  await click(del());
  await click(button("Cancel"));
  expect(rows()).toHaveLength(2);
  await click(del());
  await click(button("Delete the item"));
  await until(() =>
    expect(rows()).toEqual([["hook | Version 2", "Every channel", OWN]]),
  );
  expect(text()).toContain("The item is deleted");
});

test("the drawings of the channel's videos, each as it was in its video", async () => {
  await render(api, "/library?kind=drawing");
  await until(() => expect(text()).toContain("No drawings yet."));
  expect(text()).toContain("When you approve a finished video");
  const { answers } = JSON.parse(
    readFileSync(
      join(__dirname, "../../../worker/test/fixtures/drawing/clock.json"),
      "utf8",
    ),
  ) as { answers: object[] };
  await api.createLibraryItem({
    scope: "channel",
    channelId,
    kind: "drawing",
    key: "clock",
    version: 1,
    meta: {
      video: "The clock",
      scene: "drawing@1",
      props: { brief: "A clock at night", instead: null, drawing: answers[1] },
      durationMs: 7300,
      look: "paper",
      side: "dark",
    },
    assetId: null,
    licence: "own",
    source: "agent",
  });
  await cleanup();
  await render(api, `/library?kind=drawing&channel=${channelId}`);
  await until(() => expect(text()).toContain("The clock"));
  expect(text()).toContain("A clock at night");
  // They come from videos, not from the form.
  await click(button("Add an item"));
  expect(
    [...field<HTMLSelectElement>("kind").options].map((o) => o.value),
  ).not.toContain("drawing");
});

test("the sounds the owner never wants to hear again are listed, and can be allowed again (FR-SD-4)", async () => {
  await render(api, "/library?kind=sfx");
  await until(() =>
    expect(text()).toContain("its sounds are kept here, and so are the ones"),
  );
  await cleanup();
  const { sound, title, collection, source, licence, credit, page } =
    soundChoice("cc0-door", { title: "Door slam" });
  const about = { sound, title, collection, source, licence, credit, page };
  await api.banSound({ about, banned: true });
  await render(api, "/library?kind=sfx");
  await until(() => expect(text()).toContain("Door slam"));
  expect(text()).toContain("Never again");
  await click(button("Delete cc0-door, version 1"));
  await until(() =>
    expect(dialog()?.textContent).toContain("Forget the sound “Door slam”?"),
  );
  await click(button("Cancel"));
  await click(button("Allow again: Door slam"));
  await until(() => expect(text()).not.toContain("Door slam"));
});
