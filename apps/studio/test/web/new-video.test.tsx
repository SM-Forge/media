// @vitest-environment jsdom
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { buildServer } from "../../src/index.js";
import { runMigrations } from "../../src/db/migrate.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { JobService } from "../../src/jobs/service.js";
import { createApi, type StudioApi } from "../../src/web/api.js";
import { NEW_CHANNEL } from "../../src/web/channel-form.js";
import { freshDatabase } from "../helpers/db.js";
import {
  alert,
  button,
  cleanup,
  click,
  dialog,
  field,
  render,
  text,
  type,
  until,
} from "./harness.js";

// V1-14 in the browser: the owner starts a video from a manual topic (FR-TP-1).

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
let app: FastifyInstance;
let api: StudioApi;
let channelId: string;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  queue = new JobQueue(fresh.url);
  const jobs = new JobService(fresh.database.db, queue);
  await jobs.start();
  app = buildServer({ db: fresh.database.db, jobs });
  api = createApi(await app.listen({ port: 0, host: "127.0.0.1" }));
  channelId = (
    await api.createChannel({
      ...NEW_CHANNEL,
      slug: "video-page",
      name: "Video Page",
      ctaKeyword: "VID",
    })
  ).id;
  const old = await api.createChannel({
    ...NEW_CHANNEL,
    slug: "retired",
    name: "Retired",
    ctaKeyword: "OLD",
  });
  await api.setArchived(old.id, true);
}, 60_000);
afterEach(cleanup);
afterAll(async () => {
  await app?.close();
  await queue?.stop();
  await fresh?.drop();
});

const options = (name: string) =>
  [...field<HTMLSelectElement>(name).options].map((o) => o.textContent);

test("a text topic starts a video and queues its research", async () => {
  await render(api, "/videos");
  await click(button("New video"));
  await until(() =>
    expect(options("channel")).toEqual(["Choose a channel", "Video Page"]),
  );
  await type(field<HTMLSelectElement>("channel"), channelId);
  await type(
    field<HTMLTextAreaElement>("topic"),
    "Three git aliases that save typing",
  );
  await type(field("title"), "Git aliases");
  await click(button("Start video"));

  await until(() => expect(text()).toContain("Started: research is queued."));
  await until(() => expect(text()).toContain("Git aliases"));
  const [video] = await api.videos(channelId);
  expect(video).toMatchObject({
    title: "Git aliases",
    topic: { type: "text", text: "Three git aliases that save typing" },
    status: "in_progress",
  });
});

test("an app promo asks for a web address, and says why it refuses a folder of the owner's home", async () => {
  await render(api, `/videos?channel=${channelId}`);
  await click(button("New video"));
  // The page's own filter is called "channel" too: wait for the dialog's.
  await until(() => {
    expect(button("Start video")!.disabled).toBe(false);
    expect(
      dialog()!.querySelector<HTMLSelectElement>('[name="channel"]')!.value,
    ).toBe(channelId);
  });
  await type(field<HTMLSelectElement>("topicType"), "app");
  await until(() =>
    expect(text()).toContain("Web address of the app's repository"),
  );
  await type(field("topic"), "../tasklet");
  await type(field("title"), "Tasklet");
  await click(button("Start video"));
  await until(() =>
    expect(alert()).toBe(
      "Give the web address of the repository. It starts with https://.",
    ),
  );
  await type(field("topic"), "/Users/someone/code/tasklet");
  expect(alert()).toBeFalsy();
  await click(button("Start video"));
  await until(() => expect(alert()).toContain("cannot read your home folder"));
  expect(await api.videos(channelId)).toHaveLength(1);

  await type(field("topic"), "https://github.com/example/tasklet");
  await click(button("Start video"));
  await until(() => expect(text()).toContain("Started: research is queued."));
  expect((await api.videos(channelId))[0]!.topic).toEqual({
    type: "app",
    repo: "https://github.com/example/tasklet",
  });
});

test("a URL topic is sent as a URL", async () => {
  await render(api, `/videos?channel=${channelId}`);
  await click(button("New video"));
  // The page's own filter is called "channel" too: wait for the dialog's.
  await until(() => {
    expect(button("Start video")!.disabled).toBe(false);
    expect(
      dialog()!.querySelector<HTMLSelectElement>('[name="channel"]')!.value,
    ).toBe(channelId);
  });
  await type(field<HTMLSelectElement>("topicType"), "url");
  await type(field("topic"), " https://example.org/git-aliases ");
  await type(field("title"), "Aliases article");
  await click(button("Start video"));
  await until(() => expect(text()).toContain("Started: research is queued."));
  const videos = await api.videos(channelId);
  expect(videos[0]).toMatchObject({
    title: "Aliases article",
    topic: { type: "url", url: "https://example.org/git-aliases" },
  });
});
