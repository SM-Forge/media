// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type ChannelAccounts,
  STEP_KINDS,
  type Calendar,
  type GateAction,
  type Step,
  type StepKind,
  type ThumbnailAction,
  type ThumbnailOption,
  type ThumbnailOutput,
  type VideoDetail,
  type VideoSummary,
} from "@media/schema";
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
import { ApiError, type StudioApi } from "../../src/web/api.js";
import { NEW_CHANNEL } from "../../src/web/channel-form.js";
import { FOLDS, PHONE } from "../../src/web/phone.js";
import { startLab } from "../helpers/lab.js";
import {
  alert,
  button,
  cleanup,
  click,
  dialog,
  field,
  link,
  location,
  press,
  render,
  text,
  type,
  until,
} from "./harness.js";

// V12-101 (FR-PL-1): the page of the thumbnail step, and the chosen image in
// the pack, the lists and the calendar. The step is off in what we ship, so it
// is switched on here, in the one place that decides it. The Studio around it
// is a real one; the tests say what the video is and write down what is asked.

vi.mock("../../../../packages/schema/src/thumbnail-switch.js", () => ({
  THUMBNAIL_STEP: true,
}));

HTMLImageElement.prototype.decode ??= async () => {};
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
// As in review.test.tsx: Remotion's own tests ask for a timeline we do not have.
vi.stubEnv("NODE_ENV", "development");

const fixture = (name: string) =>
  JSON.parse(
    readFileSync(
      join(__dirname, `../../../worker/test/fixtures/${name}.json`),
      "utf8",
    ),
  );
const id = (n: number) =>
  `6f1c1b7e-0000-4000-8000-${String(n).padStart(12, "0")}`;
const option = (n: number, over: Partial<ThumbnailOption> = {}) => ({
  idea: ["Two sides", "A wanted poster", "The worst moment"][n]!,
  why: `Reason ${n + 1}.`,
  layout: "poster",
  settings: {},
  pictures: [
    {
      from: { type: "drawing" as const, scene: "s1" },
      crop: { x: 0, y: 0, width: 1, height: 1 },
    },
  ],
  words: n === 1 ? ["Wanted", "by the army"] : [`Words ${n + 1}`],
  credit: null,
  uses: { facts: [], lines: ["The army lost."], scenes: [] },
  firstWords: null,
  pngAssetId: id(10 + n),
  jpegAssetId: id(20 + n),
  ...over,
});
const three = (over: Partial<ThumbnailOutput> = {}) =>
  ({
    type: "options",
    options: [option(0), option(1), option(2)],
    tip: { option: 1, reason: "It reads at the smallest size." },
    choice: { option: 1, by: "agent" },
    ...over,
  }) as ThumbnailOutput;
const script = (line: string) => ({
  hooks: [0, 1, 2].map(() => ({ text: "Who won?", why: "A question." })),
  chosenHook: 0,
  sections: [
    { kind: "hook", text: "Who won?" },
    { kind: "point", text: line },
    { kind: "cta", text: "Follow for more." },
  ],
  rationale: "Short.",
});

let lab: Awaited<ReturnType<typeof startLab>>;
let owner: Awaited<ReturnType<StudioApi["channel"]>>;
let made: VideoDetail;
let video: VideoDetail;
let others: VideoSummary[];
let calendar: Calendar;
let gone: string[];
/** What the owner asked: of which version, and what. */
let asked: [string, GateAction | ThumbnailAction | "retry"][];
let api: StudioApi;

beforeAll(async () => {
  lab = await startLab();
  const channel = await lab.api.createChannel({
    ...NEW_CHANNEL,
    slug: "thumbs",
    name: "Thumbs",
    ctaKeyword: "GATE",
  });
  const { id: videoId } = await lab.api.createVideo({
    channelId: channel.id,
    title: "The war lost to birds",
    topic: { type: "text", text: "emus" },
  });
  owner = await lab.api.channel(channel.id);
  made = await lab.api.video(videoId);
}, 60_000);
afterAll(() => lab?.stop());

const stepId = (kind: StepKind, version = 1) =>
  id(1000 * version + STEP_KINDS.indexOf(kind));
