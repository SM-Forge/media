// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ClaimedJob } from "@media/schema";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { buildServer } from "../../src/index.js";
import { runMigrations } from "../../src/db/migrate.js";
import { step } from "../../src/db/schema.js";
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
  field,
  heading,
  link,
  location,
  render,
  text,
  type,
  until,
} from "./harness.js";

// V1-18 in the browser: the owner reviews a step at its gate (FR-PL-3,
// FR-PL-7, FR-PL-8) and acts on it.

const TOKEN = "gate-page-token";
const auth = { authorization: `Bearer ${TOKEN}` };
const brief = {
  topic: "Git aliases",
  angle: "Three aliases cover most of the 30 daily git status calls",
  facts: [
    {
      claim: "A developer runs git status about 30 times a day.",
      source: "https://example.org/survey",
    },
    {
      claim: "Three aliases cover the commands typed most often.",
      source: "https://git-scm.com/book/en/v2/Git-Basics-Git-Aliases",
    },
  ],
  avoid: [],
};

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
  app = buildServer({
    db: fresh.database.db,
    jobs,
    workerToken: TOKEN,
    claimWaitMs: 1_000,
    claimPollMs: 100,
  });
  api = createApi(await app.listen({ port: 0, host: "127.0.0.1" }));
  channelId = (
    await api.createChannel({
      ...NEW_CHANNEL,
      slug: "gate-page",
      name: "Gate Page",
      ctaKeyword: "GATE",
    })
  ).id;
}, 60_000);
afterEach(cleanup);
afterAll(async () => {
  await app?.close();
  await queue?.stop();
  await fresh?.drop();
});

/** Plays the worker: claims the job of `stepId` and returns `output`. */
async function work(stepId: string, output: unknown): Promise<void> {
  for (let i = 0; i < 40; i += 1) {
    const r = await app.inject({
      method: "POST",
      url: "/api/worker/jobs/claim",
      headers: auth,
    });
    if (r.statusCode !== 200) continue;
    const job = ClaimedJob.parse(r.json().job);
    if (job.stepId !== stepId) continue;
    const done = await app.inject({
      method: "POST",
      url: `/api/worker/jobs/${job.id}/complete`,
      headers: auth,
      payload: { output, assetIds: [] },
    });
    expect(done.statusCode).toBe(200);
    return;
  }
  throw new Error(`no job for ${stepId}`);
}

const research = async (videoId: string) =>
  (await api.video(videoId)).steps.filter((s) => s.kind === "research").at(-1)!;

/** A video whose research brief waits at its gate. */
async function atGate(title: string): Promise<string> {
  const v = await api.createVideo({
    channelId,
    title,
    topic: { type: "text", text: "git aliases that save typing" },
  });
  await work((await research(v.id)).id, brief);
  return v.id;
}

test("the videos list links to the video, which shows its steps and the gate", async () => {
  const id = await atGate("Gate approve");
  await render(api, "/videos");
  await until(() => expect(link("Gate approve")).toBeTruthy());
  await click(link("Gate approve"));
  await until(() => expect(location()).toBe(`/videos/${id}`));
  await until(() => expect(heading()).toBe("Gate approve"));
  await until(() => expect(text()).toContain("Research v1: your review"));
  expect(text()).toContain("Waiting for you");
  expect(text()).toContain("Inputs");
  expect(text()).toContain("A developer runs git status about 30 times a day.");

  await click(button("Approve"));
  await until(() => expect(text()).not.toContain("your review"));
  expect((await research(id)).status).toBe("approved");
  expect(text()).toContain("Approved");
});

test("edit saves a new approved version; invalid JSON is caught first", async () => {
  const id = await atGate("Gate edit");
  await render(api, `/videos/${id}`);
  await until(() => expect(button("Edit")).toBeTruthy());
  await click(button("Edit"));
  const box = field<HTMLTextAreaElement>("output");
  await type(box, "{ not json");
  await click(button("Save edit"));
  await until(() => expect(alert()).toContain("The edit is not valid JSON."));

  // An edit that breaks the schema shows the Studio's reason.
  await type(box, JSON.stringify({ ...brief, angle: "Save 45 minutes" }));
  await click(button("Save edit"));
  await until(() =>
    expect(alert()).toContain(
      "angle: the number 45 is not in any sourced fact",
    ),
  );

  await type(box, JSON.stringify({ ...brief, avoid: ["Hype."] }));
  await click(button("Save edit"));
  await until(() => expect(text()).not.toContain("your review"));
  const latest = await research(id);
  expect([latest.version, latest.status, latest.output]).toEqual([
    2,
    "approved",
    { ...brief, avoid: ["Hype."] },
  ]);
});

