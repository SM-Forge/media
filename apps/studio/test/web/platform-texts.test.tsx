// @vitest-environment jsdom
import type {
  ChannelAccounts,
  PackTextsAction,
  Posts,
  Step,
  VideoDetail,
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
import { PHONE } from "../../src/web/phone.js";
import { startLab } from "../helpers/lab.js";
import {
  alert,
  button,
  cleanup,
  click,
  field,
  link,
  render,
  text,
  type,
  until,
} from "./harness.js";

// V13-3 (FR-PP-2, FR-PO-11, FR-UI-12): what each platform gets. The Studio is
// a real one; the tests say what the video and its accounts are.

const FILE = "6f1c1b7e-0000-4000-8000-0000000000a1";
const ZIP = "6f1c1b7e-0000-4000-8000-0000000000a2";
let lab: Awaited<ReturnType<typeof startLab>>;
let api: StudioApi;
let video: VideoDetail;
let accounts: ChannelAccounts;
let asked: [string, PackTextsAction][];
let posted: string[];
let n = 0;

const step = (kind: Step["kind"], version: number, over: object): Step => ({
  ...video.steps[0]!,
  id: `6f1c1b7e-0000-4000-8000-${String((n += 1)).padStart(12, "0")}`,
  kind,
  version,
  status: "approved",
  ...over,
});
const pack = (version: number, posts: Partial<Posts>, over: object = {}) =>
  step("publish_pack", version, {
    output: {
      coverTitle: "Stop typing git twice",
      posts: {
        instagram: { caption: "Three aliases." },
        tiktok: null,
        youtube_shorts: { title: "Git aliases", description: "Type less." },
        ...posts,
      },
      hashtags: ["#git", "#code", "#dev"],
      ctaKeyword: null,
      coverAssetId: FILE,
      zipAssetId: ZIP,
    },
    ...over,
  });
const film = (durationMs: number) =>
  step("final", 1, {
    output: {
      videoAssetId: FILE,
      durationMs,
      integratedLufs: -14,
      truePeakDb: -1.4,
    },
  });
const account = (
  platform: ChannelAccounts["accounts"][number]["platform"],
  state: ChannelAccounts["accounts"][number]["state"] = "connected",
) => ({
  platform,
  state,
  name: "Terminal Tips",
  endsAt: null,
  checkedAt: "2026-12-27T10:00:00.000Z",
  connectedAt: "2026-12-27T10:00:00.000Z",
  pictureAssetId: null,
  planned: 0,
  left: [],
});

beforeAll(async () => {
  lab = await startLab();
});
afterAll(() => lab.stop());
beforeEach(async () => {
  const channel = await lab.api.createChannel({
    ...NEW_CHANNEL,
    slug: `texts-${(n += 1)}`,
    name: "Texts",
    ctaKeyword: "GATE",
    platforms: ["instagram", "facebook", "youtube_shorts"],
  });
  const { id } = await lab.api.createVideo({
    channelId: channel.id,
    title: "Git aliases",
    topic: { type: "text", text: "git aliases" },
  });
  video = { ...(await lab.api.video(id)), status: "done" };
  const [topic] = video.steps;
  video.steps = [topic!, film(80_000), pack(1, {})];
  accounts = {
    available: true,
    kind: "real",
    on: ["instagram", "facebook", "youtube_shorts"],
    aiLabel: true,
    platforms: ["instagram", "facebook", "youtube_shorts"],
    accounts: [
      account("instagram"),
      account("facebook"),
      account("youtube_shorts"),
    ],
  };
  asked = [];
  posted = [];
  api = {
    ...lab.api,
    video: async () => structuredClone(video),
    accounts: async () => accounts,
    assetUrl: async (file) => `https://files.example/${file}`,
    calendar: async () => ({
      ready: [],
      free: [],
      posts: posted.map((platform) => ({
        videoId: video.id,
        channelId: video.channelId,
        title: video.title,
        thumbnailAssetId: null,
        platform: platform as "instagram",
        plannedAt: "2026-12-27T10:00:00.000Z",
        postedAt: "2026-12-27T10:01:00.000Z",
        link: null,
        state: "hand" as const,
        approvedAt: null,
        obstacle: null,
        problem: null,
        stuck: false,
        left: null,
      })),
    }),
    // As the Studio does: a saved text is a new version of the pack.
    packTexts: async (stepId, action) => {
      asked.push([stepId, action]);
      if (action.action === "save") {
        const last = video.steps.at(-1)!;
        const { posts } = last.output as { posts: Posts };
        video.steps.push(
          pack(last.version + 1, { ...posts, ...(action.posts as Posts) }),
        );
      }
      return structuredClone(video);
    },
  };
});
afterEach(async () => {
  await cleanup();
  vi.unstubAllGlobals();
});

const open = async () => {
  await render(api, `/videos/${video.id}?step=publish_pack`);
  await until(() => expect(card("Instagram")).toBeTruthy());
  await until(() =>
    expect(card("Instagram").textContent).not.toContain("You post it"),
  );
};
const card = (name: string) =>
  document.querySelector(`.pack-platform[aria-label="${name}"]`)!;
const area = (name: string) => field<HTMLTextAreaElement>(name);
const phone = () =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === PHONE,
    addEventListener() {},
    removeEventListener() {},
  }));