const PACK = {
  coverTitle: "Lost to birds",
  posts: {
    instagram: { caption: "A thousand emus." },
    tiktok: null,
    youtube_shorts: null,
  },
  hashtags: ["#emu", "#war", "#history"],
  ctaKeyword: null,
  coverAssetId: id(1),
  zipAssetId: id(2),
};
function step(kind: StepKind, over: Partial<Step> = {}): Step {
  const version = over.version ?? 1;
  const outputs: Partial<Record<StepKind, unknown>> = {
    topic: made.steps[0]!.output,
    thumbnail: three(),
    publish_pack: PACK,
    script: script("The army lost."),
  };
  return {
    ...made.steps[0]!,
    id: stepId(kind, version),
    kind,
    version,
    status: "approved",
    input: kind === "thumbnail" ? { script: script("The army lost.") } : {},
    output: outputs[kind] ?? {},
    comment: null,
    rationale: null,
    failure: null,
    ...over,
  } as Step;
}
/** The video with its film approved, and these versions of the thumbnail. */
function at(...thumbnails: Partial<Step>[]): void {
  video = {
    ...made,
    steps: [
      ...STEP_KINDS.filter(
        (k) => k !== "thumbnail" && k !== "publish_pack",
      ).map((k) => step(k)),
      ...thumbnails.map((over, i) =>
        step("thumbnail", { version: i + 1, ...over }),
      ),
    ],
  };
}
const waiting = { status: "waiting_owner" } as const;
const running = { status: "running", output: null } as const;

let phone: boolean;
let tablet: boolean;
beforeEach(() => {
  phone = false;
  tablet = false;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: (query === PHONE && phone) || (query === FOLDS && tablet),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  // jsdom has no layout to scroll.
  Element.prototype.scrollIntoView ??= () => undefined;
  others = [];
  calendar = { posts: [], ready: [] } as unknown as Calendar;
  gone = [];
  asked = [];
  const next = (over: Partial<Step>) => {
    const latest = video.steps
      .filter((s) => s.kind === "thumbnail")
      .sort((a, b) => b.version - a.version)[0]!;
    video = {
      ...video,
      steps: [
        ...video.steps,
        step("thumbnail", { version: latest.version + 1, ...over }),
      ],
    };
    return video;
  };
  api = {
    ...lab.api,
    video: async () => video,
    channel: async () => owner,
    videos: async () => others,
    calendar: async () => calendar,
    assetUrl: async (asset, name) => {
      if (gone.includes(asset)) throw new ApiError(404, "no such file");
      return `https://files.example/${asset}${name ? `?as=${name}` : ""}`;
    },
    stepDiff: async () => ({ previousVersion: null, lines: [] }),
    gate: async (of, action) => {
      asked.push([of, action]);
      if (action.action === "regenerate") return next(running);
      video = {
        ...video,
        ...(action.action === "reject" && { status: "rejected" as const }),
        steps: video.steps.map((s) =>
          s.id === of && action.action === "approve"
            ? { ...s, status: "approved" as const }
            : s,
        ),
      };
      return video;
    },
    thumbnail: async (of, action) => {
      asked.push([of, action]);
      if (action.action === "title_card")
        return next({ output: { type: "title_card" } });
      if (action.action !== "choose") return next(running);
      const from = video.steps.find((s) => s.id === of)!;
      return next({
        output: {
          ...(from.output as object),
          choice: { option: action.option, by: "owner" },
        },
      });
    },
    retryStep: async (of) => {
      asked.push([of, "retry"]);
      at(running);
      return video;
    },
  };
});
afterEach(async () => {
  await cleanup();
  vi.unstubAllGlobals();
});

const open = async (search = "?step=thumbnail") => {
  await render(api, `/videos/${made.id}${search}`);
  await until(() =>
    expect(
      document.querySelector(".thumb-stage, .pack, .phone-pack"),
    ).toBeTruthy(),
  );
};
const bar = () => document.querySelector(".gatebar, .phone-gate");
const note = () => bar()?.querySelector("p")?.textContent;
const choices = () =>
  [...(bar()?.querySelectorAll("button") ?? [])].map((b) =>
    // Without the shortcut shown on it.
    b.textContent!.replace(/(R|⌘↵)$/, ""),
  );