test("regenerate needs a comment; the new version's gate shows what changed", async () => {
  const id = await atGate("Gate regenerate");
  await render(api, `/videos/${id}`);
  await until(() => expect(button("Regenerate")).toBeTruthy());
  await click(button("Regenerate"));
  await until(() =>
    expect(alert()).toContain("a regeneration needs a comment"),
  );

  await type(field<HTMLTextAreaElement>("comment"), "Mention beginners.");
  await click(button("Regenerate"));
  await until(() => expect(text()).toContain("Running"));
  const v2 = await research(id);
  expect([v2.version, v2.comment]).toEqual([2, "Mention beginners."]);

  await work(v2.id, { ...brief, avoid: ["Do not shame beginners."] });
  await cleanup();
  await render(api, `/videos/${id}`);
  await until(() => expect(text()).toContain("Research v2: your review"));
  await until(() => expect(text()).toContain("Changes since v1"));
  expect(text()).toContain('+     "Do not shame beginners."');
  expect(text()).toContain("Your comment for this version: Mention beginners.");
});

test("reject ends the video with its reason", async () => {
  const id = await atGate("Gate reject");
  await render(api, `/videos/${id}`);
  await until(() => expect(button("Reject video")).toBeTruthy());
  await type(field("reason"), "Off topic.");
  await click(button("Reject video"));
  await until(() => expect(text()).toContain("Rejected: Off topic."));
  expect(text()).not.toContain("your review");
  expect((await api.video(id)).status).toBe("rejected");
});

test("a failed step shows why and offers a retry", async () => {
  const v = await api.createVideo({
    channelId,
    title: "Gate retry",
    topic: { type: "text", text: "git aliases that save typing" },
  });
  const r1 = await research(v.id);
  await work(r1.id, brief);
  await fresh.database.db
    .update(step)
    .set({
      status: "failed",
      failure: {
        reason: "invalid_output",
        detail: "facts.0.source: a source is an http(s) URL",
      },
    })
    .where(eq(step.id, r1.id));
  await render(api, `/videos/${v.id}`);
  await until(() => expect(text()).toContain("Research v1 failed"));
  expect(text()).toContain("the output did not meet the rules");
  expect(text()).toContain("facts.0.source: a source is an http(s) URL");
  await click(button("Retry"));
  await until(() => expect(text()).not.toContain("failed after"));
  const r2 = await research(v.id);
  expect([r2.version, r2.status]).toEqual([2, "running"]);
  await work(r2.id, brief);
});

/** The worker fixture `name` (`script/en-script`, …). */
const fixture = (name: string) =>
  JSON.parse(
    // Not `new URL(…, import.meta.url)`: Vite rewrites it under jsdom.
    readFileSync(
      join(__dirname, `../../../worker/test/fixtures/${name}.json`),
      "utf8",
    ),
  );

test("at the script gate the owner picks a hook; another pick saves a new version opening with it (FR-SC-1)", async () => {
  const id = await atGate("Gate hooks");
  await api.gate((await research(id)).id, { action: "approve" });
  const script = (await api.video(id)).steps.find((s) => s.kind === "script")!;
  const output = fixture("script/en-script");
  // This channel's CTA keyword is GATE.
  output.sections.at(-1).text =
    "Comment GATE and I will send you the full list.";
  await work(script.id, output);

  await render(api, `/videos/${id}`);
  await until(() => expect(text()).toContain("Script v1: your review"));
  const radios = () => [
    ...document.querySelectorAll<HTMLInputElement>('input[name="hook"]'),
  ];
  await until(() => expect(radios()).toHaveLength(3));
  expect(radios().map((r) => r.checked)).toEqual([false, true, false]);
  expect(text()).toContain(
    "Three aliases, one minute, less typing. (a concrete promise) · recommended",
  );

  await click(radios()[0]);
  await click(button("Approve"));
  await until(() => expect(text()).not.toContain("your review"));
  const scripts = (await api.video(id)).steps.filter(
    (s) => s.kind === "script",
  );
  expect(scripts.map((s) => [s.version, s.status])).toEqual([
    [1, "waiting_owner"],
    [2, "approved"],
  ]);
  expect(scripts[1]!.output).toMatchObject({
    chosenHook: 0,
    sections: expect.arrayContaining([
      { kind: "hook", text: "Stop typing git status all day." },
    ]),
  });
});

test("the storyboard gate lists the scene requests (FR-SB-2)", async () => {
  const id = await atGate("Gate storyboard");
  await api.gate((await research(id)).id, { action: "approve" });
  const step = async (kind: string) =>
    (await api.video(id)).steps.find((s) => s.kind === kind)!;
  const script = fixture("script/en-script");
  script.sections.at(-1).text =
    "Comment GATE and I will send you the full list.";
  await work((await step("script")).id, script);
  await api.gate((await step("script")).id, { action: "approve" });
  const storyboard = fixture("storyboard/plan");
  storyboard.plan.channelId = channelId;
  await work((await step("storyboard")).id, storyboard);

  await render(api, `/videos/${id}`);
  await until(() => expect(text()).toContain("Storyboard v1: your review"));
  expect(text()).toContain("Scene requests");
  expect(text()).toContain(
    "Section 5: An animated git log graph that draws commits and branches as the voice names them. (closest: code-snippet@1)",
  );
});
