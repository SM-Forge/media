// @vitest-environment jsdom
import type { ActiveJob, Step, StudioStatus, VideoDetail } from "@media/schema";
import { act } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import type { StudioApi } from "../../src/web/api.js";
import { NEW_CHANNEL } from "../../src/web/channel-form.js";
import { SWAP_MS } from "../../src/web/making.js";
import { startLab } from "../helpers/lab.js";
import {
  button,
  cleanup,
  click,
  dialog,
  render,
  until,
  type Page,
} from "./harness.js";

// V12-14 (FR-PL-10): the page of a step that is being made shows who makes it
// and what happens, and says only what the worker reported. The video and the
// channel are a real Studio's; the tests set what the worker says.

let lab: Awaited<ReturnType<typeof startLab>>;
let video: VideoDetail;
beforeAll(async () => {
  lab = await startLab();
  const channel = await lab.api.createChannel({
    ...NEW_CHANNEL,
    slug: "making",
    name: "Making",
    ctaKeyword: "MAKE",
    agentOrder: ["codex-cli", "claude-cli"],
  });
  const { id } = await lab.api.createVideo({
    channelId: channel.id,
    title: "Git aliases",
    topic: { type: "text", text: "git aliases" },
  });
  video = await lab.api.video(id);
}, 60_000);
afterEach(cleanup);
afterAll(() => lab?.stop());

type Said = Partial<ActiveJob>;
let page: Page;
let step: Step;
let status: StudioStatus;

function set(over: Partial<Step>, job: Said | null, workers = true) {
  const research = video.steps.find((s) => s.kind === "research")!;
  step = { ...research, status: "running", ...over };
  status = {
    workers: workers
      ? [
          {
            id: "macos-gpu",
            runtime: "macos-gpu",
            commit: null,
            state: "busy",
            lastSeenAt: new Date().toISOString(),
          },
        ]
      : [],
    jobs: job
      ? [
          {
            kind: step.kind as ActiveJob["kind"],
            channelId: video.channelId,
            channelName: "Making",
            videoId: video.id,
            videoTitle: video.title,
            stepId: step.id,
            stepVersion: 1,
            scanId: null,
            takeId: null,
            styleRunId: null,
            state: "running",
            attempt: 1,
            startedAt: new Date(Date.now() - 72_000).toISOString(),
            phase: null,
            percent: null,
            agent: null,
            site: null,
            pages: null,
            tookOverFrom: null,
            retryAt: null,
            ...job,
          },
        ]
      : [],
  };
}
/** Opens the step's page in the state just set. */
async function open(...state: Parameters<typeof set>) {
  set(...state);
  const api: StudioApi = {
    ...lab.api,
    status: async () => status,
    video: async () => ({
      ...video,
      steps: [
        ...video.steps.filter(
          (s) => s.kind !== step.kind && s.kind === "topic",
        ),
        step,
      ],
    }),
  };
  page = await render(api, `/videos/${video.id}?step=${step.kind}`);
  await until(() => expect(making()).toBeTruthy());
  await until(() => expect(page.queryClient.isFetching()).toBe(0));
}
/** The worker says something new. */
async function next(...state: Parameters<typeof set>) {
  set(...state);
  await act(() => page.queryClient.invalidateQueries());
}
const making = () => document.querySelector(".making")!;
const now = () => making().querySelector("h3")!.textContent;
const meta = () => making().querySelector("p")!.textContent;
const scene = () => making().querySelector("svg")!.dataset.scene;
const stages = () =>
  [...making().querySelectorAll("li")].map(
    (li) => `${li.className || "next"}: ${li.textContent}`,
  );
const face = () => document.querySelector<SVGElement>(".node .toon-face");