const inBar = (words: string) =>
  [...bar()!.querySelectorAll("button")].find((b) =>
    b.textContent!.startsWith(words),
  );
const radios = () => [
  ...document.querySelectorAll<HTMLInputElement>("[name=thumbnail]"),
];
const selected = () => radios().findIndex((r) => r.checked) + 1;
const notes = () =>
  [...document.querySelectorAll(".thumb-note")].map((n) => n.textContent);
const words = (n = 0) => field<HTMLTextAreaElement>(`words-${n}`);
const of = (version = 1) => stepId("thumbnail", version);

describe("three options wait", () => {
  test("at 800 px the options have room and either panel can open", async () => {
    tablet = true;
    at(waiting);
    await open();
    const panels = () =>
      ["Steps", "Details"].map((name) =>
        button(name)?.getAttribute("aria-pressed"),
      );
    expect(panels()).toEqual(["false", "false"]);
    await click(button("Steps"));
    expect(panels()).toEqual(["true", "false"]);
    await click(button("Details"));
    expect(panels()).toEqual(["false", "true"]);
    await click(button("Details"));
    expect(panels()).toEqual(["false", "false"]);
  });

  test("the agent's one is selected, and approving it is a plain approval", async () => {
    at(waiting);
    await open();
    expect(radios().map((r) => r.getAttribute("aria-label"))).toEqual([
      "Option 1: Two sides",
      "Option 2: A wanted poster",
      "Option 3: The worst moment",
    ]);
    expect(selected()).toBe(2);
    // What a screen reader says besides: the words on it, and why.
    const about = document.getElementById(
      radios()[1]!.getAttribute("aria-describedby")!,
    );
    expect(about!.textContent).toBe(
      "It says: Wanted, by the army. Reason 2. Agent's tip.",
    );
    await until(() =>
      expect(document.querySelector(".thumb img")?.getAttribute("src")).toBe(
        `https://files.example/${id(20)}`,
      ),
    );
    expect(choices()).toEqual(["Reject", "Make it again", "Approve option 2"]);
    expect(note()).toContain("The film goes on meanwhile");
    await click(inBar("Approve option 2"));
    await until(() => expect(text()).toContain("Option 2 is the thumbnail"));
    expect(asked).toEqual([[of(), { action: "approve" }]]);
  });

  test("another is chosen with the keys, and approved", async () => {
    at(waiting);
    await open();
    await press("3");
    expect(selected()).toBe(3);
    await press("1");
    expect(selected()).toBe(1);
    await click(radios()[2]);
    expect(choices().at(-1)).toBe("Approve option 3");
    await press("Enter", { metaKey: true });
    await until(() =>
      expect(asked).toEqual([[of(), { action: "choose", option: 2 }]]),
    );
  });

  test("other words show at once, can be taken back, and are approved with it", async () => {
    at(waiting);
    await open();
    await press("e");
    await until(() => expect(document.activeElement).toBe(words()));
    await type(words(1), "since\n1932 ");
    const drawn = () => document.querySelector(".thumb-live")?.textContent;
    expect(drawn()).toBe("Wantedsince\n1932 ");
    expect(choices().at(-1)).toBe("Approve option 2 with your words");
    await click(button("Take the first words back"));
    expect(drawn()).toBeUndefined();
    expect(button("Take the first words back")).toBeUndefined();
    await type(words(1), " ");
    expect(text()).toContain("Each part needs a word.");
    expect(inBar("Approve")!.disabled).toBe(true);
    await press("Enter", { metaKey: true });
    expect(asked).toEqual([]);
    await type(words(1), "since\n1932 ");
    // Each option keeps its own words while one looks at the others.
    await press("Escape");
    await click(radios()[0]);
    expect(words().value).toBe("Words 1");
    await click(radios()[1]);
    await click(inBar("Approve option 2 with your words"));
    await until(() =>
      expect(asked).toEqual([
        [
          of(),
          {
            action: "words",
            option: 1,
            words: ["Wanted", "since\n1932"],
            approve: true,
          },
        ],
      ]),
    );
    await until(() =>
      expect(text()).toContain("Option 2 is drawn with your words"),
    );
  });

  const drawingInput = () => ({
    script: fixture("script/en-script"),
    plan: fixture("storyboard/plan").plan,
    visuals: [],
    facts: [],
    brandKit: owner.brandKit,
    avatar: null,
  });

  test("changing words draws the source picture, not the saved cover", async () => {
    const assetId = id(90);
    at({
      ...waiting,
      input: {
        ...drawingInput(),
        visuals: [
          {
            kind: "image",
            assetId,
            shows: "An emu",
            width: 800,
            height: 900,
            credit: null,
            source: "https://example.org/bird",
            licence: "CC0",
          },
        ],
      },
      output: three({
        options: [
          option(0),
          option(1, {
            pictures: [
              {
                from: { type: "visual", visual: assetId },
                crop: { x: 0, y: 0, width: 1, height: 1 },
              },
            ],
          }),
          option(2),
        ],
      } as never),
    });
    await open();
    await type(words(1), "since then");
    await until(() =>
      expect(
        document.querySelector(
          `.thumb img[src="https://files.example/${assetId}"]`,
        ),
      ).toBeTruthy(),
    );
    expect(document.querySelector(".thumb-live")).toBeNull();
  });

  test("the words are drawn as the worker will draw them, and checked", async () => {
    at({
      ...waiting,
      input: drawingInput(),
      output: three({
        options: [
          option(0),
          option(1, { layout: "plain-card", pictures: [] }),
          option(2),
        ],
      } as never),
    });
    await open();
    await type(words(1), "since then");
    await until(() =>
      expect(
        [...document.querySelectorAll("[data-thumbnail-line]")].map((line) =>
          line.textContent!.toLowerCase(),
        ),
      ).toEqual(["wanted", "since then"]),
    );
    expect(text()).toContain("The picture follows while you type");
    await type(words(1), "since 1932");
    await until(() =>
      expect(text()).toContain("1932 is a number the video does not say."),
    );
    await type(words(1), "WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW");
    await until(() =>
      expect(text()).toContain(
        "is too long to be read at the size of a phone's grid",
      ),
    );
    // It is said, not forbidden.
    expect(inBar("Approve")!.disabled).toBe(false);
  });

  test("words the owner changed before go back to the agent's", async () => {
    const mine = option(1, { words: ["Mine"], firstWords: ["Agent's"] });
    at({
      ...waiting,
      output: three({ options: [option(0), mine, option(2)] } as never),
    });
    await open();
    await click(button("Take the first words back"));
    expect(words().value).toBe("Agent's");
  });

  test("in a phone's grid they stand between the other videos, cut as each platform does", async () => {
    others = [0, 1].map(
      (n) =>
        ({
          ...made,
          id: id(500 + n),
          title: `Other ${n}`,
          step: null,
          steps: [],
          durationMs: 5_000,
          coverAssetId: id(600 + n),
          ...(n === 0 && { thumbnailAssetId: id(700) }),
        }) as VideoSummary,
    );
    at(waiting);
    await open();
    await click(field("cuts"));
    expect(document.querySelectorAll(".thumb-cuts")).toHaveLength(3);
    expect(text()).toContain("Dark: cut in the Instagram feed");
    await click(button("On a phone's grid"));
    expect(document.querySelectorAll(".thumb-cell")).toHaveLength(9);
    await until(() =>
      expect(
        [...document.querySelectorAll(".thumb-cell .poster img")].map((i) =>
          i.getAttribute("src"),
        ),
      ).toEqual([700, 601].map((n) => `https://files.example/${id(n)}`)),
    );
    expect(text()).toContain("Instagram profile");
    await click(button("Feed"));
    expect(document.querySelector(".thumb-phone.feed")).toBeTruthy();
    await click(button("YouTube"));
    expect(text()).toContain("the whole picture (9 to 16)");
    await click(radios()[0]);
    expect(choices().at(-1)).toBe("Approve option 1");
  });

  test("others are asked for with a comment: new ideas, or variants of one", async () => {
    at(waiting);
    await open();
    await press("r");
    await click(inBar("Send"));
    expect(alert()).toBe("Write a few words first.");
    await press("Escape");
    expect(note()).toContain("Your turn");
    await press("r");
    await type(field<HTMLTextAreaElement>("comment"), "Closer to the bird");
    await press("Enter", { metaKey: true });
    await until(() => expect(text()).toContain("Thumbnail v2 is being made"));
    expect(asked.pop()).toEqual([
      of(),
      { action: "others", comment: "Closer to the bird", variantsOf: null },
    ]);
    await cleanup();
    at(waiting);
    await open();
    await press("r");
    await click(button("Variants of option 2"));
    await type(field<HTMLTextAreaElement>("comment"), "Other words");
    await click(inBar("Send"));
    await until(() =>
      expect(asked.pop()![1]).toEqual({
        action: "others",
        comment: "Other words",
        variantsOf: 1,
      }),
    );
  });

  test("what the Studio refuses is said, and rejecting names the milder way", async () => {
    at(waiting);
    api.thumbnail = async () => {
      throw new ApiError(409, "the video is done");
    };
    await open();
    await click(radios()[0]);
    await click(inBar("Approve option 1"));
    await until(() =>
      expect(bar()!.textContent).toContain("the video is done"),
    );
    await click(inBar("Reject"));
    expect(dialog()!.textContent).toContain("make them again instead");
    await click(button("Yes, reject it"));
    await until(() => expect(note()).toContain("You rejected this video"));
  });
});

