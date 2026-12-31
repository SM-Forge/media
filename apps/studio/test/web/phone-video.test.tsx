// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  narration,
  STEP_KINDS,
  timecode,
  type GateAction,
  type ScriptOutput,
  type Step,
  type StepKind,
  type VideoDetail,
  type VideoSummary,
  wordsDuring,
  sceneName,
  sceneText,
} from "@media/schema";
import { act } from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { EXAMPLE_DRAWING } from "@media/scenes";
import { ApiError, type StudioApi } from "../../src/web/api.js";
import { NEW_CHANNEL } from "../../src/web/channel-form.js";
import { FOLDS, PHONE } from "../../src/web/phone.js";
import { thumbnailOutput } from "../helpers/thumbnail.js";
import { startLab } from "../helpers/lab.js";
import {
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

// V12-84 (PRD FR-UI-12): the page of a video on a phone, and at the end on a
// tablet and a computer (V17-10, FR-UI-13). The Studio around it
// is a real one; the tests say what the video is, and write down what the owner
// decides. Sizes and sideways scroll are measured by test/phone/check.ts.

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
HTMLImageElement.prototype.decode ??= () => Promise.resolve();
// As in review.test.tsx: Remotion's own tests ask for a timeline we do not have.
vi.stubEnv("NODE_ENV", "development");

const fixture = (name: string) =>
  JSON.parse(
    readFileSync(
      join(__dirname, `../../../worker/test/fixtures/${name}.json`),
      "utf8",
    ),
  );
const script = fixture("script/en-script") as ScriptOutput;
const plan = fixture("storyboard/plan");
const words = narration(script)
  .split(" ")
  .map((word, i) => ({
    text: word,
    startMs: i * 330,
    endMs: i * 330 + 310,
    highlight: false,
  }));
const durationMs = words.length * 330;
const FILE = "6f1c1b7e-0000-4000-8000-0000000000a1";
const OUTPUTS: Record<StepKind, unknown> = {
  topic: {
    title: "Git aliases",
    topic: { type: "text", text: "git aliases that save typing" },
  },
  research: {
    topic: "Git aliases",
    angle: "Three aliases cover most of the calls",
    facts: [{ claim: "Typed 30 times a day.", source: "https://example.org" }],
    avoid: [],
  },
  script,
  storyboard: plan,
  voice: {
    audioAssetId: FILE,
    durationMs,
    integratedLufs: -14,
    longestGapMs: 300,
    words,
  },
  preview: { storyboardStepVersion: 1, voiceStepVersion: 1 },
  final: {
    videoAssetId: FILE,
    durationMs,
    integratedLufs: -14,
    truePeakDb: -1.4,
    checks: {
      ran: ["picture"],
      findings: [{ check: "picture", atMs: 5_000, what: "Nothing moves." }],
    },
  },
  thumbnail: { type: "title_card" },
  publish_pack: {
    coverTitle: "Stop typing git twice",
    posts: {
      instagram: { caption: "Three aliases." },
      tiktok: null,
      youtube_shorts: null,
    },
    hashtags: ["#git"],
    ctaKeyword: null,
    coverAssetId: FILE,
    zipAssetId: FILE,
  },
};

let lab: Awaited<ReturnType<typeof startLab>>;
let owner: Awaited<ReturnType<StudioApi["channel"]>>;
let made: VideoDetail;
let video: VideoDetail;
let others: VideoSummary[];
/** What the owner did: which step, and what with it. */
let did: [string, GateAction | string][];
let api: StudioApi;
let turn: (phone: boolean) => void;
/** Makes the window this wide. */
let resize: (width: number) => void;

beforeAll(async () => {
  lab = await startLab();
  const channel = await lab.api.createChannel({
    ...NEW_CHANNEL,
    slug: "phone",
    name: "Phone",
    ctaKeyword: "GATE",
  });
  const { id } = await lab.api.createVideo({
    channelId: channel.id,
    title: "Git aliases",
    topic: { type: "text", text: "git aliases" },
  });
  owner = await lab.api.channel(channel.id);
  made = await lab.api.video(id);
}, 60_000);
afterAll(() => lab?.stop());

const stepId = (kind: StepKind, version = 1) =>
  `6f1c1b7e-0000-4000-8000-0000000${version}00${STEP_KINDS.indexOf(kind)}0`;
function step(kind: StepKind, over: Partial<Step> = {}): Step {
  const version = over.version ?? 1;
  const input =
    kind === "storyboard"
      ? {
          channelId: plan.plan.channelId,
          language: "en",
          script,
          styleMd: "",
          captionStyle: "pop",
          agentOrder: ["claude-cli"],
          comment: null,
        }
      : {};
  return {
    ...made.steps[0]!,
    id: stepId(kind, version),
    kind,
    version,
    status: "approved",
    input,
    output: OUTPUTS[kind],
    comment: null,
    failure: null,
    ...over,
  } as Step;
}
/** The video at `kind`, with every step before it approved. */
function at(
  kind: StepKind,
  over: Partial<Step> = { status: "waiting_owner" },
  of: Partial<VideoDetail> = {},
): void {
  video = {
    ...made,
    steps: [
      ...STEP_KINDS.slice(0, STEP_KINDS.indexOf(kind)).map((k) => step(k)),
      step(kind, over),
    ],
    ...of,
  };
}
const making = {
  status: "running",
  output: null,
} as const satisfies Partial<Step>;
const comment = (atMs: number, words: string) => ({
  id: FILE,
  kind: "preview" as const,
  version: 1,
  atMs,
  text: words,
  context: { scene: null, words: "" },
  resolved: false,
  createdAt: made.createdAt,
});

beforeEach(() => {
  let width = 390;
  const listeners = new Set<() => void>();
  resize = (to) => {
    width = to;
    for (const listener of listeners) listener();
  };
  turn = (phone) => resize(phone ? 390 : 1440);
  localStorage.clear();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches:
      (query === PHONE && width < 768) ||
      (query === FOLDS && width >= 768 && width < 1280),
    addEventListener: (_: string, l: () => void) => listeners.add(l),
    removeEventListener: (_: string, l: () => void) => listeners.delete(l),
  }));
  others = [];
  did = [];
  api = {
    ...lab.api,
    video: async () => video,
    // At once: what can be changed depends on the channel.
    channel: async () => owner,
    videos: async () => others,
    assetUrl: async (id) => `https://files.example/${id}`,
    stepDiff: async () => ({ previousVersion: null, lines: [] }),
    gate: async (id, action) => {
      did.push([id, action]);
      const from = video.steps.find((s) => s.id === id)!;
      if (action.action === "reject") video = { ...video, status: "rejected" };
      else if (action.action === "regenerate")
        video = {
          ...video,
          steps: [
            ...video.steps,
            step(from.kind, { ...making, version: from.version + 1 }),
          ],
        };
      else {
        if (action.action === "edit")
          video = {
            ...video,
            steps: [
              ...video.steps,
              step(from.kind, {
                version: from.version + 1,
                output: action.output,
              }),
            ],
          };
        const next = STEP_KINDS[STEP_KINDS.indexOf(from.kind) + 1];
        const there = video.steps.some((s) => s.kind === next);
        video = {
          ...video,
          status: next ? video.status : "done",
          steps: [
            ...video.steps.map((s) =>
              s === from ? { ...s, status: "approved" as const } : s,
            ),
            ...(next && !there ? [step(next, making)] : []),
          ],
        };
      }
      return video;
    },
    retryStep: async (id) => {
      did.push([id, "retry"]);
      const [kind] = video.steps.filter((s) => s.id === id).map((s) => s.kind);
      at(kind!, making);
      return video;
    },
    startVideo: async (id) => {
      did.push([id, "start"]);
      at("research", making);
      return video;
    },
    discardVideo: async (id) => {
      did.push([id, "discard"]);
      video = { ...video, status: "rejected" };
      return video;
    },
  };
});
afterEach(async () => {
  await cleanup();
  vi.unstubAllGlobals();
});