test("a pack from before has no Facebook text: the owner has it made, or writes it", async () => {
  await open();
  expect(card("Instagram").textContent).toContain("Ready");
  expect(card("Facebook").textContent).toContain("Not ready");
  expect(card("Facebook").textContent).toContain(
    "There is no text for Facebook yet.",
  );
  expect(link("Download the pack")).toBeTruthy();
  await click(button("Have the Facebook text made"));
  expect(asked.at(-1)![1]).toEqual({ action: "write", platform: "facebook" });

  await click(button("Write the Facebook text yourself"));
  await until(() => expect(document.activeElement).toBe(area("facebook-text")));
  // Nothing to save yet: the field is where the owner goes.
  await click(button("Save the Facebook text"));
  expect(asked).toHaveLength(1);
  await type(area("facebook-text"), "A note for the Page.");
  expect(card("Facebook").textContent).toContain("20 characters");
  await click(button("Save the Facebook text"));
  expect(asked.at(-1)![1]).toEqual({
    action: "save",
    posts: { facebook: { text: "A note for the Page." } },
  });
  await until(() => expect(card("Facebook").textContent).toContain("Ready"));
  expect(document.activeElement).toBe(area("facebook-text"));
  expect(button("Save the Facebook text")).toBeFalsy();
  // The zip is from before: it can be made again.
  await until(() =>
    expect(text()).toContain("The zip has the texts from before your change."),
  );
  await click(button("Make the zip again"));
  expect(asked.at(-1)![1]).toEqual({ action: "zip" });
});

test("a text too long says by how much, goes to the field and is not sent; the others keep what was typed", async () => {
  video.steps = [
    ...video.steps.slice(0, 2),
    pack(1, { facebook: { text: "A note." } }),
  ];
  await open();
  await type(area("facebook-text"), "Half a thought");
  await type(area("youtube_shorts-title"), "x".repeat(103));
  expect(alert()).toContain("The title is 3 characters too long.");
  expect(card("YouTube Shorts").textContent).toContain("Not ready");
  expect(area("youtube_shorts-title").getAttribute("aria-invalid")).toBe(
    "true",
  );
  await click(button("Edit the YouTube Shorts title"));
  expect(document.activeElement).toBe(area("youtube_shorts-title"));
  await click(button("Save the YouTube Shorts text"));
  expect(asked).toEqual([]);
  await type(area("youtube_shorts-title"), "a < b");
  expect(alert()).toContain(
    "The title has < or >, which YouTube Shorts refuses.",
  );
  await type(area("youtube_shorts-title"), "Git, faster");
  await click(button("Save the YouTube Shorts text"));
  await until(() =>
    expect(area("youtube_shorts-title").value).toBe("Git, faster"),
  );
  // The page of the new version still has the other card's words.
  expect(area("facebook-text").value).toBe("Half a thought");
  await click(button("Undo the change of the Facebook text"));
  expect(area("facebook-text").value).toBe("A note.");
});