describe("an agent at work", () => {
  test("research: the search, the site and its pages, the brief, the check", async () => {
    const agent = "claude-cli";
    await open({}, { agent, phase: "working" });
    expect(now()).toBe("Working on the brief");
    expect(meta()).toMatch(/^Claude · 1 min 1\d s$/);
    expect(making().className).toContain("claude");
    expect(scene()).toBe("running");
    expect(face()!.dataset.mood).toBe("awake");
    expect(stages()).toEqual([
      "next: Searching the web",
      "next: Reading the pages",
      "next: Writing the brief",
      "next: Checking the facts",
      "next: Collecting what to show",
    ]);

    await next({}, { agent, phase: "searching" });
    expect(now()).toBe("Searching the web");
    await next({}, { agent, phase: "reading", site: "git-scm.com", pages: 1 });
    expect(now()).toBe("Reading git-scm.com");
    expect(meta()).toContain(" · 1 page read");
    expect(stages().slice(0, 3)).toEqual([
      "done: Searching the web",
      "now: Reading the pages",
      "next: Writing the brief",
    ]);
    // It searches again: the pages it read stay read.
    await next({}, { agent, phase: "searching", pages: 4 });
    expect(meta()).toContain(" · 4 pages read");
    expect(stages().slice(0, 2)).toEqual([
      "now: Searching the web",
      "done: Reading the pages",
    ]);
    await next({}, { agent, phase: "reading" });
    expect(now()).toBe("Reading the files");
    await next({}, { agent, phase: "writing", pages: 4, attempt: 2 });
    expect(now()).toBe("Writing the brief");
    expect(meta()).toContain(" · attempt 2");
    // A worker that says nothing yet.
    await next({}, {});
    expect(now()).toBe("The research is being made");
    // Its page is ahead of the list of jobs for a moment.
    await next({}, null);
    expect(now()).toBe("The research is being made");
    expect(scene()).toBe("running");
  });

  test.each([
    ["script", "working", "Writing the script"],
    ["storyboard", "writing", "Arranging the scenes"],
    ["storyboard", "collecting", "Looking at the pictures"],
    ["storyboard", "reviewing", "Judging its own shots"],
    ["storyboard", "drawing", "Drawing what no picture shows"],
    ["publish_pack", "cover", "Drawing the cover"],
  ] as const)("%s, %s: %s", async (kind, phase, says) => {
    await open({ kind }, { agent: "codex-cli", phase });
    expect(now()).toBe(says);
    expect(making().className).toContain("codex");
    expect(making().querySelectorAll(".codex .t-body").length).toBeGreaterThan(
      0,
    );
  });

  test(
    "one agent takes over: said for a moment, then in small",
    async () => {
      const job: Said = {
        agent: "codex-cli",
        tookOverFrom: "claude-cli",
        phase: "working",
      };
      await open({}, job);
      expect(now()).toBe("Claude reached its limit: Codex takes over");
      expect(scene()).toBe("swap");
      expect(making().textContent).toContain("Your turn, Codex");
      await until(() => expect(scene()).toBe("running"), SWAP_MS + 4_000);
      expect(meta()).toContain("took over from Claude");
      // The next attempt may start with Claude, and change again.
      await next({}, { agent: "claude-cli", phase: "working", attempt: 2 });
      expect(meta()).not.toContain("took over");
      await next({}, { ...job, attempt: 2 });
      expect(scene()).toBe("swap");
    },
    SWAP_MS + 15_000,
  );
});

