// @vitest-environment jsdom
import {
  ClaimedJob,
  NEVER_COPY,
  renderStyleMd,
  type ChannelInput,
} from "@media/schema";
import type { FastifyInstance } from "fastify";
import { act } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { runMigrations } from "../../src/db/migrate.js";
import { buildServer } from "../../src/index.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { JobService } from "../../src/jobs/service.js";
import { AssetService } from "../../src/storage/assets.js";
import type { ObjectStore } from "../../src/storage/object-store.js";
import { StyleService } from "../../src/styles/service.js";
import { createApi, type StudioApi } from "../../src/web/api.js";
import { NEW_CHANNEL } from "../../src/web/channel-form.js";
import { VoiceService } from "../../src/voices/service.js";
import { freshDatabase } from "../helpers/db.js";
import { freshStore } from "../helpers/storage.js";
import { styleGuide, styleOutput } from "../helpers/style.js";
import {
  alert,
  button,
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

// V12-08c in the browser (PRD FR-CH-5): reference videos from the wizard and
// from the channel page, the job, and the review, against a real Studio.

const TOKEN = "test-worker-token";
let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let store: ObjectStore;
let queue: JobQueue;
let app: FastifyInstance;
let api: StudioApi;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  store = await freshStore();
  queue = new JobQueue(fresh.url);
  const { db } = fresh.database;
  const assets = new AssetService(db, store);
  const styles = new StyleService(db, queue, { assets, store });
  const voices = new VoiceService(db, queue, assets);
  const jobs = new JobService(db, queue, assets, undefined, voices, styles);
  await jobs.start();
  app = buildServer({
    db,
    jobs,
    styles,
    voices,
    assets,
    store,
    workerToken: TOKEN,
    claimWaitMs: 1_000,
    claimPollMs: 50,
  });
  api = createApi(await app.listen({ port: 0, host: "127.0.0.1" }));
}, 60_000);
afterEach(cleanup);
afterAll(async () => {
  await app?.close();
  await queue?.stop();
  store?.destroy();
  await fresh?.drop();
});

const newChannel = (slug: string, over: Partial<ChannelInput> = {}) =>
  api.createChannel({
    ...NEW_CHANNEL,
    slug,
    name: `Channel ${slug}`,
    ctaKeyword: "CODE",
    ...over,
  });
const clip = (name: string, mime = "video/mp4") =>
  new File([`bytes of ${name}`], name, { type: mime });
const clips = (n: number) =>
  Array.from({ length: n }, (_, i) => clip(`clip-${i + 1}.mp4`));