describe("what stops a platform is said before the hour, with the way to its fix", () => {
  test.each([
    ["off", "No Facebook account is connected.", "Connect it: Facebook"],
    ["sign_in", "Facebook wants you to sign in again.", "Sign in: Facebook"],
    [
      "refused",
      "Facebook refuses posts from this account.",
      "See why: Facebook",
    ],
  ] as const)("the account: %s", async (state, says, fix) => {
    video.steps = [
      ...video.steps.slice(0, 2),
      pack(1, { facebook: { text: "A note." } }),
    ];
    accounts.accounts = [
      account("instagram"),
      account("youtube_shorts"),
      ...(state === "off" ? [] : [account("facebook", state)]),
    ];
    await open();
    expect(card("Facebook").textContent).toContain(says);
    expect(
      document.querySelector(`a[aria-label="${fix}"]`)!.getAttribute("href"),
    ).toContain("tab=accounts");
    expect(card("YouTube Shorts").textContent).toContain("Ready");
  });

  test("a broken film goes to none of them", async () => {
    const final = film(40_000);
    video.steps = [
      video.steps[0]!,
      {
        ...final,
        output: {
          ...(final.output as object),
          broken: [{ what: "silent", atMs: 0 }],
        },
      },
      pack(1, { facebook: { text: "A note." } }),
    ];
    await open();
    for (const name of ["Facebook", "Instagram"]) {
      expect(card(name).textContent).toContain("Left out");
      expect(card(name).textContent).toContain(
        "The film is broken, so it goes nowhere. Make the final again.",
      );
    }
  });

  test("a film over 90 seconds leaves out Facebook alone", async () => {
    video.steps = [
      video.steps[0]!,
      film(94_000),
      pack(1, { facebook: { text: "A note." } }),
    ];
    await open();
    expect(card("Facebook").textContent).toContain("Left out");
    expect(card("Facebook").textContent).toContain(
      "The film is 1:34 long. Facebook takes 1:30 at most, so it is left out there.",
    );
    expect(card("Instagram").textContent).toContain("Ready");
  });

  test("where no account can be connected the owner posts by hand, and misses none", async () => {
    accounts = {
      available: false,
      kind: null,
      on: [],
      aiLabel: true,
      platforms: ["instagram", "facebook", "youtube_shorts"],
      accounts: [],
    };
    await render(api, `/videos/${video.id}?step=publish_pack`);
    await until(() => expect(card("Instagram")).toBeTruthy());
    expect(card("Instagram").textContent).toContain("You post it");
    expect(text()).not.toContain("is connected");
  });
});

test("online: a change does not change the post, and the page says so", async () => {
  posted = ["instagram"];
  await open();
  await until(() => expect(card("Instagram").textContent).toContain("Posted"));
  expect(card("Instagram").textContent).toContain(
    "Online. A change here does not change the post.",
  );
  expect(area("instagram-caption").readOnly).toBe(false);
});

test("a refusal of the Studio is shown, and an older version only read", async () => {
  api.packTexts = async () => {
    throw new ApiError(409, "This video is already on its way to Instagram.");
  };
  await open();
  await type(area("instagram-caption"), "Other words");
  await click(button("Save the Instagram text"));
  await until(() => expect(alert()).toContain("already on its way"));
  expect(area("instagram-caption").value).toBe("Other words");
  await cleanup();
  video.steps.push(pack(2, {}));
  await render(api, `/videos/${video.id}?step=publish_pack&v=1`);
  await until(() => expect(area("instagram-caption")).toBeTruthy());
  expect(area("instagram-caption").readOnly).toBe(true);
  expect(area("instagram-caption").value).toBe("Three aliases.");
  expect(button("Have the Facebook text made")).toBeFalsy();
});