/** Another video that waits for the owner. */
const other = (kind: StepKind): VideoSummary => ({
  ...made,
  id: "6f1c1b7e-0000-4000-8000-0000000000b2",
  title: "The other video",
  step: {
    id: FILE,
    kind,
    status: "waiting_owner",
    failure: null,
    cause: null,
    since: made.createdAt,
  } as unknown as VideoSummary["step"],
  steps: [],
  durationMs: null,
  coverAssetId: null,
  thumbnailAssetId: null,
});

const open = async (search = "") => {
  await render(api, `/videos/${made.id}${search}`);
  await until(() => expect(bar()).toBeTruthy());
};
const bar = () => document.querySelector(".phone-gate");
const note = () => bar()!.querySelector("p")?.textContent;
/** The buttons and links of the bar. */
const choices = () =>
  [...bar()!.querySelectorAll("button, a")].map((b) => b.textContent);
const inBar = (words: string) =>
  [...bar()!.querySelectorAll("button, a")].find(
    (b) => b.textContent === words,
  );
const rows = () =>
  [...dialog()!.querySelectorAll(".phone-rows")].map((list) =>
    [...list.querySelectorAll("b")].map((b) => b.textContent),
  );
const row = (title: string) =>
  [...dialog()!.querySelectorAll(".phone-rows button")].find(
    (b) => b.querySelector("b")!.textContent === title,
  );
const inSheet = (words: string) =>
  [...dialog()!.querySelectorAll("button, a")].find(
    (b) => b.textContent === words,
  );
const title = () => dialog()?.querySelector("h2")?.textContent;
const under = () => document.querySelector(".phone-step")?.textContent;

/** jsdom plays nothing: this gives an element a clock the test moves. */
function playable(media: HTMLMediaElement, more: object = {}) {
  const calls: string[] = [];
  let time = 0;
  const say = (what: string) => () => {
    calls.push(what);
    media.dispatchEvent(new Event(what));
    return Promise.resolve();
  };
  Object.defineProperties(media, {
    currentTime: { get: () => time, set: (t: number) => void (time = t) },
    play: { value: say("play") },
    pause: { value: say("pause") },
  });
  Object.assign(media, more);
  return calls;
}

describe("the steps", () => {
  test("are 9 icons that say their state and open the step", async () => {
    at("script");
    await open();
    expect(heading()).toBe("Git aliases");
    const icons = [...document.querySelectorAll(".phone-steps a")];
    expect(icons.map((a) => a.getAttribute("aria-label"))).toEqual([
      "Topic: Approved",
      "Research: Approved",
      "Script: Waiting for you",
      "Storyboard: Not started",
      "Voice: Not started",
      "Preview: Not started",
      "Thumbnail: Not started",
      "Final render: Not started",
      "Publish pack: Not started",
    ]);
    expect(icons[2]!.getAttribute("aria-current")).toBe("step");
    expect(under()).toBe("Script Waiting for you");
    // One column: what is beside it on a computer is not there.
    expect(document.querySelector(".rail, .stage-head")).toBeNull();
    await click(icons[1]);
    await until(() => expect(under()).toBe("Research Approved"));
    expect(text()).toContain("Three aliases cover most of the calls");
    expect(choices()).toEqual(["Change…", "Go to the script"]);
    await click(icons[0]);
    await until(() => expect(choices()).toEqual(["Go to the script"]));
    await click(icons[5]);
    await until(() => expect(note()).toBe("Nothing to do here yet."));
    expect(text()).toContain("Waiting for the storyboard and the voice");
  });

  test("each one that waits can be approved, and changed", async () => {
    for (const kind of STEP_KINDS.slice(1)) {
      const thumbnail = kind === "thumbnail";
      if (thumbnail)
        at(kind, {
          status: "waiting_owner",
          output: thumbnailOutput(FILE, FILE),
        });
      else at(kind);
      const approve = thumbnail ? "Approve option 2" : "Approve";
      await open();
      await until(() => expect(choices()).toEqual(["Change…", approve]));
      await click(inBar("Change…"));
      expect(rows()[0]!.length, kind).toBeGreaterThan(0);
      expect(rows()[1], kind).toEqual(["Reject this video"]);
      await click(button("Close"));
      await click(inBar(approve));
      await until(() =>
        expect(title()).toMatch(
          thumbnail ? /^Option 2 is the thumbnail$/ : / approved$/,
        ),
      );
      expect(did.splice(0)).toEqual([[stepId(kind), { action: "approve" }]]);
      await cleanup();
    }
  }, 30_000);

  test("a thumbnail a later Studio left is not shown, and hides nothing (V12-99)", async () => {
    at("preview");
    video.steps.push(step("thumbnail", { status: "waiting_owner" }));
    await open();
    await until(() => expect(choices()).toEqual(["Change…", "Approve"]));
    expect(text()).not.toContain("Thumbnail");
  });

  test("the details, the versions and the mode are in a sheet", async () => {
    at("script", { status: "waiting_owner", version: 2, comment: "Shorter" });
    video.steps.push(step("script"));
    await open();
    await click(button("Details"));
    expect(title()).toBe("Script: details");
    expect(dialog()!.textContent).toContain("Mode of this step");
    expect(dialog()!.textContent).toContain("You asked for this version");
    await until(() => expect(link("Phone")).toBeTruthy());
    await click(dialog()!.querySelectorAll(".version")[1]);
    await until(() => expect(dialog()).toBeNull());
    expect(note()).toBe("An older version. The latest is v2.");
    expect(under()).toContain("Script v1");
    await click(inBar("Back to the latest"));
    await until(() => expect(inBar("Approve")).toBeTruthy());
    await press("]");
    expect(title()).toBe("Script: details");
    await click(inSheet("Change the voice"));
    await until(() => expect(title()).toBe("Who speaks this video?"));
  });
});

