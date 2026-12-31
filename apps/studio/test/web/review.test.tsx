// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  asLibraryConfig,
  ClaimedJob,
  type StepClaimedJob,
  narration,
  PRODUCT_NAME,
  type PlacedSound,
  type ScriptOutput,
  type VoiceInput,
} from "@media/schema";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";
import { buildServer } from "../../src/index.js";
import { runMigrations } from "../../src/db/migrate.js";
import { step } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { JobService } from "../../src/jobs/service.js";
import { Notifications } from "../../src/notify/notifications.js";
import { AssetService } from "../../src/storage/assets.js";
import type { ObjectStore } from "../../src/storage/object-store.js";
import { createApi, type StudioApi } from "../../src/web/api.js";
import { NEW_CHANNEL } from "../../src/web/channel-form.js";
import { REFRESH_MS } from "../../src/web/live.js";
import { freshDatabase } from "../helpers/db.js";
import { forgetJobs } from "../helpers/jobs.js";
import { placedSound, soundChoice } from "../helpers/sounds.js";
import { freshStore } from "../helpers/storage.js";
import { NEW_WORKER, thumbnailOutput } from "../helpers/thumbnail.js";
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
  press,
  render,
  text,
  type,
  until,
} from "./harness.js";

// V12-06a in the browser: the owner reviews each step on one page (FR-UI-5),
// against a real Studio, database, queue and object store. The test plays the
// worker.

const TOKEN = "review-token";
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

// Remotion Player measures its container.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

// jsdom loads no pictures: Remotion waits for each one to be decoded.
HTMLImageElement.prototype.decode ??= () => Promise.resolve();

// Remotion has a hook for its own tests, on when NODE_ENV is "test": it makes
// audio ask for a timeline that only Remotion Studio has.
vi.stubEnv("NODE_ENV", "development");

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let store: ObjectStore;
let queue: JobQueue;
let app: FastifyInstance;
let api: StudioApi;
let channelId: string;

// The page loads the player when it first shows one: that reads every scene, for seconds on a
// busy machine. Loaded here, the wait for the player's time is a wait for the page only.
beforeAll(async () => {
  await import("../../src/web/preview.js");
}, 60_000);
beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  store = await freshStore();
  const assets = new AssetService(fresh.database.db, store);
  queue = new JobQueue(fresh.url);
  const jobs = new JobService(fresh.database.db, queue, assets);
  await jobs.start();
  app = buildServer({
    db: fresh.database.db,
    jobs,
    assets,
    workerToken: TOKEN,
    claimWaitMs: 1_000,
    claimPollMs: 100,
  });
  api = createApi(await app.listen({ port: 0, host: "127.0.0.1" }));
  channelId = (
    await api.createChannel({
      ...NEW_CHANNEL,
      slug: "review",
      name: "Review",
      ctaKeyword: "GATE",
    })
  ).id;
}, 60_000);
afterEach(cleanup);
beforeEach(() => forgetJobs(fresh.database.db));

afterAll(async () => {
  await app?.close();
  await queue?.stop();
  store?.destroy();
  await fresh?.drop();
});

/** Two steps of a video can be in the queue: the job of the other one is kept for its turn. */
const aside = new Map<string, StepClaimedJob>();