describe("the other states", () => {
  test("on auto it says which one the agent chose, and why", async () => {
    at({});
    video.modes = { thumbnail: "auto" };
    await open();
    expect(notes()).toEqual([
      "The agent chose option 2It reads at the smallest size.",
    ]);
    expect(document.querySelector(".thumb-tag")!.textContent).toBe(
      "Agent's choice",
    );
    expect(document.querySelector(".details")!.textContent).toContain(
      "It reads at the smallest size.",
    );
    expect(note()).toContain("the film is not");
    await click(radios()[0]);
    expect(note()).toBe("Option 1 is not in use yet.");
    await click(inBar("Use option 1"));
    await until(() =>
      expect(asked).toEqual([[of(), { action: "choose", option: 0 }]]),
    );
    await until(() => expect(selected()).toBe(1));
    expect(notes()).toEqual([]);
    await click(inBar("Open the publish pack"));
    await until(() => expect(location()).toContain("step=publish_pack"));
  });

  test("while it is made; the owner's words show before they are drawn", async () => {
    at(running);
    await open();
    expect(text()).toContain("Making three thumbnails");
    expect(text()).toContain("Choosing three ideas");
    await cleanup();
    const design = (n: number) => {
      return Object.fromEntries(
        Object.entries(option(n)).filter(([key]) => !key.endsWith("AssetId")),
      );
    };
    at({
      ...running,
      input: {
        task: {
          type: "redraw",
          options: [design(0), { ...design(1), words: ["Mine"] }, design(2)],
          tip: { option: 1, reason: "It reads." },
          choice: { option: 1, by: "owner" },
          approve: true,
        },
      },
    });
    await open();
    expect(text()).toContain("Drawing them with your words");
    expect(document.querySelector(".thumb.now")!.textContent).toBe("Mine");
    expect(text()).not.toContain("Choosing three ideas");
  });

  test("failed: why, a retry, or a plain title card", async () => {
    const failure = { reason: "error", detail: "no picture" };
    at({ ...running, status: "failed", failure } as never);
    await open();
    expect(text()).toContain("The thumbnails could not be made");
    expect(text()).toContain("no picture");
    expect(choices()).toEqual(["Use a plain title card", "Retry"]);
    await click(inBar("Use a plain title card"));
    await until(() =>
      expect(notes()[0]).toContain("A plain title card is used"),
    );
    expect(asked.pop()).toEqual([of(), { action: "title_card" }]);
    expect(radios()).toEqual([]);
    // Three can still be asked for, and there is nothing to make variants of.
    await press("r");
    expect(button("Three new ideas")).toBeUndefined();
    await cleanup();
    at({
      ...running,
      status: "failed",
      failure: { reason: "cancelled", detail: "" },
    } as never);
    await open();
    expect(text()).toContain("You stopped the thumbnails");
    await click(inBar("Retry"));
    await until(() => expect(asked).toEqual([[of(), "retry"]]));
  });

  test("an older version: whether it was used, the way back, and using it again", async () => {
    at({}, { comment: "Closer to the bird", status: "approved" });
    await open("?step=thumbnail&v=1");
    expect(notes()[0]).toContain("You are looking at v1");
    expect(notes()[0]).toContain("Option 2 was used until v2 was approved.");
    expect(document.querySelector("[name=words-0]")).toBeNull();
    await click(button("Back to v2"));
    await until(() =>
      expect(notes()).toEqual([
        "Three new optionsYour comment: “Closer to the bird”",
      ]),
    );
    await cleanup();
    at({ ...waiting }, { ...waiting });
    await open("?step=thumbnail&v=1");
    expect(notes()[0]).toContain("None of its options was used.");
    await click(radios()[2]);
    await click(inBar("Use option 3 of v1"));
    await until(() =>
      expect(asked).toEqual([[of(1), { action: "choose", option: 2 }]]),
    );
    await until(() => expect(location()).not.toContain("v=1"));
  });

  test("the script changed: it stays, or it is out of date until the Studio looks again", async () => {
    const changed = (line: string) =>
      video.steps.push(step("script", { version: 2, output: script(line) }));
    at({});
    changed("The army lost. Badly.");
    await open();
    expect(notes()[0]).toContain("The script changed, the thumbnail stays");
    await cleanup();
    at({ status: "stale" });
    changed("The birds won.");
    await open();
    expect(notes()[0]).toContain("no longer fits");
    expect(notes()[0]).toContain("Script v2 no longer says “The army lost.”");
    expect(notes()[0]).toContain("Three new ones are made");
    // The Studio keeps it or makes it again by itself: nothing to press.
    expect(note()).toContain("checked once the earlier steps are approved");
    expect(document.querySelectorAll(".gatebar button")).toHaveLength(0);
    await cleanup();
    at({ status: "stale" });
    await open();
    expect(notes()[0]).toContain("An earlier step changed");
  });

  test("a picture that is not stored any more says so; data of another shape is shown", async () => {
    at(waiting);
    gone = [id(20)];
    await open();
    await until(() => expect(text()).toContain("not stored any more"));
    await cleanup();
    at({ ...waiting, output: { made: "later" } });
    await open();
    expect(document.querySelector(".thumb-stage pre")!.textContent).toContain(
      "later",
    );
  });
});