test("a rejected video: no step waits, also not the one beside it (L17)", async () => {
  at(
    "voice",
    { status: "waiting_owner", comment: "Off topic." },
    { status: "rejected" },
  );
  video.steps.find((s) => s.kind === "storyboard")!.status = "waiting_owner";
  await open();
  const icons = [...document.querySelectorAll(".phone-steps a")];
  expect(
    icons.slice(3, 5).map((a) => [a.getAttribute("aria-label"), a.className]),
  ).toEqual([
    ["Storyboard: Rejected", expect.stringContaining("step-rejected")],
    ["Voice: Rejected", expect.stringContaining("step-rejected")],
  ]);
  expect(text()).toContain("You rejected this video");
  expect(document.body.innerHTML).not.toMatch(/waiting for you/i);
});

describe("the bar", () => {
  test("after Approve a sheet says what happens and shows the next thing", async () => {
    at("script");
    others = [other("final"), { ...other("final"), id: made.id }];
    await open();
    const hook = () => document.querySelectorAll('input[name="hook"]')[2];
    await until(() => expect(hook()).toBeTruthy());
    await click(hook());
    await click(inBar("Approve with hook 3"));
    await until(() => expect(title()).toBe("Script v2 saved and approved"));
    expect(did[0]![1]).toMatchObject({
      action: "edit",
      output: { chosenHook: 2 },
    });
    expect(dialog()!.textContent).toContain(
      "Now: the storyboard is being made.",
    );
    // The page behind it stays where the owner was.
    expect(location()).toBe(`/videos/${made.id}?step=script`);
    await until(() => expect(dialog()!.textContent).toContain("Next, waiting"));
    expect(dialog()!.textContent).toContain("The other video");
    await click(inSheet("Stay here"));
    expect(dialog()).toBeNull();
    expect(choices()).toEqual(["Change…", "Next: watch the video"]);
    await click(inBar("Next: watch the video"));
    expect(location()).toBe(`/videos/${others[0]!.id}?step=final`);
  });

  test("of the storyboard and the voice, the other one is next", async () => {
    at("voice");
    video.steps[3] = step("storyboard", { status: "waiting_owner" });
    await open("?step=voice");
    expect(note()).toBe("Your turn, 1 of 2. The storyboard waits for you too.");
    await click(inBar("Approve"));
    await until(() => expect(inSheet("See the scenes")).toBeTruthy());
    expect(dialog()!.textContent).toContain("same video");
    await click(inSheet("See the scenes"));
    await until(() => expect(dialog()).toBeNull());
    expect(under()).toBe("Storyboard Waiting for you");
  });

  test("the last approval ends the video, and offers the calendar", async () => {
    at("publish_pack");
    await open();
    await click(inBar("Approve"));
    await until(() =>
      expect(dialog()?.textContent).toContain("This video is done."),
    );
    expect(link("Plan it in the calendar")).toBeTruthy();
    await until(() => expect(inSheet("Back to the Inbox")).toBeTruthy());
    await click(button("Close"));
    expect(choices()).toEqual(["Plan it in the calendar"]);
    await click(button("Final render: Approved") ?? iconOf("Final render"));
    await until(() => expect(choices()).toEqual(["Go to the publish pack"]));
  });

  test("Reject takes two taps, away from Approve", async () => {
    at("final");
    await open();
    expect(choices()).not.toContain("Reject");
    await click(inBar("Change…"));
    // A list of its own, after everything that only changes something.
    expect(rows()).toEqual([
      ["Render it again", "Go back to an earlier step"],
      ["Reject this video"],
    ]);
    await click(row("Reject this video"));
    expect(did).toEqual([]);
    expect(title()).toBe("Reject this video?");
    await click(inSheet("Cancel"));
    expect(dialog()).toBeNull();
    await click(inBar("Change…"));
    await click(row("Reject this video"));
    await type(field("reason"), "Too long");
    await click(inSheet("Yes, reject it"));
    await until(() => expect(note()).toContain("You rejected this video"));
    expect(did).toEqual([
      [stepId("final"), { action: "reject", reason: "Too long" }],
    ]);
    expect(under()).toBe("Final render Rejected");
  });

  test("Change… makes a step again, edits it, or goes back", async () => {
    at("script");
    await open();
    await click(inBar("Change…"));
    await click(row("Edit it yourself"));
    expect(dialog()).toBeNull();
    expect(button("Save edit")).toBeTruthy();
    // A phone turned on its side is a computer's width: the words stay.
    await type(field("sections.1.text"), "Typed on the phone");
    await act(async () => turn(false));
    expect(field("sections.1.text").value).toBe("Typed on the phone");
    expect(document.querySelector(".stage-head")).toBeTruthy();
    await act(async () => turn(true));
    await click(button("Cancel"));
    await click(inBar("Change…"));
    await click(row("Make it again"));
    await type(field<HTMLTextAreaElement>("comment"), "Shorter");
    await click(inSheet("Send"));
    await until(() => expect(under()).toBe("Script Running"));
    expect(did).toEqual([
      [stepId("script"), { action: "regenerate", comment: "Shorter" }],
    ]);
    expect(text()).toContain("Script v2 is being made");
  });

  test("from the preview an earlier step gets the comment, and the open ones with it", async () => {
    at("preview", undefined, { comments: [comment(4_000, "Too dark")] });
    await open();
    expect(note()).toBe("Your turn: 1 open comment. To send it, use Change…");
    await click(inBar("Change…"));
    await click(row("Go back to an earlier step"));
    expect(rows()).toEqual([["Voice", "Storyboard", "Script", "Research"]]);
    await click(row("Storyboard"));
    expect(title()).toBe("Change the storyboard");
    expect(dialog()!.textContent).toContain("It also gets your 1 open comment");
    expect(dialog()!.textContent).toContain("Once you approve it");
    const box = field<HTMLTextAreaElement>("comment");
    box.focus();
    await press("Enter", { metaKey: true });
    await until(() => expect(under()).toBe("Storyboard Running"));
    expect(did).toEqual([
      [stepId("storyboard"), { action: "regenerate", comment: "" }],
    ]);
  });

  test("the voice is changed by who speaks; the storyboard not by hand", async () => {
    at("storyboard");
    await open();
    await click(inBar("Change…"));
    expect(rows()[0]).toEqual(["Make it again", "Go back to an earlier step"]);
    await cleanup();
    at("preview");
    await open();
    await click(inBar("Change…"));
    await click(row("Go back to an earlier step"));
    // Who can speak it comes with the channel.
    await until(() => expect(row("Voice")).toBeTruthy());
    await click(row("Voice"));
    await until(() => expect(title()).toBe("Who speaks this video?"));
    await click(inSheet("Cancel"));
    await click(iconOf("Voice"));
    await until(() => expect(under()).toBe("Voice Approved"));
    await click(inBar("Change…"));
    await until(() => expect(row("Speak it again")).toBeTruthy());
    await click(row("Speak it again"));
    await until(() => expect(title()).toBe("Who speaks this video?"));
  });
});
const iconOf = (name: string) =>
  [...document.querySelectorAll(".phone-steps a")].find((a) =>
    a.getAttribute("aria-label")!.startsWith(`${name}:`),
  );