describe("the voice and the final render: tools, no character", () => {
  test("each phase of the voice has its scene; a mouth only with an avatar", async () => {
    const kind = "voice";
    await open({ kind, input: { lipSync: true } }, { phase: "speaking" });
    expect(now()).toBe("Speaking the script");
    expect(making().className.trim()).toBe("making");
    expect(making().querySelector(".t-body")).toBeNull();
    expect(making().querySelectorAll(".t-wave")).toHaveLength(22);
    expect(stages()).toHaveLength(5);
    await next({ kind, input: { lipSync: true } }, { phase: "mouth" });
    expect(making().querySelectorAll(".t-lip")).toHaveLength(4);
    await next({ kind, input: {} }, { phase: "cloning" });
    expect(now()).toBe("Preparing the cloned voice");
    expect(stages().join()).not.toContain("mouth");
    await next({ kind, input: {} }, { phase: "polishing" });
    expect(making().querySelector(".t-sweep")).toBeTruthy();
    await next({ kind, input: {} }, { phase: "timing" });
    expect(making().querySelectorAll(".t-word")).toHaveLength(6);
    expect(face()).toBeNull();
  });

  test("the film is as far as the render is", async () => {
    const width = () =>
      making().querySelector(".t-exposed")!.getAttribute("width");
    await open({ kind: "final" }, { phase: "rendering", percent: null });
    expect(making().textContent).not.toContain("%");
    await next({ kind: "final" }, { phase: "rendering", percent: 25 });
    const reel = making().querySelector(".t-reel");
    expect(making().textContent).toContain("25 %");
    expect(width()).toBe("100");
    await next({ kind: "final" }, { phase: "rendering", percent: 50 });
    expect(width()).toBe("200");
    expect(making().querySelector(".t-reel")).toBe(reel); // it goes on turning
    await next({ kind: "final" }, { phase: "uploading" });
    expect(width()).toBe("400");
    expect(stages().at(-1)).toBe("now: Uploading");
    // Nothing moves while it waits.
    await next({ kind: "final", status: "pending" }, { state: "queued" });
    expect(making().querySelector(".toon-still")).toBeTruthy();
  });
});

describe("nobody at work", () => {
  test("waiting for the worker, or for one to connect", async () => {
    await open({ status: "pending" }, { state: "queued", startedAt: null });
    expect(now()).toBe("Waiting for the worker");
    expect(making().textContent).toContain("Next up");
    // Who will try first, in the channel's order.
    expect(making().className).toContain("codex");
    expect(face()!.dataset.mood).toBe("asleep");
    expect(stages()).toEqual([]);
    await next({ status: "pending" }, { state: "queued" }, false);
    expect(now()).toBe("Waiting: no worker is connected");
    await click(button("Stop the research of Git aliases"));
    expect(dialog()?.textContent).toContain("Stop the research?");
  });

  test("a usage limit: until when, and for how many agents", async () => {
    const retryAt = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const status = "paused_usage_limit";
    await open({ status }, { state: "paused", retryAt });
    expect(now()).toBe("Both agents reached their usage limit");
    expect(meta()).toMatch(
      /^It goes on by itself: .*\d\d:\d\d\. Nothing is lost\.$/,
    );
    expect(scene()).toBe("limit");
    const input = { agentOrder: ["claude-cli"] };
    await next({ status, input }, null);
    expect(now()).toBe("Claude reached its usage limit");
    expect(meta()).toBe("It goes on by itself later. Nothing is lost.");
  });

  test("failed: who, why and what it said; stopped by the owner is no failure", async () => {
    const detail = "claude-cli: sections: too long";
    await open(
      { status: "failed", failure: { reason: "invalid_output", detail } },
      null,
    );
    expect(now()).toBe("The research did not work");
    expect(meta()).toContain("did not follow the rules");
    expect(making().querySelector("pre")!.textContent).toBe(detail);
    expect(making().className).toContain("claude");
    expect(face()!.dataset.mood).toBe("puzzled");
    await next(
      {
        status: "failed",
        failure: { reason: "error", detail: "no folder", cause: "app_folder" },
      },
      null,
    );
    expect(meta()).toContain("your home folder is closed to it, on purpose");
    expect(document.body.textContent).toContain(
      "It was not tried again: that would not help.",
    );
    await next(
      { status: "failed", failure: { reason: "cancelled", detail: "" } },
      null,
    );
    expect(now()).toBe("You stopped the research");
    expect(making().querySelector("pre")).toBeNull();
    expect(face()!.dataset.mood).toBe("asleep");
    expect(button("Retry")).toBeTruthy();
  });
});