const row = (title: string) =>
  [...dialog()!.querySelectorAll(".phone-rows button")].find(
    (b) => b.querySelector("b")!.textContent === title,
  );

describe.each([false, true])("a finished video (phone: %s)", (small) => {
  /** Done, planned on YouTube, and maybe posted on Instagram. */
  const finished = (postedAt: string | null) => {
    phone = small;
    at({});
    video.steps.push(step("publish_pack"));
    video = { ...video, status: "done" };
    const post = { videoId: made.id, channelId: owner.id, title: made.title };
    const plannedAt = new Date().toISOString();
    calendar = {
      posts: [
        { ...post, platform: "youtube_shorts", plannedAt, postedAt: null },
        { ...post, platform: "instagram", plannedAt, postedAt },
        // Of another video: it says nothing about this one.
        { ...post, videoId: id(3), platform: "tiktok", postedAt: plannedAt },
      ],
      ready: [],
    } as unknown as Calendar;
  };
  const toThumbnail = async (label: string) => {
    await open("?step=publish_pack");
    const there = () =>
      [...document.querySelectorAll<HTMLElement>(".pack-thumbnail a")].find(
        (a) => a.textContent === label,
      );
    await until(() => expect(there()).toBeTruthy());
    await click(there()!);
    await until(() => expect(radios()).toHaveLength(3));
  };

  test("posted nowhere: another one can be chosen, and only the pack is made again", async () => {
    finished(null);
    await toThumbnail("Change it");
    expect(note()).toContain("the pack updates without another approval");
    expect(note()).toContain("The texts and film stay the same.");
    await click(radios()[2]);
    expect(note()).toContain(
      "Option 3 is not in use yet. With it the pack updates without another approval. The texts and film stay the same.",
    );
    await click(inBar("Use option 3"));
    await until(() =>
      expect(asked).toEqual([[of(), { action: "choose", option: 2 }]]),
    );
  });

  test("posted nowhere: its words can change, and others be asked for", async () => {
    finished(null);
    await open();
    await until(() => expect(words()).toBeTruthy());
    await type(words(1), "since 1932");
    await click(inBar("Use option 2"));
    await until(() =>
      expect(asked.pop()?.[1]).toEqual({
        action: "words",
        option: 1,
        words: ["Wanted", "since 1932"],
        approve: true,
      }),
    );
    await cleanup();
    finished(null);
    await open();
    await until(() => expect(words()).toBeTruthy());
    if (small) {
      await click(inBar("Change…"));
      // The film and what is before it are finished.
      expect(text()).not.toContain("Go back to an earlier step");
      expect(text()).not.toContain("Reject this video");
      await click(row("Make it again"));
    } else await click(inBar("Make it again"));
    await type(field<HTMLTextAreaElement>("comment"), "Closer");
    await click(button("Send"));
    await until(() =>
      expect(asked.pop()?.[1]).toEqual({
        action: "others",
        comment: "Closer",
        variantsOf: null,
      }),
    );
  });

  test("posted: only to look at, and it says why", async () => {
    finished(new Date().toISOString());
    await toThumbnail("See the options");
    await until(() =>
      expect(note()).toBe(
        "Posted on Instagram, so its thumbnail cannot change any more.",
      ),
    );
    expect(choices()).toEqual([]);
    expect(document.querySelector("[name=words-0]")).toBeNull();
  });

  test("its posts cannot be read: the Studio decides, and what it says is shown", async () => {
    finished(null);
    api.calendar = async () => Promise.reject(new ApiError(400, "no"));
    api.thumbnail = async () => {
      throw new ApiError(409, "the video is posted");
    };
    await open();
    await until(() => expect(words()).toBeTruthy());
    await click(radios()[0]);
    await click(inBar("Use option 1"));
    await until(() => expect(bar()!.textContent).toContain("is posted"));
  });
});

