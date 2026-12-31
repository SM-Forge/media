// @vitest-environment jsdom
import type { FastifyInstance } from "fastify";
import { act } from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "vitest";
import { runMigrations } from "../../src/db/migrate.js";
import { buildServer } from "../../src/index.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { VoiceService } from "../../src/voices/service.js";
import { ApiError, createApi, type StudioApi } from "../../src/web/api.js";
import { NEW_CHANNEL } from "../../src/web/channel-form.js";
import { freshDatabase } from "../helpers/db.js";
import {
  button,
  cleanup,
  click,
  dialog,
  field,
  render,
  type,
  until,
} from "./harness.js";

// #489, rule L8: after a refusal the reason stands at its field, comes into
// sight and gets the focus, in each form in the same way (refusal.tsx).

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
let app: FastifyInstance;
let api: StudioApi;
let id: string;
/** What came into sight, in this order. */
let seen: string[] = [];

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  queue = new JobQueue(fresh.url);
  app = buildServer({
    ...{ db: fresh.database.db, queue },
    voices: new VoiceService(fresh.database.db, queue, undefined as never),
  });
  api = createApi(await app.listen({ port: 0, host: "127.0.0.1" }));
  id = (
    await api.createChannel({
      ...NEW_CHANNEL,
      ...{ slug: "refused", name: "Refused", ctaKeyword: "NO" },
    })
  ).id;
  // jsdom has no layout; the browser says whether it is in sight (layout.test.ts).
  Element.prototype.scrollIntoView = function () {
    seen.push(this.textContent);
  };
}, 60_000);
beforeEach(() => {
  seen = [];
});
afterEach(cleanup);
afterAll(async () => {
  await app?.close();
  await queue?.stop();
  await fresh?.drop();
});

const submit = (form: HTMLFormElement | null | undefined) =>
  act(async () => form!.requestSubmit());
const focused = () => document.activeElement!;
/** The reason has the focus, was scrolled to, and stands at this field, which is marked. */
const refusedAt = async (name: string, words: RegExp) => {
  await until(() => {
    expect(focused().textContent).toMatch(words);
    expect(focused().getAttribute("role")).toBe("alert");
    expect(field(name).closest(".field")!.textContent).toContain(
      focused().textContent,
    );
  });
  expect(seen.at(-1)).toMatch(words);
  expect(field(name).getAttribute("aria-invalid")).toBe("true");
};

test("Library: each reason of the Studio stands at its field, and the first one gets the focus", async () => {
  await render(api, "/library?kind=font");
  await until(() => expect(button("Add an item")).toBeTruthy());
  await click(button("Add an item"));
  await submit(dialog()!.querySelector<HTMLFormElement>("form"));
  await refusedAt("key", /./);
  expect(field("source").getAttribute("aria-invalid")).toBe("true");
  expect(field("licence").getAttribute("aria-invalid")).toBeNull();
  // Said at the fields, so not once more in a list.
  expect(dialog()!.querySelector(".error li")).toBeNull();

  await type(field("key"), "font-mine");
  await submit(dialog()!.querySelector<HTMLFormElement>("form"));
  await refusedAt("source", /./);
  expect(field("key").getAttribute("aria-invalid")).toBeNull();
});

test("New video: a refused address is marked, and again when it is sent again", async () => {
  await render(api, `/channels/${id}`);
  await until(() => expect(button("Make a video")).toBeTruthy());
  await click(button("Make a video"));
  await until(() => expect(field("topicType")).toBeTruthy());
  await type(field<HTMLSelectElement>("topicType"), "app");
  await type(field("topic"), "/home/me/app");
  await submit(dialog()!.querySelector<HTMLFormElement>("form"));
  await refusedAt("topic", /./);
  const times = seen.length;
  field("topic").focus();
  await submit(dialog()!.querySelector<HTMLFormElement>("form"));
  await until(() => expect(seen.length).toBeGreaterThan(times));
  await refusedAt("topic", /./);
  await type(field("topic"), "https://example.org/a");
  expect(field("topic").getAttribute("aria-invalid")).toBeNull();
});

test("a refusal that is about no field gets the focus where it stands", async () => {
  await render(
    {
      ...api,
      createVideo: () => Promise.reject(new ApiError(409, "Not today.")),
    },
    `/channels/${id}`,
  );
  await until(() => expect(button("Make a video")).toBeTruthy());
  await click(button("Make a video"));
  await until(() =>
    expect(
      dialog()?.querySelector<HTMLButtonElement>(".primary")?.disabled,
    ).toBe(false),
  );
  await submit(dialog()!.querySelector<HTMLFormElement>("form"));
  await until(() => expect(focused().textContent).toBe("Not today."));
  expect(seen.at(-1)).toBe("Not today.");
  expect(dialog()!.querySelector("[aria-invalid=true]")).toBeNull();
});

test("a new channel: the first field to fix, and no reason takes the focus from who types", async () => {
  await render(api, "/channels/new");
  await until(() => expect(dialog()).toBeTruthy());
  await submit(dialog()!.querySelector<HTMLFormElement>("form"));
  await refusedAt("name", /Give the channel a name/);
  await type(field("name"), "A name");
  field("slug").focus();
  await type(field("slug"), "Not A Slug");
  await until(() =>
    expect(field("slug").getAttribute("aria-invalid")).toBe("true"),
  );
  expect(focused()).toBe(field("slug"));
});

test("a channel: Save is outside its form, and still shows the field on its own tab", async () => {
  await render(api, `/channels/${id}?tab=basics`);
  await until(() => expect(field("name")).toBeTruthy());
  await type(field("name"), "");
  await until(() => expect(button("Save")).toBeTruthy());
  await click(button("Save"));
  await refusedAt("name", /Give the channel a name/);
});

test("when a channel posts: an hour without a day", async () => {
  await render(api, `/channels/${id}?tab=posting`);
  await until(() => expect(button("Mon, Wed and Fri at 18:00")).toBeTruthy());
  await click(button("Mon, Wed and Fri at 18:00"));
  for (const day of ["Monday", "Wednesday", "Friday"]) await click(button(day));
  await submit(document.querySelector<HTMLFormElement>("form.posting-tab"));
  await until(() => expect(focused().textContent).toMatch(/at least one day/));
  expect(document.querySelector(".days.wrong")).toBeTruthy();
});

test("a voice's new name: the Studio's reason stands at the field, whatever its name is", async () => {
  const error = new ApiError(422, "invalid voice", [
    { path: ["name"], message: "Another voice has this name" },
  ]);
  const made = await api.createVoice({
    ...{ name: "Mine", language: "en", takeIds: [] },
    voice: NEW_CHANNEL.voice,
  });
  await render(
    { ...api, renameVoice: () => Promise.reject(error) },
    `/voices/${made.id}`,
  );
  await until(() => expect(button("Rename")).toBeTruthy());
  await click(button("Rename"));
  await type(field("voiceName"), "Other");
  await submit(dialog()!.querySelector<HTMLFormElement>("form"));
  await refusedAt("voiceName", /Another voice has this name/);
});