async function withReferences(channelId: string, n = 3) {
  for (const file of clips(n))
    await api.addReference(channelId, {
      assetId: await api.uploadAsset("reference", file),
      name: file.name,
    });
}
/** Chooses files as the browser's dialog does. */
async function pick(...files: File[]) {
  const input = field("references");
  await act(async () => {
    Object.defineProperty(input, "files", { value: files, configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
const post = (url: string, payload: object) =>
  app.inject({
    method: "POST",
    url,
    headers: { authorization: `Bearer ${TOKEN}` },
    payload,
  });
/** Plays the worker: takes the next job. */
async function claim() {
  for (let i = 0; i < 10; i += 1) {
    const r = await post("/api/worker/jobs/claim", {});
    if (r.statusCode === 200) return ClaimedJob.parse(r.json().job);
  }
  throw new Error("no job was asked for");
}
async function answerJob(references = 3) {
  const job = await claim();
  const r = await post(`/api/worker/jobs/${job.id}/complete`, {
    output: styleOutput(references),
    assetIds: [],
  });
  expect(r.statusCode, r.body).toBe(200);
}
const openTab = async (channelId: string) => {
  await render(api, `/channels/${channelId}?tab=references`);
  await until(() => expect(text()).toContain("Reference videos"));
};
const row = (name: string) =>
  [...document.querySelectorAll("tbody tr")].find((r) =>
    r.textContent.includes(name),
  )?.textContent;
const confirmed = (label: string) =>
  click(
    [...document.querySelectorAll('[role="alertdialog"] button')].find(
      (b) => b.textContent === label,
    ),
  );
const review = () => document.querySelector(".style-review")?.textContent;

describe("the wizard's references (FR-CH-4, FR-CH-5)", () => {
  const wizard = async (name: string) => {
    await render(api, "/channels/new");
    await until(() => expect(dialog()?.textContent).toContain("New channel"));
    await type(field("name"), name);
    await click(button("Continue"));
  };
  const finish = async () => {
    for (let i = 0; i < 3; i += 1) await click(button("Continue"));
    await click(button("Create the channel"));
  };

  test("three videos: the channel is created and its STYLE.md is asked for", async () => {
    await wizard("From videos");
    await pick(...clips(2));
    await until(() => expect(text()).toContain("1 more needed."));
    await pick(clip("other.mov", "video/quicktime"));
    await until(() => expect(text()).toContain("Enough to write a STYLE.md"));
    await finish();
    await until(() => expect(heading()).toBe("From videos"));
    expect(location()).toContain("tab=references");
    await until(() => expect(text()).toContain("A STYLE.md is being written"));
    expect(text()).toContain("Its STYLE.md is being written from your");
    expect(row("other.mov")).toBeTruthy();
    await answerJob();
  });

  test("a video left out, and too few of them: nothing is asked for yet", async () => {
    await wizard("Two videos");
    await pick(...clips(3));
    await until(() => expect(text()).toContain("Enough to write"));
    await click(button("Remove clip-2.mp4"));
    await finish();
    await until(() => expect(row("clip-1.mp4")).toBeTruthy());
    expect(row("clip-2.mp4")).toBeUndefined();
    expect(text()).toContain("1 more needed.");
    expect(button("Write a STYLE.md")!.disabled).toBe(true);
  });

  test("a problem after the creation is told, and the channel is there", async () => {
    const refused: StudioApi = {
      ...api,
      writeStyle: () => Promise.reject(new Error("the queue is down")),
    };
    await render(refused, "/channels/new");
    await until(() => expect(dialog()).toBeTruthy());
    await type(field("name"), "Half started");
    await click(button("Continue"));
    await pick(...clips(3));
    await until(() => expect(text()).toContain("Enough to write"));
    await finish();
    await until(() => expect(heading()).toBe("Half started"));
    expect(text()).toContain("Its STYLE.md did not start");
    expect(text()).toContain("the queue is down");
    await until(() => expect(row("clip-3.mp4")).toBeTruthy());
  });
});

describe("the References tab (FR-CH-5)", () => {
  test("videos are added, by a click or a drop, and removed", async () => {
    const { id } = await newChannel("tab-add");
    await openTab(id);
    await pick(...clips(2));
    await until(() => expect(row("clip-2.mp4")).toContain("Kept until"));
    const drop = document.querySelector(".dropzone")!;
    const dropped = new Event("drop", { bubbles: true, cancelable: true });
    Object.assign(dropped, { dataTransfer: { files: [clip("dropped.mp4")] } });
    await act(async () => void drop.dispatchEvent(dropped));
    await until(() => expect(row("dropped.mp4")).toBeTruthy());
    expect(button("Write a STYLE.md")!.disabled).toBe(false);

    await click(button("Remove clip-1.mp4"));
    await until(() => expect(text()).toContain("Remove clip-1.mp4?"));
    await confirmed("Remove the video");
    await until(() => expect(row("clip-1.mp4")).toBeUndefined());
    expect((await api.references(id)).references).toHaveLength(2);
  });

  test("what cannot be used is refused before it is sent", async () => {
    const { id } = await newChannel("tab-refuse");
    await openTab(id);
    await pick(clip("notes.txt", "text/plain"));
    await until(() => expect(alert()).toBe("notes.txt is not a video"));
    const big = clip("big.mp4");
    Object.defineProperty(big, "size", { value: 200_000_001 });
    await pick(big);
    await until(() =>
      expect(alert()).toBe("big.mp4 is too big: 200 MB at most"),
    );
    await pick(...clips(6));
    await until(() => expect(alert()).toBe("5 videos at most: choose fewer"));
    await pick(...clips(4));
    await until(() => expect(row("clip-4.mp4")).toBeTruthy());
    await pick(...clips(2));
    await until(() =>
      expect(alert()).toBe("5 videos at most: there is room for 1 more"),
    );
    await pick(clip("fifth.mp4"));
    // Five are there: no more can be added.
    await until(() => expect(document.querySelector(".dropzone")).toBeNull());
    expect((await api.references(id)).references).toHaveLength(5);
  });

  test("from the videos to the review, then into the STYLE.md", async () => {
    const { id } = await newChannel("tab-review", { styleMd: "Old rules" });
    await withReferences(id);
    await openTab(id);
    await until(() => expect(row("clip-1.mp4")).toContain("–"));
    await click(button("Write a STYLE.md"));
    await until(() => expect(text()).toContain("Waiting"));
    expect(button("Remove clip-1.mp4")!.disabled).toBe(true);
    await answerJob();
    await until(() => expect(review()).toBeTruthy(), 8_000);
    expect(row("clip-2.mp4")).toContain("ref-2");
    expect(row("clip-2.mp4")).toContain("201 wpm");
    expect(row("clip-2.mp4")).toContain("18/min");
    expect(review()).toContain("15 rules from 3 videos.");
    expect(review()).toContain("The channel keeps the rules it has");
    expect(review()).toContain("Pacing: Change the scene every 1 s.");
    expect(review()).toContain("Median shot of 1 s in ref-1");
    expect(text()).toContain("ref-2 cuts twice as often as ref-1.");
    expect(text()).toContain(NEVER_COPY);

    // The rules typed but not saved make way as well; the rest stays.
    await click(link("Basics"));
    await type(field("name"), "Renamed");
    await click(link("STYLE.md"));
    await type(field<HTMLTextAreaElement>("styleMd"), "Typed rules");
    await click(link("Write it from reference videos"));
    await click(button("Use it"));
    await until(() => expect(text()).toContain("Replace the STYLE.md of"));
    await confirmed("Replace it");
    await until(() => expect(review()).toBeUndefined());
    expect((await api.channel(id)).styleMd).toBe(
      renderStyleMd(styleGuide(), 3),
    );
    expect(text()).toContain("Never do");
    await click(button("Open it"));
    await until(() =>
      expect(field<HTMLTextAreaElement>("styleMd").value).toContain(
        "Change the scene every 1 s.",
      ),
    );
    expect(
      document.querySelector('[aria-label="Unsaved changes"]')?.textContent,
    ).toContain("Not saved yet: Basics");
    await click(button("Discard"));
  });

  test("the first rules need no question; a guide can be discarded", async () => {
    const { id } = await newChannel("tab-first");
    await withReferences(id);
    await api.writeStyle(id);
    await answerJob();
    await openTab(id);
    await until(() => expect(review()).toContain("The channel has no rules"));
    await click(button("Discard"));
    await until(() => expect(review()).toBeUndefined());
    expect((await api.references(id)).run?.decision).toBe("dismissed");

    await click(button("Write it again"));
    await until(() => expect(text()).toContain("is being written"));
    await answerJob();
    await until(() => expect(review()).toBeTruthy(), 8_000);
    await click(button("Use it"));
    await until(() => expect(text()).toContain("has its new STYLE.md"));
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect((await api.channel(id)).styleMd).toContain("# STYLE.md");
  });

  test("it is stopped, and started again", async () => {
    const { id } = await newChannel("tab-stop");
    await withReferences(id);
    await api.writeStyle(id);
    await openTab(id);
    await until(() => expect(button("Stop the style guide")).toBeTruthy());
    await click(button("Stop the style guide"));
    await confirmed("Yes, stop it");
    await until(() =>
      expect(text()).toContain("You stopped the last STYLE.md."),
    );
    await click(button("Start again"));
    await until(() => expect(text()).toContain("is being written"));
    const job = await claim();
    // The stopped one is dropped by the queue: this is the new one.
    const { run } = await api.references(id);
    expect("styleRunId" in job && job.styleRunId).toBe(run!.id);
    await api.cancelStyle(run!.id);
  });

  test("a failed one says what happened", async () => {
    const { id } = await newChannel("tab-failed");
    await withReferences(id);
    const run = await api.writeStyle(id);
    const failed: StudioApi = {
      ...api,
      references: async () => ({
        ...(await api.references(id)),
        run: {
          ...run,
          status: "failed",
          failure: { reason: "timeout", detail: "No worker answered." },
        },
      }),
    };
    await render(failed, `/channels/${id}?tab=references`);
    await until(() =>
      expect(alert()).toBe(
        "The last STYLE.md was not written: it took too long. No worker answered.",
      ),
    );
    await api.cancelStyle(run.id);
  });

  test("the Inbox shows the job, then the review", async () => {
    const { id, name } = await newChannel("tab-inbox");
    await withReferences(id);
    await api.writeStyle(id);
    await render(api, "/");
    await until(() => expect(link(`STYLE.md for ${name}`)).toBeTruthy());
    await answerJob();
    await until(
      () =>
        expect(
          document.querySelector('[aria-label="Needs you"]')?.textContent,
        ).toMatch(
          new RegExp(
            `The style of ${name}A STYLE.md from its references is ready`,
          ),
        ),
      12_000,
    );
    // The sidebar counts it too.
    await until(() =>
      expect(document.querySelector(".count")?.textContent).toMatch(/^\d+$/),
    );
    // On top when it is the only thing that waits, else on a line of its own.
    const card = [...document.querySelectorAll(".next")].find((c) =>
      c.textContent.includes(name),
    );
    await click(
      card
        ? card.querySelector<HTMLElement>("a.btn")
        : link(`The style of ${name}`),
    );
    await until(() => expect(review()).toBeTruthy());
    expect(location()).toBe(`/channels/${id}?tab=references`);
  }, 20_000);
});