describe("on a phone", () => {
  beforeEach(() => {
    phone = true;
  });
  test("the selected one is large; approving it says what is next", async () => {
    at(waiting);
    await open();
    expect(choices()).toEqual(["Change…", "Approve option 2"]);
    await click(radios()[2]);
    expect(document.querySelector(".thumb-one")!.textContent).toContain(
      "3. The worst moment",
    );
    await click(field("cuts"));
    expect(document.querySelectorAll(".thumb-cuts")).toHaveLength(1);
    await click(inBar("Approve option 3"));
    await until(() =>
      expect(dialog()?.textContent).toContain("Option 3 is the thumbnail"),
    );
  });

  test("the rest is behind Change…", async () => {
    at(waiting);
    await open();
    await click(inBar("Change…"));
    await click(row("Change the words"));
    await until(() => expect(document.activeElement).toBe(words()));
    await click(inBar("Change…"));
    await click(row("Go back to an earlier step"));
    expect(dialog()!.textContent).toContain("Choose what to change");
    await click(button("Close"));
    await click(inBar("Change…"));
    await click(row("Reject this video"));
    expect(dialog()!.textContent).toContain("make them again instead");
    await click(button("Cancel"));
    await click(inBar("Change…"));
    await click(row("Make it again"));
    await type(field<HTMLTextAreaElement>("comment"), "Closer");
    await click(button("Send"));
    await until(() =>
      expect(asked).toEqual([
        [of(), { action: "others", comment: "Closer", variantsOf: null }],
      ]),
    );
    await until(() => expect(note()).toContain("Nothing to do now"));
  });

  test("a failure has its two ways on, and the pack its thumbnail", async () => {
    at({
      ...running,
      status: "failed",
      failure: { reason: "error", detail: "no picture" },
    } as never);
    await open();
    expect(bar()!.textContent).toContain("Use a plain title cardRetry");
    await cleanup();
    at({});
    video.steps.push(step("publish_pack", waiting));
    await open("?step=publish_pack");
    await until(() => expect(link("Download JPEG")).toBeTruthy());
    expect(text()).not.toContain("Download the cover");
  });
});