describe("a step nobody has to approve now says what to do", () => {
  test("one that runs, and one at a usage limit", async () => {
    others = [other("publish_pack")];
    at("storyboard", making);
    const now = new Date().toISOString();
    api.status = async () => ({
      workers: [
        {
          id: "mac",
          runtime: "macos-gpu",
          commit: null,
          state: "busy",
          lastSeenAt: now,
        },
      ],
      jobs: [],
    });
    await open();
    await until(() =>
      expect(note()).toBe(
        "Nothing to do now. You get a message when it waits.",
      ),
    );
    await until(() => expect(choices()).toEqual(["Next: check the posts"]));
    await cleanup();
    at("storyboard", { ...making, status: "paused_usage_limit" });
    await open();
    expect(note()).toBe(
      "Nothing to do now. It goes on by itself after the limit.",
    );
    expect(text()).toContain("reached");
  });

  test("without a worker, to connect it", async () => {
    at("storyboard", making);
    await open();
    await until(() =>
      expect(note()).toBe("Connect the worker: then it goes on by itself."),
    );
    await until(() => expect(choices()).toEqual(["Back to the Inbox"]));
  });

  test("one that failed: Retry, or another way behind Change…", async () => {
    const failure = { reason: "error" as const, detail: "it broke" };
    at("voice", { status: "failed", output: null, failure });
    await open();
    expect(note()).toBe("It failed after its automatic retries.");
    expect(choices()).toEqual(["Change…", "Retry"]);
    await click(inBar("Change…"));
    await until(() =>
      expect(rows()).toEqual([
        ["Change the voice", "Go back to an earlier step"],
        ["Discard this video"],
      ]),
    );
    await click(row("Change the voice"));
    await until(() => expect(title()).toBe("Who speaks this video?"));
    await click(inSheet("Cancel"));
    await click(inBar("Retry"));
    await until(() => expect(under()).toBe("Voice Running"));
    expect(did).toEqual([[stepId("voice"), "retry"]]);
  });

  test("one that waits for its hour: start it now, move it or discard it", async () => {
    const startAt = new Date(Date.now() + 3_600_000).toISOString();
    const wait = () => at("topic", {}, { startAt, startedAt: null });
    wait();
    await open("?step=research");
    expect(note()).toMatch(/^It starts .* at \d\d:\d\d\./);
    expect(document.querySelectorAll(".phone-gate")).toHaveLength(1);
    await click(inBar("Change…"));
    expect(rows()).toEqual([["Change the hour"], ["Discard this video"]]);
    await click(row("Change the hour"));
    await until(() => expect(title()).toBe("Change the hour"));
    await click(inSheet("Cancel"));
    await click(inBar("Start now"));
    await until(() => expect(under()).toBe("Research Running"));
    await cleanup();
    wait();
    await open();
    await click(inBar("Change…"));
    await click(row("Discard this video"));
    expect(did.map(([, what]) => what)).toEqual(["start"]);
    await click(button("Discard it"));
    await until(() => expect(note()).toContain("You rejected this video"));
  });
});