/** Plays the worker: claims the job of `stepId` and returns `output`, or what `make` builds from the job. */
async function work(
  stepId: string,
  output: unknown,
  make?: (job: ClaimedJob) => Promise<{ output: unknown; assetIds: string[] }>,
): Promise<void> {
  for (let i = 0; i < 40; i += 1) {
    if (!aside.has(stepId)) {
      const r = await app.inject({
        method: "POST",
        url: "/api/worker/jobs/claim",
        headers: auth,
        payload: { worker: NEW_WORKER },
      });
      if (r.statusCode !== 200) continue;
      const claimed = ClaimedJob.parse(r.json().job);
      if ("stepId" in claimed) aside.set(claimed.stepId, claimed);
    }
    const job = aside.get(stepId);
    if (!job) continue;
    const done = await app.inject({
      method: "POST",
      url: `/api/worker/jobs/${job.id}/complete`,
      headers: auth,
      payload: make ? await make(job) : { output, assetIds: [] },
    });
    expect(done.statusCode, done.body).toBe(200);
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

/** The worker fixture `name` (`script/en-script`, …). */
const fixture = (name: string) =>
  JSON.parse(
    // Not `new URL(…, import.meta.url)`: Vite rewrites it under jsdom.
    readFileSync(
      join(__dirname, `../../../worker/test/fixtures/${name}.json`),
      "utf8",
    ),
  );

/** Uploads a file the way the worker does, for the job it holds. */
async function upload(
  job: ClaimedJob,
  kind: string,
  mime: string,
  bytes: Buffer,
): Promise<string> {
  const created = await app.inject({
    method: "POST",
    url: "/api/worker/assets",
    headers: auth,
    payload: {
      kind,
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      mime,
      jobId: job.id,
    },
  });
  const { assetId, uploadUrl } = created.json();
  await fetch(uploadUrl, { method: "PUT", body: new Uint8Array(bytes) });
  return assetId;
}

const latest = async (id: string, kind: string) =>
  (await api.video(id)).steps.filter((s) => s.kind === kind).at(-1)!;
const approve = async (id: string, kind: string) =>
  api.gate((await latest(id, kind)).id, { action: "approve" });

/** What the middle of the page shows: the step's name, version and status. */
const stage = () => document.querySelector(".stage-head")?.textContent ?? "";
const bar = () => document.querySelector(".gatebar")?.textContent ?? "";
const details = () => document.querySelector(".details")?.textContent ?? "";
/** The steps on the left, as `Script/Waiting for you/Manual`. */
const rail = () =>
  [...document.querySelectorAll(".step")].map((s) =>
    [...s.querySelectorAll("b, small, .step-mode")]
      .map((x) => x.textContent)
      .join("/"),
  );
const railLink = (name: string) =>
  [...document.querySelectorAll(".step")].find(
    (s) => s.querySelector("b")?.textContent === name,
  );
const versions = () =>
  [...document.querySelectorAll(".version")].map((v) => v.textContent);

/** This channel's CTA keyword is GATE, and this video offers something for it. */
const script = (): ScriptOutput => {
  const output = fixture("script/en-script") as ScriptOutput;
  output.sections.at(-1)!.text =
    "Comment GATE and I will send you the full list.";
  return output;
};

/** A video whose script waits at its gate. */
async function atScript(title: string): Promise<string> {
  const id = await atGate(title);
  await approve(id, "research");
  await work((await latest(id, "script")).id, script());
  return id;
}

/** A video whose storyboard waits at its gate. */
async function atStoryboard(title: string): Promise<string> {
  const id = await atScript(title);
  await approve(id, "script");
  const storyboard = fixture("storyboard/plan");
  storyboard.plan.channelId = channelId;
  await work((await latest(id, "storyboard")).id, storyboard);
  return id;
}

/** The script's words with the timings whisper.cpp gave in V1-17. */
function takeWords() {
  const heard = (
    fixture("voice/whisper-en") as {
      transcription: { text: string; offsets: { from: number; to: number } }[];
    }
  ).transcription.filter((t) => /\w/.test(t.text));
  return narration(script())
    .split(" ")
    .map((text, i) => ({
      text,
      startMs: heard[i]!.offsets.from,
      endMs: heard[i]!.offsets.to,
      highlight: false,
    }));
}

/** Approves the storyboard and plays the worker: the take waits at its gate. */
async function take(id: string): Promise<void> {
  await approve(id, "storyboard");
  await speak(id);
}

/** Approves the voice, unless it was kept; the worker then has the preview ready, with these sounds. */
async function previewed(
  id: string,
  over: object | ((job: ClaimedJob) => Promise<object>) = {},
): Promise<void> {
  if ((await latest(id, "voice")).status === "waiting_owner")
    await approve(id, "voice");
  const { steps } = await api.video(id);
  const version = (kind: string) =>
    steps.filter((s) => s.kind === kind).at(-1)!.version;
  await work((await latest(id, "preview")).id, null, async (job) => {
    const made: { sounds?: PlacedSound[] } =
      typeof over === "function" ? await over(job) : over;
    return {
      output: {
        storyboardStepVersion: version("storyboard"),
        voiceStepVersion: version("voice"),
        ...made,
      },
      assetIds:
        made.sounds?.flatMap((s) => s.choices.map((c) => c.assetId)) ?? [],
    };
  });
}

/** Plays the worker: the voice is spoken, and waits at its gate. */
async function speak(id: string): Promise<void> {
  await work((await latest(id, "voice")).id, null, async (job) => {
    const audio = Buffer.from("RIFF....WAVEfmt a polished take");
    const assetId = await upload(job, "voice_take", "audio/wav", audio);
    return {
      output: {
        audioAssetId: assetId,
        durationMs: 42_106,
        integratedLufs: -14.3,
        longestGapMs: 357,
        wordsPerMinute: 198,
        words: takeWords(),
      },
      assetIds: [assetId],
    };
  });
}

/** A video whose voice take waits at its gate. */
async function atVoice(title: string): Promise<string> {
  const id = await atStoryboard(title);
  await take(id);
  return id;
}

/** jsdom plays nothing: this gives an element a clock the test moves. */
function playable(media: HTMLMediaElement) {
  const calls: string[] = [];
  let time = 0;
  Object.defineProperties(media, {
    currentTime: {
      configurable: true,
      get: () => time,
      set: (t: number) => {
        time = t;
      },
    },
    play: {
      configurable: true,
      value: () => {
        calls.push("play");
        media.dispatchEvent(new Event("play"));
        return Promise.resolve();
      },
    },
    pause: {
      configurable: true,
      value: () => {
        calls.push("pause");
        media.dispatchEvent(new Event("pause"));
      },
    },
    requestFullscreen: {
      configurable: true,
      value: () => {
        calls.push("fullscreen");
        return Promise.resolve();
      },
    },
  });
  return { calls, media };
}
const time = () => document.querySelector(".transport .mono")?.textContent;

test("the steps, the output and the details are side by side, from the videos list", async () => {
  const id = await atGate("Side by side");
  await render(api, "/videos");
  await until(() => expect(link("Side by side")).toBeTruthy());
  await click(link("Side by side"));
  await until(() => expect(location()).toBe(`/videos/${id}`));
  await until(() => expect(heading()).toBe("Side by side"));
  // Every step, also those that have not started, with its mode.
  await until(() =>
    expect(rail()).toEqual([
      "Topic/Approved",
      "Research/Waiting for you/Manual",
      "Script/Not started/Manual",
      "Storyboard/Not started/Manual",
      "Voice/Not started/Manual",
      "Preview/Not started/Manual",
      "Thumbnail/Not started/Manual",
      "Final render/Not started/Manual",
      "Publish pack/Not started/Manual",
    ]),
  );
  expect(stage()).toContain("Researchv1Waiting for you");
  expect(text()).toContain("A developer runs git status about 30 times a day.");
  expect(link("git-scm.com/book/en/v2/Git-Basics-Git-Aliases")).toBeTruthy();
  expect(details()).toContain("Waits for you (the default)");
  expect(details()).toContain("What the step was given");

  await click(railLink("Topic"));
  await until(() => expect(stage()).toContain("Topicv1Approved"));
  expect(text()).toContain("git aliases that save typing");
  expect(document.querySelector(".gatebar")).toBeNull();
  await press("j");
  await until(() => expect(stage()).toContain("Research"));
  await press("j");
  await until(() => expect(text()).toContain("Waiting for the research"));
  expect(location()).toBe(`/videos/${id}?step=script`);

  // The two sides close, and stay closed.
  await press("]");
  await press("\\");
  await until(() =>
    expect(document.querySelector(".review")!.className).toBe(
      "review rail-closed details-closed",
    ),
  );
  await cleanup();
  await render(api, `/videos/${id}`);
  await until(() => expect(button("Details")).toBeTruthy());
  expect(document.querySelector(".review")!.className).toContain("rail-closed");
  await click(button("Details"));
  await click(button("Steps"));
  expect(document.querySelector(".review")!.className).toBe("review");
});

test("the breadcrumbs lead back up, through the channel of the video", async () => {
  const id = await atGate("Crumbs");
  await render(api, `/videos/${id}`);
  const { channelId } = await api.video(id);
  const crumbs = () =>
    [...document.querySelectorAll('[aria-label="Breadcrumb"] li')].map(
      (li) => li.querySelector("a")?.getAttribute("href") ?? li.textContent,
    );
  const up = `/videos?channel=${channelId}`;
  await until(() =>
    expect(crumbs()).toEqual(["/inbox", "/videos", up, "Crumbs"]),
  );
  // The title follows the video a moment after the breadcrumbs.
  await until(() =>
    expect(document.title).toBe(`Crumbs · Videos · ${PRODUCT_NAME}`),
  );
  expect(document.querySelectorAll("h1")).toHaveLength(1);
  await click(document.querySelector(`.crumbs a[href="${up}"]`));
  await until(() => expect(crumbs()).toEqual(["/inbox", "Videos"]));
});

test("⌘↵ approves, and the page follows the video to its next step", async () => {
  const id = await atGate("Approve");
  await render(api, `/videos/${id}?step=research`);
  await until(() => expect(bar()).toContain("Your turn: check it"));
  await press("Enter", { metaKey: true });
  await until(() => expect(stage()).toContain("Scriptv1Running"));
  expect(location()).toBe(`/videos/${id}`);
  expect(text()).toContain("Research approved");
  await until(() => expect(text()).toContain("Waiting for the worker"));
  await until(() => expect(button("Stop the script of Approve")).toBeTruthy());
  expect((await latest(id, "research")).status).toBe("approved");
});

test("the research shows what it collected, and the owner removes one (FR-RS-2)", async () => {
  const { id } = await api.createVideo({
    channelId,
    title: "Molasses",
    topic: { type: "text", text: "the molasses flood of 1919" },
  });
  const visual = {
    source: "https://commons.wikimedia.org/wiki/File:Flood.jpg",
    width: 1920,
    height: 1528,
  };
  await work((await research(id)).id, null, async (job) => {
    const bytes = Buffer.from("file");
    const assetIds = [
      await upload(job, "visual", "image/jpeg", bytes),
      await upload(job, "visual", "image/jpeg", bytes),
      await upload(job, "visual", "video/mp4", bytes),
    ];
    const visuals = [
      {
        kind: "image",
        shows: "The wrecked tank",
        licence: "CC BY 4.0",
        licenceUrl: "https://creativecommons.org/licenses/by/4.0/",
        credit: "A museum",
      },
      {
        kind: "page",
        shows: "The report",
        licence: "Short view of the source page",
        credit: "example.org",
        quote: "21 people died",
        highlights: [{ x: 0.1, y: 0.33, width: 0.5, height: 0.02 }],
      },
      {
        kind: "video",
        shows: "The harbour",
        licence: "Public domain",
        credit: null,
        durationMs: 9000,
      },
    ].map((v, i) => ({ ...visual, ...v, assetId: assetIds[i] }));
    const leftOut = [
      {
        kind: "image",
        shows: "A press photo",
        why: "its licence does not allow it",
      },
    ];
    return { output: { ...brief, visuals, leftOut }, assetIds };
  });
  await render(api, `/videos/${id}?step=research`);
  await until(() =>
    expect(
      document.querySelectorAll(".visual img, .visual video"),
    ).toHaveLength(3),
  );
  expect(document.querySelector(".visuals a")!.textContent).toBe("CC BY 4.0");
  expect(text()).toContain("A museum");
  expect(text()).toContain("21 people died");
  expect(document.querySelector<HTMLElement>(".shot-mark")!.style.top).toMatch(
    /^33(\.00)?%$/,
  );
  expect(document.querySelector(".left-out")!.textContent).toContain(
    "A press photo: its licence does not allow it",
  );

  await click(button("Edit"));
  await click(button("Remove The report"));
  await click(button("Save edit"));
  await until(() => expect(stage()).toContain("Scriptv1Running"));
  expect((await latest(id, "research")).output).toMatchObject({
    visuals: [{ shows: "The wrecked tank" }, { shows: "The harbour" }],
  });
});

test("the research is edited as a form or as data, and saved as a new approved version", async () => {
  const id = await atGate("Edit");
  await render(api, `/videos/${id}`);
  await until(() => expect(button("Edit")).toBeTruthy());
  await press("e");
  await until(() => expect(text()).toContain("Your edit"));
  // An edit that breaks a rule shows the Studio's reason and keeps the text.
  await type(field<HTMLTextAreaElement>("angle"), "Save 45 minutes");
  await click(button("Save edit"));
  await until(() =>
    expect(alert()).toContain(
      "angle: the number 45 is not in any sourced fact",
    ),
  );
  await type(field<HTMLTextAreaElement>("angle"), "Type less, every day");
  await type(field<HTMLTextAreaElement>("avoid"), "Hype.\n\n");
  await click(button("Add a fact"));
  await click(button("Remove fact 3"));

  await click(button("Edit as data (JSON)"));
  const box = () => field<HTMLTextAreaElement>("output");
  expect(JSON.parse(box().value).angle).toBe("Type less, every day");
  const good = box().value;
  await type(box(), "{ not json");
  await click(button("Save edit"));
  await until(() => expect(alert()).toContain("This is not valid JSON."));
  await type(box(), '{"angle":"Only this"}');
  await click(button("Back to the form"));
  await until(() => expect(alert()).toContain("The form cannot show this"));
  await type(box(), good);
  await click(button("Back to the form"));

  await click(button("Save edit"));
  await until(() => expect(stage()).toContain("Scriptv1Running"));
  const saved = await latest(id, "research");
  expect([saved.version, saved.status, saved.output]).toEqual([
    2,
    "approved",
    { ...brief, angle: "Type less, every day", avoid: ["Hype."] },
  ]);
});

test("regenerate needs a comment; the new version shows what changed, and the old one stays readable", async () => {
  const id = await atGate("Regenerate");
  await render(api, `/videos/${id}`);
  await until(() => expect(button("Regenerate")).toBeTruthy());
  await press("r");
  await until(() => expect(button("Send")).toBeTruthy());
  await click(button("Send"));
  await until(() =>
    expect(alert()).toContain("a regeneration needs a comment"),
  );
  await press("Escape");
  await until(() => expect(button("Send")).toBeFalsy());
  await click(button("Regenerate"));
  const comment = field<HTMLTextAreaElement>("comment");
  await type(comment, "Mention beginners.");
  comment.focus();
  // A letter typed in the box is not a shortcut; ⌘↵ sends.
  await press("e");
  expect(text()).not.toContain("Your edit");
  await press("Enter", { metaKey: true });
  await until(() => expect(stage()).toContain("Researchv2Running"));
  const v2 = await latest(id, "research");
  expect([v2.version, v2.comment]).toEqual([2, "Mention beginners."]);

  await work(v2.id, { ...brief, avoid: ["Do not shame beginners."] });
  await cleanup();
  await render(api, `/videos/${id}`);
  await until(() => expect(stage()).toContain("Researchv2Waiting for you"));
  await until(() => expect(details()).toContain("Changes since v1"));
  await until(() =>
    expect(details()).toContain("+ New: Do not say: Do not shame beginners."),
  );
  expect(document.querySelector(".diff")!.textContent).not.toMatch(/[{}"]/);
  expect(details()).toContain("You asked for this versionMention beginners.");
  expect(versions()).toEqual([
    expect.stringContaining("v2Waiting for youMention beginners."),
    expect.stringContaining("v1Replaced"),
  ]);

  await click(document.querySelectorAll(".version")[1]);
  await until(() => expect(stage()).toContain("Researchv1"));
  expect(location()).toBe(`/videos/${id}?step=research&v=1`);
  expect(text()).not.toContain("Do not say");
  expect(bar()).toContain("An older version. The latest is v2.");
  expect(button("Approve")).toBeFalsy();
  await click(button("Back to the latest"));
  await until(() => expect(text()).toContain("Do not shame beginners."));
  expect(button("Approve")).toBeTruthy();
});

test("reject asks first, and ends the video with its reason", async () => {
  const id = await atGate("Reject");
  await render(api, `/videos/${id}`);
  await until(() => expect(button("Reject")).toBeTruthy());
  await click(button("Reject"));
  await click(button("Cancel"));
  expect(dialog()).toBeNull();
  expect((await api.video(id)).status).toBe("in_progress");
  await click(button("Reject"));
  await type(field("reason"), "Off topic.");
  // Under a dialog the page's shortcuts are off.
  await press("Enter", { metaKey: true });
  await click(button("Yes, reject it"));
  await until(() =>
    expect(bar()).toContain("You rejected this video: Off topic."),
  );
  expect(dialog()).toBeNull();
  expect(button("Approve")).toBeFalsy();
  expect(details()).not.toContain("You asked for this version");
  expect((await api.video(id)).status).toBe("rejected");
  // The step stays as it was, and yet nothing waits (L17).
  expect((await latest(id, "research")).status).toBe("waiting_owner");
  expect(stage()).toContain("Researchv1Rejected");
  expect(rail()[1]).toBe("Research/Rejected/Manual");
  expect(railLink("Research")!.className).toContain("step-rejected");
  expect(text()).not.toMatch(/waiting for you/i);
  await click(railLink("Voice"));
  await until(() => expect(text()).toContain("This step never started"));
});

test("a failed step says why, and is retried", async () => {
  const id = await atGate("Retry");
  const r1 = await research(id);
  await fresh.database.db
    .update(step)
    .set({
      status: "failed",
      output: null,
      failure: {
        reason: "invalid_output",
        detail: "facts.0.source: a source is an http(s) URL",
      },
    })
    .where(eq(step.id, r1.id));
  await render(api, `/videos/${id}`);
  await until(() => expect(stage()).toContain("Researchv1Failed"));
  expect(text()).toContain("The research did not work");
  expect(text()).toContain("The answer did not follow the rules");
  expect(text()).toContain("facts.0.source: a source is an http(s) URL");
  await click(button("Retry"));
  await until(() => expect(stage()).toContain("Researchv2Running"));
  // Nothing to compare: said, and never the other version as something lost.
  expect(details()).toContain("This version is not made yet.");
  await work((await research(id)).id, brief);
  // Changed behind the page's back: it sees it with its next refresh.
  await until(
    () =>
      expect(details()).toContain(
        "Version 1 made nothing, so there is nothing",
      ),
    REFRESH_MS + 5_000,
  );
  await api.gate((await research(id)).id, {
    action: "regenerate",
    comment: "Again.",
  });
  await fresh.database.db
    .update(step)
    .set({
      status: "failed",
      failure: { reason: "timeout", detail: "too long" },
    })
    .where(eq(step.id, (await research(id)).id));
  await until(
    () => expect(details()).toContain("This version made nothing, so there is"),
    REFRESH_MS + 5_000,
  );
  expect(document.querySelector(".diff")).toBeNull();
});

test("a video whose step failed can be discarded", async () => {
  const id = await atGate("Discard");
  await fresh.database.db
    .update(step)
    .set({
      status: "failed",
      output: null,
      failure: { reason: "error", detail: "no folder", cause: "app_folder" },
    })
    .where(eq(step.id, (await research(id)).id));
  await render(api, `/videos/${id}`);
  await until(() => expect(button("Discard the video")).toBeTruthy());
  await click(button("Discard the video"));
  expect(dialog()!.textContent).toContain("Discard this video?");
  await type(field("reason"), "Wrong address.");
  await click(button("Yes, discard it"));
  await until(() =>
    expect(bar()).toContain("You rejected this video: Wrong address."),
  );
  expect(text()).toContain("Video discarded");
  expect(button("Retry")).toBeFalsy();
  expect(details()).not.toContain("You asked for this version");
  expect((await api.video(id)).status).toBe("rejected");
});

test("each step's mode is changed here, also before it starts (FR-PL-4)", async () => {
  const id = await atGate("Modes");
  await render(api, `/videos/${id}?step=script`);
  await until(() => expect(button("Auto")).toBeTruthy());
  await until(() => expect(text()).toContain("Then it waits for your review."));
  await click(button("Auto"));
  await until(() => expect(rail()[2]).toBe("Script/Not started/Auto"));
  expect(text()).toContain("Then it passes on its own.");
  expect((await api.video(id)).modes).toEqual({ script: "auto" });
  expect(button("Auto")!.getAttribute("aria-pressed")).toBe("true");

  await approve(id, "research");
  await work((await latest(id, "script")).id, script());
  expect((await latest(id, "script")).status).toBe("approved");

  await click(button("Default"));
  await until(() => expect(rail()[2]).toMatch(/Manual$/));
  expect((await api.video(id)).modes).toEqual({});
});

test("the owner picks a hook; another pick saves a new version opening with it (FR-SC-1)", async () => {
  const id = await atScript("Hooks");
  await render(api, `/videos/${id}`);
  await until(() => expect(stage()).toContain("Scriptv1Waiting for you"));
  const radios = () => [
    ...document.querySelectorAll<HTMLInputElement>('input[name="hook"]'),
  ];
  expect(radios().map((r) => r.checked)).toEqual([false, true, false]);
  expect(document.querySelector(".hook.on")!.textContent).toBe(
    "Three aliases, one minute, less typing.The end first. a concrete promiseIn this version",
  );
  expect(document.querySelector("[aria-label=Checks]")!.textContent).toContain(
    "139 words, about 56 s",
  );
  await click(radios()[0]);
  expect(document.querySelector(".sections")!.textContent).toContain(
    "HookStop typing git status all day.",
  );
  await click(button("Approve with hook 1"));
  await until(() => expect(stage()).toContain("Storyboardv1Running"));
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

test("the script says which story it tells, and flags what the last videos did (FR-SC-2, FR-SC-4)", async () => {
  const id = await atScript("Its story");
  await render(api, `/videos/${id}`);
  await until(() => expect(stage()).toContain("Scriptv1Waiting for you"));
  const page = document.querySelector(".reading")!.textContent;
  expect(page).toContain("The story: how to do it");
  expect(page).toContain("The viewer can add these aliases today");
  expect(page).toContain("An offer");
  // The other videos of this channel all used the same recorded script.
  expect(document.querySelector(".checks")!.textContent).toContain(
    "the same kind of story as “",
  );
});

test("the script shows what it worked out itself, and its long silence (FR-SC-6)", async () => {
  const id = await atGate("Its sums");
  await approve(id, "research");
  const output = script();
  output.sums = [
    { number: "210 times a week", how: "30 * 7", assumes: "every day alike" },
  ];
  output.sections[2]!.moods = ["dry"];
  output.sections[2]!.pauses = ["rest"];
  await work((await latest(id, "script")).id, output);
  await render(api, `/videos/${id}`);
  await until(() => expect(stage()).toContain("Scriptv1Waiting for you"));
  const page = document.querySelector(".reading")!.textContent;
  expect(page).toContain("Worked out from the facts");
  expect(page).toContain("210 times a week: 30 * 7 (every day alike)");
  expect(page).toContain("then 2 s of silence");
});

test("a script that arrives while the page is open keeps its own hook", async () => {
  const id = await atGate("Arrives");
  await approve(id, "research");
  await render(api, `/videos/${id}`);
  await until(() => expect(stage()).toContain("Scriptv1Running"));
  await work((await latest(id, "script")).id, script());
  await until(
    () => expect(stage()).toContain("Scriptv1Waiting for you"),
    REFRESH_MS + 5_000,
  );
  expect(document.querySelector(".hook.on")!.textContent).toContain(
    "Three aliases, one minute, less typing.",
  );
  expect(button("Approve")).toBeTruthy();
});

test("the script is edited section by section, with its rules checked while typing", async () => {
  const id = await atScript("Script edit");
  await render(api, `/videos/${id}`);
  await until(() => expect(button("Edit")).toBeTruthy());
  await click(button("Edit"));
  const checks = () => document.querySelector(".checks")!.textContent;
  await type(
    field("hooks.1.text"),
    "A hook that is far too long to be said in two seconds",
  );
  expect(checks()).toContain("a hook has at most 10 words (about 3 s)");
  await type(field("hooks.1.text"), "Type less today.");
  expect(checks()).not.toContain("a hook has at most");
  await type(field<HTMLTextAreaElement>("sections.6.text"), "Follow me now.");
  expect(checks()).toContain("an offer must name the keyword GATE");
  await type(
    field<HTMLTextAreaElement>("sections.6.text"),
    "Comment GATE to get the list.",
  );
  await press("Enter", { metaKey: true });
  await until(() => expect(stage()).toContain("Storyboardv1Running"));
  const saved = (await latest(id, "script")).output as ScriptOutput;
  // The chosen hook and the hook section are one text.
  expect([saved.hooks[1]!.text, saved.sections[0]!.text]).toEqual([
    "Type less today.",
    "Type less today.",
  ]);
  expect(saved.sections.at(-1)!.text).toBe("Comment GATE to get the list.");
});

test("an approved step is revised from here; its new version makes the later ones run again (FR-PL-6)", async () => {
  const id = await atScript("Revise");
  await render(api, `/videos/${id}`);
  await until(() => expect(stage()).toContain("Scriptv1"));
  await press("k");
  await until(() => expect(stage()).toContain("Researchv1Approved"));
  expect(bar()).toContain(
    "If you change it, the later steps that use what changed run again.",
  );
  expect(button("Approve")).toBeFalsy();
  expect(button("Reject")).toBeFalsy();
  await click(button("Regenerate"));
  await type(field<HTMLTextAreaElement>("comment"), "Mention beginners.");
  await click(button("Send"));
  await until(() => expect(stage()).toContain("Researchv2Running"));
  const v2 = await latest(id, "research");
  expect([v2.version, v2.status, v2.comment]).toEqual([
    2,
    "running",
    "Mention beginners.",
  ]);
  const better = { ...brief, avoid: ["Do not shame beginners."] };
  await work(v2.id, better);
  await cleanup();
  await render(api, `/videos/${id}`);
  await until(() => expect(stage()).toContain("Researchv2Waiting for you"));
  await click(button("Approve"));
  await until(() => expect(stage()).toContain("Scriptv2Running"));
  const scripts = (await api.video(id)).steps.filter(
    (s) => s.kind === "script",
  );
  expect(scripts.map((s) => [s.version, s.status, s.stale])).toEqual([
    [1, "stale", true],
    [2, "running", false],
  ]);
  expect(scripts[1]!.input).toMatchObject({ brief: better });
});

test("the storyboard shows its scenes on a timeline, and the scenes it asks for (FR-SB-2)", async () => {
  const id = await atStoryboard("Storyboard");
  await render(api, `/videos/${id}`);
  await until(() => expect(stage()).toContain("Storyboardv1Waiting for you"));
  expect(document.querySelectorAll(".scene-table tbody tr")).toHaveLength(12);
  expect(document.querySelectorAll(".lane .clip").length).toBeGreaterThan(12);
  // A short one has room for its number only: its name is on it for a screen
  // reader, and under the lines for who points at it or reaches it.
  const clip = document.querySelectorAll<HTMLButtonElement>(".lane .clip");
  const cta = [...clip].at(-1)!;
  expect(cta.querySelector("b")!.textContent).toBe("12");
  expect(cta.getAttribute("aria-label")).toBe("Scene 12: Cta end, 4.4 s");
  const named = () => document.querySelector(".lanes-name")!.textContent;
  expect(named()).toContain("Point at a part");
  cta.focus();
  await until(() => expect(named()).toBe("Scene 12: Cta end, 4.4 s"));
  await click(clip[0]);
  await until(() => expect(named()).toMatch(/^Part 1: Hook, /));
  expect(text()).toContain("Scene requests");
  expect(text()).toContain(
    "An animated git log graph that draws commits and branches as the voice names them. Closest: Code snippet",
  );
  // The storyboard has no form: it is edited as data.
  await click(button("Edit"));
  expect(button("Back to the form")).toBeFalsy();
  expect(field<HTMLTextAreaElement>("output").value).toContain(
    '"schemaVersion": 1',
  );
  await click(button("Cancel"));

  // The voice is made beside it; the preview waits for both.
  expect(await latest(id, "voice")).toMatchObject({ status: "running" });
  await cleanup();
  await render(api, `/videos/${id}?step=preview`);
  await until(() => expect(stage()).toContain("Preview"));
  expect(text()).toContain("Waiting for the storyboard and the voice");
  expect(text()).toContain("once the storyboard and the voice are approved.");
});

test("the voice is played, sped up, looped and moved by keys and words", async () => {
  const id = await atVoice("Voice");
  // Two addresses signed in the same second are equal: number them.
  let signed = 0;
  const numbered: StudioApi = {
    ...api,
    assetUrl: async (...args) =>
      `${await api.assetUrl(...args)}&signed=${(signed += 1)}`,
  };
  await render(numbered, `/videos/${id}`);
  await until(() => expect(stage()).toContain("Voicev1Waiting for you"));
  const take = () =>
    document.querySelector<HTMLAudioElement>('audio[aria-label="Voice take"]');
  await until(() => expect(take()).toBeTruthy());
  const voice = (await latest(id, "voice")).output as { audioAssetId: string };
  expect(take()!.src).toContain(voice.audioAssetId);
  expect(text()).toContain("-14.3 LUFS (target -14 ±1)");
  expect(text()).toContain("357 ms (at most 400)");
  expect(text()).toContain("198 words per minute");

  const { calls, media } = playable(take()!);
  expect(time()).toBe("0:00.0 / 0:42.1");
  await press(" ");
  await until(() => expect(button("Pause")).toBeTruthy());
  await click(button("Pause"));
  expect(calls).toEqual(["play", "pause"]);
  await press("ArrowRight", { shiftKey: true });
  await press("ArrowRight");
  await press("ArrowLeft");
  expect(time()).toBe("0:05.0 / 0:42.1");
  // One frame is a thirtieth of a second.
  await press(".");
  expect(Math.round(media.currentTime * 1000)).toBe(5_034);
  await press(".");
  await press(",");
  expect(Math.round(media.currentTime * 1000)).toBe(5_034);

  await type(
    document.querySelector<HTMLSelectElement>('[aria-label="Speed"]')!,
    "1.5",
  );
  expect(media.playbackRate).toBe(1.5);
  await type(
    document.querySelector<HTMLInputElement>('[aria-label="Volume"]')!,
    "0.4",
  );
  expect([media.volume, media.muted]).toEqual([0.4, false]);
  await press("m");
  expect(media.muted).toBe(true);
  await click(button("Turn the sound on"));
  expect([media.volume, media.muted]).toEqual([0.4, false]);

  // When the file's address expires, a new one carries on at the same place.
  const old = take()!.src;
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 15 * 60_000);
  media.dispatchEvent(new Event("error"));
  clock.mockRestore();
  await until(() => expect(take()!.src).not.toBe(old));
  media.currentTime = 0;
  media.dispatchEvent(new Event("loadedmetadata"));
  expect(Math.round(media.currentTime * 1000)).toBe(5_034);

  // A word is a place to jump to; the one being said is marked.
  const words = () => [...document.querySelectorAll(".words button")];
  await click(words()[20]);
  const at = takeWords()[20]!;
  expect(Math.round(media.currentTime * 1000)).toBe(at.startMs);
  expect(words()[20]!.getAttribute("aria-current")).toBe("true");
  expect(words()[19]!.className).toBe("said");

  // L three times: from here, to here, no loop. Playing goes round in it.
  await press("l");
  await press("ArrowRight");
  await press("l");
  expect(button("Stop the loop")).toBeTruthy();
  await press(" ");
  media.currentTime = at.startMs / 1000 + 1.2;
  await until(() =>
    expect(Math.round(media.currentTime * 1000)).toBe(at.startMs),
  );
  await press(" ");
  await press("l");
  expect(button("Loop: start here")).toBeTruthy();
});

test("the owner picks who speaks the video: before its voice, while it is spoken and after a take (FR-VO-11)", async () => {
  const id = await atScript("Who speaks");
  const spoken = async () =>
    ((await latest(id, "voice")).input as VoiceInput).voice;
  const foot = () => document.querySelector(".rail-foot")?.textContent ?? "";
  const pick = async (name: string) => {
    await until(() => expect(dialog()).toBeTruthy());
    const card = [...dialog()!.querySelectorAll("[aria-pressed] b")].find(
      (b) => b.textContent === name,
    );
    await click(card?.closest("button"));
  };

  // Before the step: it is only noted.
  await render(api, `/videos/${id}?step=voice`);
  await until(() =>
    expect(text()).toContain("spoken by Heart (AI voice), the channel's voice"),
  );
  await click(button("Change the voice"));
  await pick("Bella");
  expect(dialog()!.textContent).toContain("when the video gets to its voice");
  await click(button("Use this voice"));
  await until(() =>
    expect(text()).toContain("Bella (AI voice), your choice for this"),
  );
  expect(dialog()).toBeNull();
  expect(foot()).toContain("VoiceBella (AI voice)");

  // While it is spoken: that take is dropped. The storyboard is made beside it.
  await approve(id, "script");
  expect(await spoken()).toEqual(asLibraryConfig("af_bella"));
  await cleanup();
  await render(api, `/videos/${id}`);
  await until(() => expect(stage()).toContain("Storyboardv1Running"));
  await cleanup();
  await render(api, `/videos/${id}?step=voice`);
  await until(() => expect(stage()).toContain("Voicev1Running"));
  await until(() => expect(button("Change the voice")).toBeTruthy());
  await click(button("Change the voice"));
  await pick("Aiden");
  await click(button("Stop and speak it again"));
  await until(() => expect(stage()).toContain("Voicev2Running"));
  await speak(id);

  // The same voice again, with no comment to write: in another way.
  await cleanup();
  await render(api, `/videos/${id}`);
  await until(() => expect(text()).toContain("VoiceAiden (AI voice)Length"));
  // The channel comes from its own query: until then, no voice can be picked.
  await until(() => expect(button("Change the voice")).toBeTruthy());
  expect(text()).not.toContain("This take was spoken by");
  await press("r");
  await until(() =>
    expect(dialog()?.textContent).toContain("says it in another way"),
  );
  await click(dialog()!.querySelector(".btn.primary"));
  await until(() => expect(stage()).toContain("Voicev3Running"));
  expect(await spoken()).toMatchObject({ settings: { seed: 1 } });
  await speak(id);

  // The video follows its channel again, whose voice was not the take's.
  await api.setVoice(id, null);
  await cleanup();
  await render(api, `/videos/${id}`);
  await until(() =>
    expect(text()).toContain(
      "This take was spoken by Aiden (AI voice). The channel's voice is now Heart (AI voice).",
    ),
  );
  expect(foot()).toContain("Next take: Heart (AI voice)");
  expect((await latest(id, "voice")).version).toBe(3);

  // A step that was stopped: the voice changes there as well.
  await api.gate((await latest(id, "voice")).id, {
    action: "regenerate",
    comment: "",
  });
  await api.cancelStep((await latest(id, "voice")).id);
  await cleanup();
  await render(api, `/videos/${id}`);
  await until(() => expect(bar()).toContain("You stopped it"));
  const change = () =>
    [...document.querySelectorAll(".gatebar button")].find(
      (b) => b.textContent === "Change the voice",
    );
  await until(() => expect(change()).toBeTruthy());
  await click(change());
  await pick("Bella");
  await click(dialog()!.querySelector(".btn.primary"));
  await until(() => expect(stage()).toContain("Voicev5Running"));
  expect(await spoken()).toEqual(asLibraryConfig("af_bella"));
  await speak(id);
});

test("the preview plays in the browser; the final is watched, downloaded and rendered again; the pack is ready to post", async () => {
  const id = await atVoice("Last steps");
  // After the voice comes the preview: the Storyboard is composed in the
  // browser and plays in Remotion Player (FR-RD-1, ADR-M10). A worker with no
  // sound library says so (FR-SD-1).
  await previewed(id, { noSounds: "not_installed" });
  await render(api, `/videos/${id}`);
  await until(() => expect(stage()).toContain("Previewv1Waiting for you"));
  await until(() => expect(time()).toBe("0:00.0 / 0:42.1"));
  expect(text()).toContain("The worker has no sound library yet.");
  expect(document.querySelectorAll(".segments li")).toHaveLength(12);
  // The video stays still; each of these titles stays until its part is over.
  const parts = () =>
    [
      ...document.querySelectorAll(
        ":is(.still, .pack-thumbnail) + div .sub > h3",
      ),
    ].map((h) => h.textContent);
  expect(parts()).toEqual(["Comments 0 open", "Now playing", "Scenes 12"]);
  expect(document.querySelectorAll(".scrub .seg")).toHaveLength(12);
  expect(alert()).toBeUndefined();
  const captions = () => document.querySelector("[data-caption-zone]");
  await press("ArrowRight", { shiftKey: true });
  await until(() => expect(time()).toBe("0:05.0 / 0:42.1"));
  await until(() => expect(captions()).toBeTruthy());
  await press("C", { shiftKey: true });
  await until(() => expect(captions()).toBeNull());
  await click(button("Captions"));
  await until(() => expect(captions()).toBeTruthy());
  await click(document.querySelectorAll(".segments button")[3]);
  expect(
    document
      .querySelectorAll(".segments button")[3]!
      .getAttribute("aria-current"),
  ).toBe("true");
  // Instagram has its own buttons to show; TikTok has none (FR-RD-3).
  expect(button("Safe zones")).toBeFalsy();
  const over = document.querySelector<HTMLSelectElement>(
    '[aria-label="Platform buttons"]',
  )!;
  expect([...over.options].map((o) => o.textContent)).toEqual([
    "Off",
    "Instagram",
  ]);
  await type(over, "instagram");
  expect(document.querySelector('[data-platform="instagram"]')).toBeTruthy();
  // In full screen they stay on the film: its frame fills the screen.
  const filled: string[] = [];
  const frame = document.querySelector<HTMLElement>(".screen")!;
  frame.requestFullscreen = async () => void filled.push(frame.className);
  await click(button("Full screen"));
  expect(filled).toEqual(["screen"]);
  await type(over, "off");
  expect(document.querySelector("[data-platform]")).toBeNull();
  // Its sounds can be made again; the pictures change through the storyboard.
  expect(button("Edit")).toBeFalsy();
  await click(button("Redo the sounds"));
  expect(text()).toContain("What should change in the sounds of v2?");
  await click(button("Cancel"));
  await click(button("Revise the storyboard"));
  await until(() => expect(stage()).toContain("Storyboardv1Approved"));

  // The pack waits for the thumbnail too (V12-99).
  await work((await latest(id, "thumbnail")).id, null, async (job) => {
    const file = (kind: string, mime: string) =>
      upload(job, kind, mime, Buffer.from(kind));
    const png = await file("thumbnail", "image/png");
    const jpeg = await file("thumbnail_jpeg", "image/jpeg");
    return { output: thumbnailOutput(png, jpeg), assetIds: [png, jpeg] };
  });
  await approve(id, "thumbnail");
  const thumbnail = (await latest(id, "thumbnail")).output as ReturnType<
    typeof thumbnailOutput
  >;
  const chosen = thumbnail.options[thumbnail.choice.option]!;

  // Approving the preview starts the final render; its gate plays the MP4.
  await approve(id, "preview");
  await work((await latest(id, "final")).id, null, async (job) => {
    const mp4 = Buffer.from("....ftyp....moov....mdat....");
    const assetId = await upload(job, "final", "video/mp4", mp4);
    return {
      output: {
        videoAssetId: assetId,
        durationMs: 42_176,
        integratedLufs: -14,
        truePeakDb: -1.4,
        broken: [],
        // V12-46: found in the film; it waits at its gate all the same.
        checks: {
          ran: ["words", "picture"],
          findings: [
            {
              check: "picture",
              atMs: 12_000,
              what: "Nothing moves for 2.1 s.",
            },
          ],
        },
      },
      assetIds: [assetId],
    };
  });
  await cleanup();
  await render(api, `/videos/${id}`);
  await until(() => expect(stage()).toContain("Final renderv1Waiting for you"));
  const mp4 = () =>
    document.querySelector<HTMLVideoElement>('video[aria-label="Final video"]');
  await until(() => expect(mp4()).toBeTruthy());
  const final = (await latest(id, "final")).output as { videoAssetId: string };
  expect(mp4()!.src).toContain(final.videoAssetId);
  expect(text()).toContain("-1.4 dBTP (at most -1)");
  expect(parts()).toEqual([
    "Comments 0 open",
    "Checks 1 to look at",
    "The file",
    "Now playing",
    "Scenes 12",
  ]);
  expect(text()).toContain("All heard as written");
  expect(text()).toContain("Could not be checked");
  const { calls } = playable(mp4()!);
  await click(button("Watch at 0:12.0: Nothing moves for 2.1 s."));
  expect(mp4()!.currentTime).toBeCloseTo(11, 1);
  expect(calls.splice(0)).toEqual(["play"]);
  await press("F", { shiftKey: true });
  await click(button("Full screen"));
  expect(calls).toEqual(["fullscreen", "fullscreen"]);
  const href = (label: string) => new URL(link(label)!.getAttribute("href")!);
  const saveAs = (label: string) =>
    href(label).searchParams.get("response-content-disposition");
  await until(() => expect(link("Download the MP4")).toBeTruthy());
  expect(saveAs("Download the MP4")).toBe(
    'attachment; filename="last-steps-final.mp4"',
  );
  // The MP4 changes only by rendering again (V1-21).
  expect(button("Edit")).toBeFalsy();
  // Nobody reads a comment there: it asks only whether to do it.
  await click(button("Render it again"));
  expect(bar()).toContain("with the channel's settings as they are now");
  expect(document.querySelector("textarea[name=comment]")).toBeNull();
  await click(button("Cancel"));

  // Approving the final starts the publish pack (FR-PP-1).
  await click(button("Approve"));
  await until(() => expect(stage()).toContain("Publish packv1Running"));
  await work((await latest(id, "publish_pack")).id, null, async (job) => {
    const file = (mime: string, body: string) =>
      upload(job, "publish_pack", mime, Buffer.from(body));
    const coverAssetId = await file("image/png", "\x89PNG a cover");
    const zipAssetId = await file("application/zip", "PK a zip");
    return {
      output: {
        coverTitle: "Stop typing git twice",
        posts: {
          instagram: { caption: "Three aliases, hours saved. Comment GATE." },
          tiktok: { caption: "Comment GATE for the aliases" },
          youtube_shorts: null,
        },
        hashtags: ["#git", "#devtips", "#terminal"],
        ctaKeyword: "GATE",
        coverAssetId,
        zipAssetId,
      },
      assetIds: [coverAssetId, zipAssetId],
    };
  });
  const copied: string[] = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (t: string) => void copied.push(t) },
  });
  await cleanup();
  await render(api, `/videos/${id}`);
  await until(() => expect(stage()).toContain("Publish packv1Waiting for you"));
  const output = (await latest(id, "publish_pack")).output as {
    zipAssetId: string;
  };
  await until(() => expect(link("Download the MP4")).toBeTruthy());
  expect(href("Download the MP4").pathname).toContain(final.videoAssetId);
  expect(href("Download the pack").pathname).toContain(output.zipAssetId);
  expect(saveAs("Download the pack")).toBe(
    'attachment; filename="last-steps-publish-pack.zip"',
  );
  expect(
    document.querySelector<HTMLImageElement>('img[alt="Thumbnail"]')?.src,
  ).toContain(chosen.jpegAssetId);
  expect(href("Download JPEG").pathname).toContain(chosen.jpegAssetId);
  expect(href("Download PNG").pathname).toContain(chosen.pngAssetId);
  const caption =
    "Three aliases, hours saved. Comment GATE.\n\n#git #devtips #terminal";
  expect(text()).toContain(`caption${caption.length} / 2200`);
  expect(field("instagram-caption")).toBeTruthy();
  expect(field("tiktok-caption")).toBeTruthy();
  expect(parts()).toEqual([
    "The files",
    "What each platform gets",
    "Hashtags and keyword",
  ]);
  expect(text()).not.toContain("YouTube Shorts");
  await click(button("Copy the Instagram caption"));
  await until(() => expect(text()).toContain("Copied"));
  expect(copied).toEqual([caption]);
  expect(button("Edit")).toBeFalsy();

  // Approved, the video is done and its pack stays one click away.
  await click(button("Approve"));
  await until(() =>
    expect(document.querySelector(".rail-head")!.textContent).toContain("Done"),
  );
  await until(() => expect(link("Download the pack")).toBeTruthy());
  expect(document.querySelector(".gatebar")).toBeNull();
}, 30_000);

test("the owner swaps, silences and bans the sounds of a preview; what they hear is what is approved (FR-SD-4)", async () => {
  const id = await atVoice("With sounds");
  await previewed(id, async (job) => {
    const choice = async (sound: string) =>
      soundChoice(sound, {
        assetId: await upload(job, "sound", "audio/flac", Buffer.from(sound)),
      });
    const [door, gate, lid, whip, slide] = await Promise.all(
      ["cc0-door", "cc0-gate", "cc0-lid", "cc0-whip", "cc0-slide"].map(choice),
    );
    return {
      sounds: [
        placedSound("closing-breath", [door!, gate!, lid!], {
          hear: "a steadily humming fan",
          goesOn: true,
        }),
        placedSound("s1", [whip!], { by: "movement", hear: "It whips in" }),
        placedSound("s2", [slide!], {
          ...{ by: "movement", hear: "It slides up", atMs: 9_000 },
        }),
      ],
    };
  });
  await render(api, `/videos/${id}`);
  await until(() => expect(text()).toContain("2 small movement sounds"));
  const picked = (name: string) =>
    [...field<HTMLSelectElement>(`sound-${name}`).options].find(
      (o) => o.selected,
    )!.textContent;
  expect(picked("closing-breath")).toBe("Title of cc0-door");
  expect(text()).toContain("Sound before the closing words");
  expect(text()).toContain("Without this sound, there is a short silence.");
  expect(button("Approve")).toBeTruthy();

  // Heard at once: it plays from just before the moment.
  await type(field<HTMLSelectElement>("sound-closing-breath"), "2");
  expect(picked("closing-breath")).toBe("Title of cc0-lid");
  await until(() => expect(time()).toMatch(/^0:0[2-9]/));
  expect(button("Approve with your sounds")).toBeTruthy();
  await type(field<HTMLSelectElement>("sound-closing-breath"), "0");
  expect(button("Approve")).toBeTruthy();

  // A banned one gives way to the next, and can be allowed again.
  await click(button("Never play again: Title of cc0-door"));
  await until(() => expect(picked("closing-breath")).toBe("Title of cc0-gate"));
  expect(
    field<HTMLSelectElement>("sound-closing-breath").options[0]!.disabled,
  ).toBe(true);
  await click(button("Allow again: Title of cc0-door"));
  await until(() => expect(picked("closing-breath")).toBe("Title of cc0-door"));
  await click(button("Never play again: Title of cc0-door"));
  await until(() => expect(picked("closing-breath")).toBe("Title of cc0-gate"));

  // The small ones, all at once.
  await click(button("Silence them all"));
  expect([picked("s1"), picked("s2")]).toEqual(["Silent", "Silent"]);
  await click(button("Play them again"));
  expect(picked("s1")).toBe("Title of cc0-whip");
  await type(field<HTMLSelectElement>("sound-s2"), "silent");

  await click(button("Approve with your sounds"));
  await until(async () => {
    const saved = await latest(id, "preview");
    expect([saved.version, saved.status]).toEqual([2, "approved"]);
    const { sounds } = saved.output as {
      sounds: { id: string; chosen: number | null }[];
    };
    expect(sounds.map((s) => [s.id, s.chosen])).toEqual([
      ["closing-breath", 1],
      ["s1", 0],
      ["s2", null],
    ]);
  });
  // The final gets the two that play, and nothing else. It is made just after.
  await until(async () => expect(await latest(id, "final")).toBeTruthy());
  const { input } = await latest(id, "final");
  expect((input as { sounds: object[] }).sounds).toHaveLength(2);

  await work((await latest(id, "final")).id, null, async (job) => {
    const assetId = await upload(
      job,
      "final",
      "video/mp4",
      Buffer.from("....ftyp"),
    );
    return {
      output: {
        videoAssetId: assetId,
        durationMs: 42_176,
        integratedLufs: -14,
        truePeakDb: -1.4,
        broken: [],
      },
      assetIds: [assetId],
    };
  });

  // Even after the MP4 exists, a new preview edit can render it again.
  await cleanup();
  await render(api, `/videos/${id}?step=preview`);
  await until(() => expect(text()).toContain("2 small movement sounds"));
  expect(button("Use these sounds")).toBeFalsy();
  await type(field<HTMLSelectElement>("sound-closing-breath"), "silent");
  await click(button("Use these sounds"));
  await until(async () => {
    const next = await latest(id, "final");
    expect(next.version).toBe(2);
    expect((next.input as { sounds: object[] }).sounds).toHaveLength(1);
    expect((await latest(id, "voice")).version).toBe(1);
  });

  // The version from before is to look at: nothing to pick.
  await cleanup();
  await render(api, `/videos/${id}?step=preview&v=1`);
  await until(() => expect(text()).toContain("Title of cc0-door"));
  expect(document.querySelector('[name="sound-closing-breath"]')).toBeNull();
}, 30_000);

test("the preview shows the research's own picture, from the store, with its source (FR-SB-5)", async () => {
  const { id } = await api.createVideo({
    channelId,
    title: "With a photo",
    topic: { type: "text", text: "git aliases that save typing" },
  });
  let photo = "";
  await work((await research(id)).id, null, async (job) => {
    photo = await upload(job, "visual", "image/jpeg", Buffer.from("a photo"));
    const visual = {
      assetId: photo,
      kind: "image",
      shows: "A terminal",
      source: "https://commons.wikimedia.org/wiki/File:Terminal.jpg",
      width: 1920,
      height: 1528,
      licence: "CC BY 4.0",
      licenceUrl: "https://creativecommons.org/licenses/by/4.0/",
      credit: "A museum",
    };
    return { output: { ...brief, visuals: [visual] }, assetIds: [photo] };
  });
  await approve(id, "research");
  await work((await latest(id, "script")).id, script());
  await approve(id, "script");
  const storyboard = fixture("storyboard/plan");
  storyboard.plan.channelId = channelId;
  storyboard.plan.look = "night";
  for (const [i, scene] of storyboard.plan.scenes.entries())
    scene.side = i % 2 === 0 ? "dark" : "light";
  Object.assign(storyboard.plan.scenes[0], {
    scene: "photo@1",
    props: {
      visual: photo,
      cutout: false,
      focus: null,
      title: null,
      label: null,
      stamp: null,
    },
  });
  await work((await latest(id, "storyboard")).id, storyboard);
  await take(id);
  await previewed(id);

  await render(api, `/videos/${id}`);
  await until(() => expect(time()).toBe("0:00.0 / 0:42.1"));
  const stored = new URL(await api.assetUrl(photo)).pathname;
  await until(() =>
    expect(
      [...document.querySelectorAll<HTMLImageElement>(".screen img")].map(
        (i) => new URL(i.src).pathname,
      ),
    ).toContain(stored),
  );
  expect(document.querySelector(".screen")!.textContent).toContain(
    "Photo: A museum, CC BY 4.0",
  );
});

test("the owner comments on a moment of the preview, and the next storyboard gets it (FR-PL-9)", async () => {
  const id = await atVoice("Comments");
  await previewed(id);
  await render(api, `/videos/${id}`);
  await until(() => expect(time()).toBe("0:00.0 / 0:42.1"));
  expect(text()).toContain("Pause where something is off and press C.");
  const writing = () => document.querySelector(".comment-form") !== null;
  const box = () => field<HTMLTextAreaElement>("timecoded-comment");
  const comments = () => document.querySelector(".comments")!.textContent;
  const items = () =>
    [...document.querySelectorAll(".comments li p")].map((p) => p.textContent);
  const marks = () =>
    [...document.querySelectorAll<HTMLElement>(".comment-mark")].map((m) =>
      m.getAttribute("aria-label"),
    );

  // C opens the box at the playhead; Escape closes it, ⌘↵ posts and does
  // not approve the preview.
  await press("ArrowRight", { shiftKey: true });
  await until(() => expect(text()).toContain("Comment at 0:05.0"));
  await press("c");
  await until(() => expect(writing()).toBe(true));
  const key = (name: string, over: KeyboardEventInit = {}) => {
    box().focus();
    return press(name, over);
  };
  await key("Escape");
  await until(() => expect(writing()).toBe(false));
  await press("c");
  await key("Enter", { metaKey: true });
  expect(writing()).toBe(true);
  await type(box(), "The card lands late");
  await key("Enter", { metaKey: true });
  await until(() => expect(items()).toEqual(["The card lands late"]));
  expect((await latest(id, "preview")).status).toBe("waiting_owner");
  const [saved] = (await api.video(id)).comments;
  expect(saved).toMatchObject({
    atMs: 5_000,
    kind: "preview",
    version: 1,
    context: { scene: expect.stringMatching(/@\d+$/) },
  });
  expect(saved!.context.words).not.toBe("");

  await press("ArrowRight", { shiftKey: true });
  await until(() => expect(text()).toContain("Comment at 0:10.0"));
  await click(document.querySelector(".comment-new"));
  await type(box(), "Drop this");
  await click(button("Comment"));
  await until(() => expect(marks()).toHaveLength(2));
  // A mark and a time both jump there.
  await click(document.querySelectorAll(".comment-mark")[0]);
  await until(() => expect(time()).toBe("0:05.0 / 0:42.1"));
  await click(document.querySelectorAll(".comment-time")[1]);
  await until(() => expect(time()).toBe("0:10.0 / 0:42.1"));

  const act = (item: number, label: string) => {
    const at = document.querySelectorAll(".comments li").item(item);
    const buttons = [...at.querySelectorAll("button")];
    return click(buttons.find((b) => b.textContent === label));
  };
  await act(0, "Edit");
  await type(box(), "The card lands a beat late");
  await click(button("Save"));
  await until(() => expect(items()[0]).toBe("The card lands a beat late"));
  await act(1, "Resolve");
  await until(() => expect(marks()).toEqual(["Comment at 0:05.0"]));
  expect(comments()).toContain("1 open");
  await click(button("Show 1 resolved"));
  await act(1, "Reopen");
  await until(() => expect(marks()).toHaveLength(2));
  await act(1, "Delete");
  await until(() => expect(dialog()?.textContent).toContain("“Drop this”"));
  await click(button("Delete it"));
  await until(() => expect(items()).toEqual(["The card lands a beat late"]));

  // Approving with an open comment asks first.
  expect(bar()).toContain("1 open comment. Revise the storyboard to send it");
  await press("Enter", { metaKey: true });
  await until(() =>
    expect(dialog()?.textContent).toContain("Approve with 1 open comment?"),
  );
  await click(button("Cancel"));
  await until(() => expect(dialog()).toBeFalsy());
  expect((await latest(id, "preview")).status).toBe("waiting_owner");

  // The revision takes it along, with nothing else to say.
  await click(button("Revise the storyboard"));
  await until(() => expect(stage()).toContain("Storyboardv1Approved"));
  await press("r");
  await until(() =>
    expect(bar()).toContain("It also gets your 1 open comment"),
  );
  await click(button("Send"));
  await until(async () =>
    expect((await latest(id, "storyboard")).version).toBe(2),
  );
  const { input } = await latest(id, "storyboard");
  expect((input as { comment: string }).comment).toContain(
    "- At 0:05.0 (scene ",
  );

  // The new preview still shows it, and says where it was left.
  const plan = fixture("storyboard/plan");
  plan.plan.channelId = channelId;
  await work((await latest(id, "storyboard")).id, plan);
  // The voice does not use the storyboard: the same take stays approved.
  await approve(id, "storyboard");
  expect(await latest(id, "voice")).toMatchObject({
    version: 1,
    status: "approved",
  });
  await previewed(id);
  await cleanup();
  await render(api, `/videos/${id}`);
  await until(() => expect(stage()).toContain("Previewv2Waiting for you"));
  await until(() => expect(comments()).toContain("on preview v1"));
  await click(button("Approve"));
  await click(button("Approve anyway"));
  await until(async () =>
    expect((await latest(id, "preview")).status).toBe("approved"),
  );
}, 30_000);

test("? lists the shortcuts, N starts a video", async () => {
  const id = await atGate("Shortcuts");
  await render(api, `/videos/${id}`);
  await until(() => expect(button("Approve")).toBeTruthy());
  await press("?", { shiftKey: true });
  await until(() =>
    expect(dialog()?.textContent).toContain("Keyboard shortcuts"),
  );
  await press("Escape");
  expect(dialog()).toBeNull();
  await press("n");
  await until(() => expect(dialog()?.textContent).toContain("New video"));
  await press("Escape");
});

// V12-63: the storyboard and the voice are made, and checked, side by side.

const statuses = async (id: string, ...kinds: string[]) => {
  const out: string[] = [];
  for (const kind of kinds) {
    const s = await latest(id, kind);
    out.push(s ? `v${s.version} ${s.status}` : "none");
  }
  return out;
};

async function arrange(id: string): Promise<void> {
  const storyboard = fixture("storyboard/plan");
  storyboard.plan.channelId = channelId;
  await work((await latest(id, "storyboard")).id, storyboard);
}

/** A video whose storyboard and voice both wait for the owner. */
async function atBoth(title: string): Promise<string> {
  const id = await atScript(title);
  await approve(id, "script");
  await arrange(id);
  await speak(id);
  return id;
}

const previews = async (id: string) =>
  (await api.video(id)).steps.filter((s) => s.kind === "preview").length;

test("both wait: 1 of 2 on either, then 2 of 2 on the other; one preview, by the keyboard (FR-PL-1)", async () => {
  const id = await atBoth("Both orders");
  await render(api, `/videos/${id}?step=voice`);
  await until(() =>
    expect(bar()).toContain(
      "Your turn, 1 of 2: listen, then decide. The storyboard waits for you too.",
    ),
  );
  await click(railLink("Storyboard"));
  await until(() =>
    expect(bar()).toContain(
      "Your turn, 1 of 2: check the scenes, then decide. The voice waits for you too.",
    ),
  );
  expect(rail().filter((r) => r.includes("Waiting for you"))).toHaveLength(2);

  // A key held down approves one step, not the one after it too.
  await press("Enter", { metaKey: true });
  await until(() => expect(stage()).toContain("Voicev1Waiting for you"));
  await press("Enter", { metaKey: true, repeat: true });
  await until(() =>
    expect(bar()).toContain(
      "Your turn, 2 of 2: listen, then decide. The preview starts as soon as you approve it.",
    ),
  );
  expect(await previews(id)).toBe(0);
  await press("Enter", { metaKey: true });
  await until(async () => expect(await previews(id)).toBe(1));

  // The other order.
  const other = await atBoth("Voice first");
  await approve(other, "voice");
  expect(await previews(other)).toBe(0);
  await cleanup();
  await render(api, `/videos/${other}`);
  await until(() =>
    expect(bar()).toContain(
      "Your turn, 2 of 2: check the scenes, then decide. The preview starts",
    ),
  );
  await approve(other, "storyboard");
  expect(await previews(other)).toBe(1);
});

test("one ready first: no count, and the page stays on it when the other is ready", async () => {
  const id = await atScript("Voice ready first");
  await approve(id, "script");
  await speak(id);
  await render(api, `/videos/${id}`);
  await until(() =>
    expect(bar()).toContain(
      "Your turn: you can decide now. The storyboard is still being made; the preview starts when both are approved.",
    ),
  );
  expect(bar()).not.toContain("of 2");
  await arrange(id);
  await until(
    () => expect(bar()).toContain("Your turn, 1 of 2: listen"),
    REFRESH_MS + 5_000,
  );
  expect(stage()).toContain("Voicev1");

  // The other way round.
  await cleanup();
  const scenes = await atStoryboard("Scenes ready first");
  await render(api, `/videos/${scenes}`);
  await until(() =>
    expect(bar()).toContain("The voice is still being made; the preview"),
  );
}, 30_000);

test("a step that fails or is made again leaves the other one alone; discarding stops both", async () => {
  const id = await atScript("One fails");
  await approve(id, "script");
  await api.cancelStep((await latest(id, "storyboard")).id);
  expect(await statuses(id, "storyboard", "voice")).toEqual([
    "v1 failed",
    "v1 running",
  ]);
  await speak(id);
  await render(api, `/videos/${id}`);
  await until(() =>
    expect(bar()).toContain(
      "Your turn: check it, then decide. The storyboard did not work; the preview starts when both are approved.",
    ),
  );
  await api.retryStep((await latest(id, "storyboard")).id);
  expect(await statuses(id, "storyboard", "voice")).toEqual([
    "v2 running",
    "v1 waiting_owner",
  ]);
  await arrange(id);
  await api.gate((await latest(id, "storyboard")).id, {
    action: "regenerate",
    comment: "Shorter scenes.",
  });
  expect(await statuses(id, "storyboard", "voice")).toEqual([
    "v3 running",
    "v1 waiting_owner",
  ]);

  const gone = await atScript("Discarded");
  await approve(gone, "script");
  await api.cancelStep((await latest(gone, "storyboard")).id);
  await api.gate((await latest(gone, "storyboard")).id, {
    action: "reject",
    reason: "No.",
  });
  expect((await api.video(gone)).status).toBe("rejected");
  // The voice was running: it is stopped too.
  expect((await latest(gone, "voice")).status).toBe("failed");
});

test("approvals at one moment start one preview", async () => {
  const id = await atBoth("At once");
  await Promise.all([approve(id, "storyboard"), approve(id, "voice")]);
  expect(await previews(id)).toBe(1);
  expect((await latest(id, "preview")).status).toBe("running");
});

test("a new script keeps a voice that says the same, running or waiting (FR-PL-6)", async () => {
  const edit = async (id: string, output: ScriptOutput) =>
    api.gate((await latest(id, "script")).id, { action: "edit", output });
  const id = await atScript("Script again");
  await approve(id, "script");
  const same = { ...script(), rationale: "Another reason, the same words." };
  await edit(id, same);
  expect(await statuses(id, "storyboard", "voice")).toEqual([
    "v2 running",
    "v1 running",
  ]);
  await speak(id);
  await edit(id, { ...same, rationale: "A third reason." });
  expect(await statuses(id, "voice")).toEqual(["v1 waiting_owner"]);
  const other = script();
  other.sections.at(-1)!.text = "Comment GATE for the whole list of aliases.";
  await edit(id, other);
  expect(await statuses(id, "voice")).toEqual(["v2 running"]);
});

test("on auto beside a manual step there is no count", async () => {
  const id = await atScript("Half auto");
  await api.setMode(id, "voice", "auto");
  await approve(id, "script");
  await speak(id);
  await arrange(id);
  await render(api, `/videos/${id}`);
  await until(() =>
    expect(bar()).toContain(
      "Your turn: check it, then decide. The preview starts as soon as you approve it.",
    ),
  );
  expect(bar()).not.toContain("of 2");
});

test("the Inbox, the videos list and one notification say that both wait (FR-NT-1, FR-UI-3)", async () => {
  // A channel of its own: the Inbox shows the video first.
  const before = channelId;
  channelId = (
    await api.createChannel({
      ...NEW_CHANNEL,
      slug: "pair",
      name: "Pair",
      ctaKeyword: "GATE",
    })
  ).id;
  const id = await atBoth("Pair in the Inbox");
  const { events } = await api.notifications();
  const gates = events.filter((e) => e.videoId === id && !e.read);
  expect(gates.map((e) => [e.stepKind, e.data.beside])).toEqual([
    ["voice", "storyboard"],
  ]);

  const sent: string[] = [];
  const telegram = new Notifications(
    fresh.database.db,
    async (m) => (sent.push(m), true),
    "https://studio.example",
    { warn: () => {} },
  );
  const ring = async (kind: "storyboard" | "voice") => {
    telegram.handle({ type: "gate", videoId: id, kind });
    await telegram.drain();
  };
  await ring("storyboard");
  await ring("voice");
  // The second one is silent: the owner was told and has not been back.
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain("Storyboard is waiting for you");
  // Back to ask for other scenes: they ring when they are ready.
  await api.gate((await latest(id, "storyboard")).id, {
    action: "regenerate",
    comment: "Shorter.",
  });
  await arrange(id);
  await ring("storyboard");
  expect(sent[1]).toContain("Storyboard and voice are waiting for you");

  await render(api, `/inbox?channel=${channelId}`);
  channelId = before;
  await until(() =>
    expect(text()).toContain(
      "The scenes and the voice are ready.Check both, in any order. The preview starts when both are approved.",
    ),
  );
  expect(link("Listen to the voice")!.getAttribute("href")).toBe(
    `/videos/${id}?step=voice`,
  );
  expect(link("See the scenes")!.getAttribute("href")).toBe(
    `/videos/${id}?step=storyboard`,
  );
  await cleanup();
  await render(api, "/videos");
  await until(() =>
    expect(text()).toContain("Storyboard and voice: waiting for you"),
  );
});