describe("the chosen one elsewhere", () => {
  const image = (selector: string) =>
    document.querySelector(`${selector} img`)?.getAttribute("src");

  test("TikTok shows a frame of the film where the Studio posts it; by hand the owner adds it", async () => {
    at({});
    const posts = { ...PACK.posts, tiktok: { caption: "A thousand emus." } };
    video.steps.push(
      step("publish_pack", { ...waiting, output: { ...PACK, posts } }),
    );
    const none = await lab.api.accounts(made.channelId);
    for (const [accounts, says] of [
      [[], "Add it by hand when you post."],
      [[{ platform: "tiktok" }], "TikTok shows a frame of the film."],
    ] as const) {
      api.accounts = async () =>
        ({
          ...none,
          available: true,
          platforms: ["instagram", "tiktok"],
          accounts,
        }) as unknown as ChannelAccounts;
      await open("?step=publish_pack");
      await until(() =>
        expect(
          document.querySelector(".pack-thumbnail dl")?.textContent,
        ).toContain(`TikTok${says}`),
      );
      await cleanup();
    }
  });

  test("the pack shows it, and gives it as JPEG and PNG", async () => {
    at({});
    video.steps.push(step("publish_pack", waiting));
    await open("?step=publish_pack");
    await until(() =>
      expect(image(".pack-thumbnail")).toBe(`https://files.example/${id(21)}`),
    );
    expect(link("Download JPEG")!.href).toContain(
      `${id(21)}?as=the-war-lost-to-birds-thumbnail.jpg`,
    );
    expect(link("Download PNG")!.href).toContain(`${id(11)}?as=`);
    expect(document.querySelector(".pack .cover")).toBeNull();
    expect(link("Change it")!.search).toBe("?step=thumbnail");
    await cleanup();
    gone = [id(11), id(21)];
    await open("?step=publish_pack");
    await until(() =>
      expect(text()).toContain("the thumbnail. The texts are still here."),
    );
    expect(text()).toContain("The PNG is not stored any more.");
    await cleanup();
    // With a plain title card, and for a video from before: the cover, as ever.
    for (const output of [{ type: "title_card" }, null]) {
      at(...(output ? [{ output }] : []));
      video.steps.push(step("publish_pack", waiting));
      if (!output) Object.assign(video, { noThumbnailStep: true });
      await open("?step=publish_pack");
      await until(() => expect(image(".pack .still")).toContain(id(1)));
      expect(document.querySelector(".pack-thumbnail")).toBeNull();
      const steps = [...document.querySelectorAll(".step b")].map(
        (b) => b.textContent,
      );
      // The Studio says that it was past its film: it misses no step.
      expect(steps.includes("Thumbnail")).toBe(output !== null);
      await cleanup();
    }
  });

  test("the Videos list and the calendar show it; the others look as before", async () => {
    const entry = { videoId: made.id, channelId: owner.id, title: "With one" };
    others = [
      { ...made, thumbnailAssetId: id(21) },
      { ...made, id: id(3), title: "Without" },
    ].map((v) => ({
      ...v,
      step: null,
      steps: [],
      durationMs: null,
      coverAssetId: null,
    })) as VideoSummary[];
    await render(api, "/videos");
    await until(() =>
      expect(document.querySelectorAll(".poster img")).toHaveLength(1),
    );
    expect(image(".poster")).toContain(id(21));
    await cleanup();
    const soon = new Date(Date.now() + 60_000).toISOString();
    const post = {
      ...entry,
      platform: "instagram",
      plannedAt: soon,
      postedAt: null,
      link: null,
      state: "hand",
      approvedAt: null,
      obstacle: null,
    };
    const waits = { ...entry, reason: "no_account", platforms: ["instagram"] };
    calendar = {
      free: [],
      posts: [
        { ...post, thumbnailAssetId: id(22) },
        { ...post, videoId: id(3), title: "Without" },
      ],
      ready: [
        { ...waits, videoId: id(4), thumbnailAssetId: id(23) },
        { ...waits, videoId: id(5), title: "Without" },
      ],
    } as unknown as Calendar;
    for (const on of [false, true]) {
      phone = on;
      await render(api, "/calendar");
      await until(() => {
        expect(document.querySelectorAll(".post-card img")).toHaveLength(1);
        expect(image(".post-card")).toContain(id(22));
        expect(image("li .poster")).toContain(id(23));
      });
      await cleanup();
    }
  });

  test("the help and the keys know the step", async () => {
    await render(api, "/help");
    await until(() => expect(text()).toContain("Three images to choose from"));
    expect(text()).toContain("Choose a thumbnail");
  });
});