describe("what plays", () => {
  test("the voice: a tap on a word plays from there, a finger moves the line", async () => {
    at("voice");
    await open();
    await until(() => expect(document.querySelector("audio")).toBeTruthy());
    const audio = document.querySelector("audio")!;
    const calls = playable(audio);
    await click(document.querySelector('[data-word="10"]'));
    expect(audio.currentTime).toBeCloseTo(3.3);
    expect(calls).toEqual(["play"]);
    expect(button("Pause")).toBeTruthy();
    await until(() =>
      expect(document.querySelector(".tap-words .now")!.textContent).toBe(
        `${words[10]!.text} `,
      ),
    );
    await click(document.querySelector(".tap-words"));
    expect(calls).toEqual(["play"]);
    const line = document.querySelector<HTMLElement>('[role="slider"]')!;
    // The pointer of a test is not a real one.
    line.setPointerCapture = () => {};
    line.getBoundingClientRect = () => ({ left: 0, width: 100 }) as DOMRect;
    for (const [what, clientX] of [
      ["pointerdown", 10],
      ["pointermove", 50],
    ] as const)
      await act(async () => {
        line.dispatchEvent(
          new MouseEvent(what, { bubbles: true, clientX, buttons: 1 }),
        );
      });
    expect(audio.currentTime).toBeCloseTo(durationMs / 2_000, 1);
    await click(button("5 seconds back"));
    expect(audio.currentTime).toBeCloseTo(durationMs / 2_000 - 5, 1);
    await click(button("Speed: 1×"));
    expect(audio.playbackRate).toBe(1.25);
    expect(button("Speed: 1.25×")).toBeTruthy();
  });

  test("the final: an iPhone's own full screen, and its panels", async () => {
    at("final", undefined, { comments: [comment(4_000, "Too dark")] });
    await open();
    const film = () => document.querySelector<HTMLVideoElement>("video")!;
    await until(() => expect(film()).toBeTruthy());
    expect(film().playsInline || film().hasAttribute("playsinline")).toBe(true);
    let full = 0;
    const calls = playable(film(), {
      requestFullscreen: undefined,
      webkitEnterFullscreen: () => void (full += 1),
    });
    await click(button("Play the film"));
    expect(calls).toEqual(["play"]);
    await click(button("Full screen"));
    expect(full).toBe(1);
    expect(document.querySelector(".phone-film.full")).toBeNull();
    // A comment is about the moment on screen.
    await click(button("Comments, 1 open"));
    expect(calls).toEqual(["play", "pause"]);
    expect(dialog()!.textContent).toContain("Too dark");
    await click(dialog()!.querySelector(".comment-time"));
    expect(film().currentTime).toBe(4);
    expect(dialog()).toBeNull();
    await press("c");
    expect(title()).toBe("Comments");
    await click(button("Close"));
    await click(button("Checks and the file"));
    await until(() => expect(link("Download the MP4")).toBeTruthy());
    await click(button("Watch at 0:05.0: Nothing moves."));
    expect(film().currentTime).toBe(4);
    expect(dialog()).toBeNull();
    await click(button("Player"));
    await click(button("1.5×"));
    expect(film().playbackRate).toBe(1.5);
    // It starts again a little before its end, where it would stop.
    await click(button("Loop"));
    expect(button("Loop")!.getAttribute("aria-checked")).toBe("true");
    film().currentTime = durationMs / 1_000 - 0.05;
    await until(() => expect(film().currentTime).toBeLessThan(1));
    await click(button("Loop"));
    await click(button("Instagram"));
    expect(document.querySelector(".screen [data-platform]")).toBeTruthy();
    await click(button("Close"));
    // The phone's own full screen has the file alone: over the page instead.
    await click(button("Full screen"));
    expect(full).toBe(1);
    expect(
      document.querySelector(".phone-film.full [data-platform]"),
    ).toBeTruthy();
    await click(button("Close full screen"));
    // Approving stops the film: the sheet has the next one.
    await click(inBar("Approve"));
    await click(button("Approve anyway"));
    await until(() => expect(title()).toBe("Final render approved"));
    expect(calls.at(-1)).toBe("pause");
  });

  test("a film without a full screen of its own fills the page", async () => {
    at("final");
    await open();
    await until(() => expect(document.querySelector("video")).toBeTruthy());
    playable(document.querySelector("video")!, {
      requestFullscreen: undefined,
      webkitEnterFullscreen: () => {
        throw new Error("InvalidStateError");
      },
    });
    const full = () => document.querySelector(".phone-film.full");
    await click(button("Full screen"));
    expect(full()).toBeTruthy();
    await press("Escape");
    expect(full()).toBeNull();
    await cleanup();
    // The preview is no file: always over the page.
    at("preview");
    await open();
    await until(() => expect(button("Full screen")).toBeTruthy());
    await click(button("Full screen"));
    expect(full()).toBeTruthy();
    await click(button("Close full screen"));
    expect(full()).toBeNull();
    await click(button("Scenes"));
    expect(dialog()!.textContent).toContain("Now playing");
  });
});

const cards = () => [...document.querySelectorAll(".scene-cards > li")];