test("a platform that is not on the channel's list has no card, unless something was posted there (FR-PO-12)", async () => {
  video.steps = [
    ...video.steps.slice(0, 2),
    pack(1, { facebook: { text: "A note." } }),
  ];
  accounts.platforms = ["instagram"];
  await open();
  expect(card("Facebook")).toBeNull();
  expect(card("YouTube Shorts")).toBeNull();
  await cleanup();
  posted = ["facebook"];
  await open();
  await until(() => expect(card("Facebook").textContent).toContain("Posted"));
  expect(card("YouTube Shorts")).toBeNull();
});

test("on a phone the same cards, and TikTok stays by hand", async () => {
  phone();
  video.steps = [
    ...video.steps.slice(0, 2),
    pack(1, { tiktok: { caption: "Short." } }),
  ];
  accounts.platforms.push("tiktok");
  await open();
  expect(document.querySelector(".phone-pack")).toBeTruthy();
  expect(
    [...document.querySelectorAll(".pack-platform h4")].map(
      (h) => h.textContent,
    ),
  ).toEqual(["Instagram", "Facebook", "YouTube Shorts", "TikTok"]);
  expect(card("TikTok").textContent).toContain("You post it");
  await type(area("tiktok-caption"), "x".repeat(2200));
  expect(alert()).toContain("The caption is 17 characters too long.");
  expect(text()).toContain(
    "Every post of the Studio says that it is made with AI.",
  );
  expect(text()).toContain(
    "The Studio posts it on Instagram and YouTube Shorts, and you post it on TikTok, with the texts below.",
  );
});

describe("who posts it, with TikTok in each state (FR-PO-1, FR-PO-3)", () => {
  beforeEach(() => {
    accounts.platforms = ["instagram", "tiktok"];
    video.steps = [
      ...video.steps.slice(0, 2),
      pack(1, { tiktok: { caption: "Short." } }),
    ];
  });
  const files = () => document.querySelector(".pack")!.textContent;

  test("connected: the Studio posts both", async () => {
    accounts.on.push("tiktok");
    accounts.accounts.push(account("tiktok"));
    await open();
    await until(() =>
      expect(files()).toContain("The Studio posts it (plan it"),
    );
    expect(card("TikTok").textContent).toContain("Ready");
    expect(text()).not.toContain("You post it");
  });
  test("a post that was the owner's before the account stays theirs", async () => {
    accounts.on.push("tiktok");
    accounts.accounts.push(account("tiktok"));
    posted = ["tiktok"];
    await open();
    await until(() => expect(files()).toContain("and you post it on TikTok"));
  });
  test("no account at all: by hand, as before", async () => {
    accounts.available = false;
    accounts.accounts = [];
    await render(api, `/videos/${video.id}?step=publish_pack`);
    await until(() => expect(files()).toContain("You post it yourself (plan"));
    expect(card("TikTok").textContent).toContain("You post it");
  });
  test.each([
    ["sign_in", "Buffer refused the key for TikTok."],
    ["refused", "Buffer cannot reach the TikTok account."],
  ] as const)("the account is lost: %s", async (state, says) => {
    accounts.on.push("tiktok");
    accounts.accounts.push(account("tiktok", state));
    await open();
    await until(() => expect(card("TikTok").textContent).toContain(says));
    expect(card("TikTok").textContent).toContain("Not ready");
    expect(
      card("TikTok").querySelector('a[aria-label="See the accounts: TikTok"]'),
    ).toBeTruthy();
  });
});

test("FR-PO-11: a connected TikTok checks the film as well as the caption", async () => {
  accounts.kind = "simulated";
  accounts.platforms.push("tiktok");
  accounts.on.push("tiktok");
  accounts.accounts.push(account("tiktok"));
  video.steps = [
    video.steps[0]!,
    film(601_000),
    pack(1, { tiktok: { caption: "Short." } }),
  ];
  await open();
  await until(() => expect(card("TikTok").textContent).toContain("Left out"));
  expect(card("TikTok").textContent).not.toContain("You post it");
});