describe("the storyboard and the publish pack", () => {
  test("each scene is a card: its time, its kind, what is on screen and what is said", async () => {
    at("storyboard");
    const [first, second] = plan.plan.scenes;
    const step3 = video.steps.at(-1)!;
    const picture = {
      kind: "image",
      assetId: FILE,
      shows: "A terminal",
      source: "https://example.org/a",
      licence: "CC0",
      credit: null,
      width: 800,
      height: 600,
    };
    const clip = "6f1c1b7e-0000-4000-8000-0000000000a2";
    step3.input = {
      ...(step3.input as object),
      visuals: [picture, { ...picture, kind: "video", assetId: clip }],
    };
    step3.output = {
      ...plan,
      plan: {
        ...plan.plan,
        scenes: [
          { ...first, props: { ...first.props, visual: FILE } },
          { ...second, props: { visual: clip, startMs: 11_000 } },
          ...plan.plan.scenes.slice(2),
        ],
      },
    };
    await open();
    expect(cards()).toHaveLength(plan.plan.scenes.length);
    expect(document.querySelector("table")).toBeNull();
    expect(cards()[0]!.querySelector(".scene-time")!.textContent).toContain(
      "0:00.0",
    );
    expect(cards()[1]!.querySelector(".scene-time")!.textContent).toBe(
      `${timecode(first.durationMs)}${(second.durationMs / 1_000).toFixed(1)} s`,
    );
    expect(cards()[0]!.querySelector("b")!.textContent).toBe(
      sceneName(first.scene),
    );
    expect(cards()[0]!.querySelector(".scene-what > span")!.textContent).toBe(
      sceneText(first.props),
    );
    // The words of that scene, not of the whole script.
    expect(cards()[0]!.querySelector(".scene-said p")!.textContent).toBe(
      wordsDuring(plan.plan, script, 0).join(" "),
    );
    await until(() =>
      expect(cards()[0]!.querySelector("img")!.getAttribute("src")).toBe(
        `https://files.example/${FILE}`,
      ),
    );
    expect(cards()[0]!.querySelector("img")!.alt).toBe("A terminal");
    // A clip shows the moment it starts from.
    expect(cards()[1]!.querySelector("video")!.getAttribute("src")).toBe(
      `https://files.example/${clip}#t=11`,
    );
    // No text and no picture: the number of the scene, and it says so.
    expect(cards()[1]!.textContent).toContain("No text on screen");
  });

  test("a scene shows its drawing, and never what would stand in for it", async () => {
    at("storyboard");
    const step3 = video.steps.at(-1)!;
    const [first, ...rest] = plan.plan.scenes;
    const props = {
      brief: "A crack that runs over the cup",
      instead: { scene: "photo@2", props: { visual: FILE } },
      drawing: EXAMPLE_DRAWING,
    };
    step3.output = {
      ...plan,
      plan: {
        ...plan.plan,
        scenes: [{ ...first, scene: "drawing@1", props }, ...rest],
      },
    };
    await open();
    expect(cards()[0]!.querySelector("b")!.textContent).toBe("Drawing");
    expect(cards()[0]!.querySelector(".scene-what")!.textContent).toContain(
      "A crack that runs over the cup",
    );
    await until(() =>
      expect(cards()[0]!.querySelector(".scene-shows > div")).toBeTruthy(),
    );
    expect(cards()[0]!.querySelector("img")).toBeNull();
  });

  const POSTS = {
    instagram: { caption: "Three aliases." },
    tiktok: null,
    youtube_shorts: { title: "Git aliases", description: "Type less." },
  };
  const packed = () => {
    at("publish_pack");
    video.steps.at(-1)!.output = {
      ...(OUTPUTS.publish_pack as object),
      posts: POSTS,
      hashtags: ["#git", "#code", "#dev"],
    };
    // The channel's list decides which cards there are (FR-PO-12), also when it comes late.
    api.accounts = async (id) => ({
      ...(await lab.api.accounts(id)),
      platforms: ["instagram", "youtube_shorts", "tiktok"],
    });
  };

  test("each text is copied whole, with one tap and a clear Copied", async () => {
    packed();
    const taken: string[] = [];
    let allowed = true;
    // Over plain http there is no clipboard: the hidden field is copied.
    Object.assign(document, {
      execCommand: () => {
        const box = document.activeElement as HTMLTextAreaElement;
        if (allowed) taken.push(box.value);
        return allowed;
      },
    });
    await open();
    const card = (name: string) =>
      [...document.querySelectorAll(".pack-platform")].find(
        (c) => c.querySelector("h4")!.textContent === name,
      )!;
    await until(() =>
      expect(document.querySelectorAll(".pack-platform")).toHaveLength(3),
    );
    expect(card("Instagram").textContent).toContain("31 / 2200");
    await click(button("Copy the Instagram caption"));
    expect(taken).toEqual(["Three aliases.\n\n#git #code #dev"]);
    expect(button("Copied: the Instagram caption")!.textContent).toBe("Copied");
    allowed = false;
    await click(button("Copy the YouTube Shorts title"));
    expect(card("YouTube Shorts").textContent).toContain(
      "Select the text to copy it.",
    );
    allowed = true;
    await click(button("Copy the YouTube Shorts title"));
    expect(taken.at(-1)).toBe("Git aliases");
    expect(card("YouTube Shorts").querySelector(".error")).toBeNull();
    await click(button("Copy the YouTube Shorts description"));
    expect(taken.at(-1)).toBe("Type less.\n\n#git #code #dev");
  });

  test("the film, the cover and the pack are saved under their names, with a link that still works", async () => {
    packed();
    let asked = 0;
    api.assetUrl = async (id, name) =>
      `https://files.example/${id}?${name ?? "shown"}&${(asked += 1)}`;
    await open();
    await until(() => expect(link("Download the film")).toBeTruthy());
    for (const [words, name] of [
      ["Download the film", "git-aliases-final.mp4"],
      ["Download the cover", "git-aliases-cover.png"],
      ["Download the pack", "git-aliases-publish-pack.zip"],
    ] as const)
      expect(link(words)!.getAttribute("href")).toContain(`?${name}&`);
    const tap = async (words: string) => {
      const event = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
      });
      // jsdom goes nowhere: only whether the link itself was followed counts.
      let followed = false;
      const see = (e: Event) => {
        followed = !e.defaultPrevented;
        e.preventDefault();
      };
      window.addEventListener("click", see, { once: true });
      await act(async () => void link(words)!.dispatchEvent(event));
      return followed;
    };
    const before = asked;
    expect(await tap("Download the film")).toBe(true);
    expect(asked).toBe(before);
    // The phone slept: its link is too old, so a new one is asked for first.
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 20 * 60_000);
    expect(await tap("Download the film")).toBe(false);
    vi.mocked(Date.now).mockRestore();
    expect(asked).toBeGreaterThan(before);
  });

  test("turned into a computer's window, both have the computer layout again", async () => {
    at("storyboard");
    await open();
    await act(async () => turn(false));
    expect(cards()).toHaveLength(0);
    expect(document.querySelector(".scene-table")).toBeTruthy();
    await cleanup();
    turn(true);
    packed();
    await open();
    expect(document.querySelector(".phone-pack")).toBeTruthy();
    await act(async () => turn(false));
    expect(document.querySelector(".pack .pack-platform")).toBeTruthy();
  });
});

test.each([true, false])(
  "FR-UI-8: confirm by name and return to Videos (phone %s)",
  async (phone) => {
    turn(phone);
    at("research", making);
    const remove = vi.fn(async () => undefined);
    api.deleteVideo = remove;
    await render(api, `/videos/${made.id}`);
    await until(() => expect(button("Details")).toBeTruthy());
    if (phone) await click(button("Details"));
    await click(button("Delete this video"));
    const confirmation = () => document.querySelector('[role="alertdialog"]');
    expect(confirmation()?.textContent).toContain(made.title);
    expect(confirmation()?.textContent).toContain("cannot be undone");
    await click(button("Cancel"));
    expect(remove).not.toHaveBeenCalled();
    await click(button("Delete this video"));
    await click(confirmation()?.querySelector(".danger-solid"));
    await until(() => expect(location()).toBe("/videos"));
    expect(remove).toHaveBeenCalledWith(made.id);
  },
);

test.each([true, false])(
  "FR-UI-12: the Videos list explains the calendar refusal (phone %s)",
  async (phone) => {
    turn(phone);
    others = [other("script")];
    api.deleteVideo = async () => {
      throw new ApiError(409, "Take it off the calendar first.");
    };
    await render(api, "/videos");
    await until(() => expect(button("Delete “The other video”")).toBeTruthy());
    await click(button("Delete “The other video”"));
    await click(button("Delete video"));
    await until(() =>
      expect(link("Open calendar")?.getAttribute("href")).toContain(
        others[0]!.id,
      ),
    );
    expect(dialog()?.textContent).toContain("Take it off the calendar first.");
    await click(button("Close"));
  },
);
describe("a broken film (V14-7, FR-AP-3)", () => {
  const broken = {
    ...(OUTPUTS.final as object),
    checks: undefined,
    broken: [{ what: "black", atMs: 12_000 }],
  };
  test.each([true, false])(
    "phone %s: no yes, what is wrong, and the way out",
    async (phone) => {
      turn(phone);
      at("final", { status: "waiting_owner", output: broken });
      await render(api, `/videos/${made.id}`);
      await until(() =>
        expect(document.body.textContent).toContain(
          "This film is broken, so it cannot be approved or posted.",
        ),
      );
      expect(document.body.textContent).toContain(
        "If it comes out the same, make the storyboard again",
      );
      expect(button("Approve")).toBeFalsy();
      if (!phone)
        expect(button("Watch at 0:12.0: The picture is black.")).toBeTruthy();
      await click(button("Make the final again"));
      await click(button("Yes, make it again"));
      await until(() =>
        expect(did).toEqual([
          [stepId("final"), { action: "regenerate", comment: "" }],
        ]),
      );
    },
  );
  test("the research shows what each source says about the main point", async () => {
    const say = (sources: unknown) =>
      at("research", {
        status: "waiting_owner",
        output: { ...(OUTPUTS.research as object), sources },
      });
    say({
      point: "How often it is typed",
      verdict: "contradict",
      sides: [
        { says: "30 times a day", source: "https://one.example/a" },
        { says: "<b>90</b> times a day", source: "https://two.example/b" },
      ],
    });
    await open();
    const shown = document.body.textContent;
    expect(shown).toContain("The sources contradict each other");
    expect(shown).toContain("30 times a day");
    expect(shown).toContain("<b>90</b> times a day");
    await cleanup();
    say(null);
    await open();
    expect(document.body.textContent).toContain(
      "could not say whether its sources agree",
    );
    await cleanup();
    say({ point: "How often it is typed", verdict: "agree", sides: [] });
    await open();
    expect(document.body.textContent).toContain(
      "does not name two different pages",
    );
  });
});

test("A deleted video replaces stale detail even with a cached result", async () => {
  at("research", making);
  const page = await render(api, `/videos/${made.id}`);
  await until(() => expect(bar()).toBeTruthy());
  api.video = async () => {
    throw new ApiError(404, "gone");
  };
  await act(() =>
    page.queryClient.invalidateQueries({ queryKey: ["video", made.id] }),
  );
  await until(() => expect(heading()).toContain("deleted"));
  expect(bar()).toBeNull();
});

describe("every step on a tablet and a computer (FR-UI-13)", () => {
  const FOLDED = [768, 1024];
  const GATES = STEP_KINDS.filter((kind) => kind !== "topic");
  /** Words of what each step made: what one approves must be there to read. */
  const MADE: Partial<Record<StepKind, string>> = {
    research: "Typed 30 times a day.",
    script: "Choose the hook",
    storyboard: "Scenes",
    voice: "Words",
    preview: "Now playing",
    final: "Nothing moves.",
    thumbnail: "Agent's tip",
    publish_pack: "Three aliases.",
  };
  const stage = () => document.querySelector(".stage-body");
  const gate = () => document.querySelector(".gatebar");
  const shows = (kind: StepKind) =>
    until(() => {
      expect(stage()?.textContent).toContain(MADE[kind]);
      expect(gate()?.textContent).toContain("Your turn");
    });
  const openAt = async (
    width: number,
    kind: StepKind,
    over: Partial<Step> = {},
  ) => {
    await cleanup();
    did = [];
    const picture = (n: number) => FILE.slice(0, -1) + n;
    at(kind, {
      status: "waiting_owner",
      ...(kind === "thumbnail" && {
        output: thumbnailOutput([1, 2, 3].map(picture), [4, 5, 6].map(picture)),
      }),
      ...over,
    });
    resize(width);
    await render(api, `/videos/${made.id}?step=${kind}`);
    await until(() => expect(stage()?.textContent).toBeTruthy());
  };
  const inGate = (words: string) =>
    [...gate()!.querySelectorAll("button")].find((b) =>
      b.textContent!.startsWith(words),
    );
  const pressed = () =>
    ["Steps", "Details"].map((name) =>
      button(name)?.getAttribute("aria-pressed"),
    );
  /** As a finger or a mouse does it. */
  const tap = async (element: Element) => {
    await act(async () => {
      element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    await click(element);
  };

  describe.each([...FOLDED, 1280])("%i px", (width) => {
    test("each step is approved with what it made on screen", async () => {
      for (const kind of GATES) {
        await openAt(width, kind);
        await shows(kind);
        expect(dialog(), kind).toBeNull();
        await click(inGate("Approve"));
        await until(() =>
          expect(did, kind).toEqual([[stepId(kind), { action: "approve" }]]),
        );
      }
    }, 30_000);

    test("each step is sent back", async () => {
      const sent: string[] = [];
      api.thumbnail = async (id, action) => {
        did.push([id, action.action]);
        return video;
      };
      for (const kind of GATES) {
        await openAt(width, kind);
        await shows(kind);
        const again =
          { voice: "Speak it", preview: "Redo", final: "Render it" }[
            kind as string
          ] ?? (kind === "thumbnail" ? "Make it again" : "Regenerate");
        await click(inGate(again));
        if (kind === "voice") {
          // Another voice speaks it, or the same one again.
          expect(dialog()?.textContent).toContain("Who speaks this video?");
          continue;
        }
        // A final has no agent to tell anything.
        const words =
          document.querySelector<HTMLTextAreaElement>("[name=comment]");
        if (words) await type(words, "Shorter");
        await click(inGate(words ? "Send" : "Yes, make it again"));
        await until(() => expect(did, kind).toHaveLength(1));
        const [[id, action]] = did as [[string, GateAction | string]];
        expect(id).toBe(stepId(kind));
        sent.push(typeof action === "string" ? action : action.action);
      }
      expect(sent.filter((a) => a !== "others")).toHaveLength(6);
      expect(new Set(sent)).toEqual(new Set(["regenerate", "others"]));
    }, 30_000);

    test("each step is rejected, and then says so", async () => {
      for (const kind of GATES) {
        await openAt(width, kind);
        await shows(kind);
        await click(inGate("Reject"));
        await click(button("Yes, reject it"));
        await until(() =>
          expect(did, kind).toEqual([
            [stepId(kind), { action: "reject", reason: null }],
          ]),
        );
        await until(() =>
          expect(gate()?.textContent, kind).toContain("You rejected"),
        );
        expect(pressed()).toEqual(
          width < 1280 ? ["false", "false"] : ["true", "true"],
        );
      }
    }, 30_000);
  });

  test.each(FOLDED)(
    "at %i px both panels are closed at first, for each state",
    async (width) => {
      for (const over of [
        {},
        making,
        { status: "failed", output: null } as const,
        { status: "approved" } as const,
      ]) {
        await openAt(width, "script", over);
        expect(pressed()).toEqual(["false", "false"]);
        expect(document.querySelector(".rail, .details")).toBeNull();
      }
    },
  );

  test("while a panel is open nothing can be approved; Escape, its button, Close and a tap outside close it", async () => {
    await openAt(1024, "script");
    await shows("script");
    const veil = () => document.querySelector(".overlay.panel");
    // Under the veil, which lies over the step and its bar and not over the head.
    const opens = async (name: string) => {
      button(name)!.focus();
      await click(button(name));
      expect(dialog()?.textContent).toContain(name);
      expect(veil()!.parentElement!.contains(gate())).toBe(true);
      expect(veil()!.parentElement!.contains(button("Details")!)).toBe(false);
      // The focus is in the panel.
      expect(dialog()!.contains(document.activeElement)).toBe(true);
      await press("Enter", { metaKey: true });
      expect(did).toEqual([]);
    };
    const closed = (name: string) => {
      expect(veil()).toBeNull();
      expect(document.activeElement).toBe(button(name));
    };
    await opens("Details");
    await press("Escape");
    closed("Details");
    await opens("Steps");
    await click(button("Steps"));
    closed("Steps");
    await opens("Details");
    await click(dialog()!.querySelector('[aria-label="Close"]'));
    closed("Details");
    await opens("Steps");
    await tap(veil()!);
    closed("Steps");
    // Text marked from inside the panel to outside it is not a tap.
    await opens("Details");
    await act(async () => {
      dialog()!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    await click(veil());
    expect(pressed()).toEqual(["false", "true"]);
    // One at a time.
    await click(button("Steps"));
    expect(pressed()).toEqual(["true", "false"]);
    await press("Escape");
    await press("Enter", { metaKey: true });
    await until(() => expect(did).toHaveLength(1));
  });

  test("the panel of the steps opens another step, and is closed there", async () => {
    await openAt(768, "script");
    await click(button("Steps"));
    const to = (name: string) =>
      [...document.querySelectorAll(".rail .step")].find(
        (s) => s.querySelector("b")?.textContent === name,
      );
    await click(to("Research"));
    await until(() => expect(location()).toContain("step=research"));
    expect(pressed()).toEqual(["false", "false"]);
    // The one that is open already, too.
    await click(button("Steps"));
    await click(to("Research"));
    await until(() => expect(dialog()).toBeNull());
  });

  test("the mode of the step is in the panel of the details", async () => {
    await openAt(768, "script");
    const mode = () => document.querySelector('[aria-label^="Mode of"]');
    expect(mode()).toBeNull();
    await click(button("Details"));
    expect(dialog()!.contains(mode())).toBe(true);
    await act(async () => resize(1280));
    expect(document.querySelector(".stage-head")!.contains(mode())).toBe(true);
  });

  test("a computer remembers its panels, and a tablet changes nothing about that", async () => {
    await openAt(1280, "script");
    expect(pressed()).toEqual(["true", "true"]);
    await click(button("Details"));
    expect(pressed()).toEqual(["true", "false"]);
    // The window gets narrower while the owner types: the words stay.
    await click(inGate("Regenerate"));
    await type(field<HTMLTextAreaElement>("comment")!, "Shorter");
    await act(async () => resize(1024));
    expect(field<HTMLTextAreaElement>("comment")!.value).toBe("Shorter");
    expect(pressed()).toEqual(["false", "false"]);
    await click(button("Steps"));
    await act(async () => resize(1280));
    expect(pressed()).toEqual(["true", "false"]);
    expect(dialog()).toBeNull();
    // And it does not come back by itself.
    await act(async () => resize(1024));
    expect(pressed()).toEqual(["false", "false"]);
    await openAt(1440, "script");
    expect(pressed()).toEqual(["true", "false"]);
  });
});
