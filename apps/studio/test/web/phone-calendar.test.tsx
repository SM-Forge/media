// @vitest-environment jsdom
import {
  DEFAULT_SETTINGS,
  type Calendar,
  type CalendarPost,
  type ChannelSummary,
  type Step,
  type VideoDetail,
} from "@media/schema";
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createApi, type StudioApi } from "../../src/web/api.js";
import { addDays, dayOf, shortDay } from "../../src/web/calendar-week.js";
import { PHONE } from "../../src/web/phone.js";
import { channelInput } from "../helpers/fixtures.js";
import {
  button,
  cleanup,
  click,
  dialog,
  link,
  location,
  render,
  text,
  type,
  until,
} from "./harness.js";

// FR-UI-12 and FR-CA-1 to FR-CA-3, through the calendar route and a fake API.
const brand = channelInput();
const channel: ChannelSummary = {
  id: "channel",
  slug: brand.slug,
  name: brand.name,
  language: brand.language,
  platforms: ["instagram", "tiktok", "youtube_shorts"],
  palette: brand.brandKit.palette,
  ctaKeyword: brand.ctaKeyword,
  agentOrder: brand.agentOrder,
  archivedAt: null,
  deletingAt: null,
  voiceVersionId: null,
  styleToReview: false,
  sample: false,
};
const ready = {
  videoId: "ready",
  channelId: channel.id,
  title: "Keep your changes",
};
const due = { videoId: "due", channelId: channel.id, title: "Move a commit" };
const after = (days: number, hour = "18:30") =>
  new Date(`${dayOf(addDays(new Date(), days))}T${hour}`).toISOString();
const postOf = (
  { videoId, channelId, title }: typeof ready,
  platform: CalendarPost["platform"],
  plannedAt: string,
): CalendarPost => ({
  videoId,
  channelId,
  title,
  thumbnailAssetId: null,
  platform,
  plannedAt,
  postedAt: null,
  link: null,
  state: "hand",
  approvedAt: null,
  obstacle: null,
  problem: null,
  stuck: false,
  left: null,
});

function detail(id: string): VideoDetail {
  const title = id === due.videoId ? due.title : ready.title;
  const approved: Omit<Step, "id" | "kind" | "output"> = {
    videoId: id,
    version: 1,
    status: "approved",
    input: {},
    comment: null,
    rationale: null,
    stale: false,
    failure: null,
    createdAt: after(-1),
  };
  return {
    id,
    channelId: channel.id,
    title,
    topic: { type: "text", text: title },
    status: "done",
    createdAt: after(-1),
    startAt: null,
    startedAt: null,
    modes: {},
    voice: null,
    comments: [],
    steps: [
      {
        ...approved,
        id: "film",
        kind: "final",
        output: {
          videoAssetId: "aaaaaaaa-0000-4000-8000-000000000001",
          durationMs: 40_000,
          integratedLufs: -14,
          truePeakDb: -1.5,
        },
      },
      {
        ...approved,
        id: "pack",
        kind: "publish_pack",
        output: {
          coverTitle: title,
          coverAssetId: "aaaaaaaa-0000-4000-8000-000000000002",
          zipAssetId: "aaaaaaaa-0000-4000-8000-000000000003",
          ctaKeyword: "GIT",
          hashtags: ["#git", "#devtips", "#terminal"],
          posts: {
            instagram: { caption: "Keep your work. Comment GIT." },
            youtube_shorts: {
              title: "Keep your work",
              description: "Comment GIT.",
            },
            tiktok: null,
          },
        },
      },
    ],
  };
}

function fixture(initial: CalendarPost[] = []) {
  let posts = initial;
  const api = {
    ...createApi("", () =>
      Promise.reject(new Error("No network in this test")),
    ),
    channels: async () => [channel],
    settings: async () => DEFAULT_SETTINGS,
    posting: async () => ({
      stopped: false,
      channels: [],
      stuck: [],
      silent: null,
      away: null,
    }),
    video: async (id) => detail(id),
    assetUrl: async (_id, name) => `https://files.example/${name}`,
    calendar: async (): Promise<Calendar> => ({
      posts: [...posts].sort((a, b) => a.plannedAt.localeCompare(b.plannedAt)),
      free: [],
      ready: [
        {
          ...ready,
          thumbnailAssetId: null,
          reason: "no_account" as const,
          obstacle: null,
          platforms: channel.platforms,
        },
      ].filter((video) => !posts.some((p) => p.videoId === video.videoId)),
    }),
    planPosts: vi.fn<StudioApi["planPosts"]>(
      async (id, { plannedAt, platforms }) => {
        posts = posts.filter(
          (p) => p.videoId !== id || !platforms.includes(p.platform),
        );
        if (plannedAt)
          posts.push(
            ...platforms.map((platform) => postOf(ready, platform, plannedAt)),
          );
        return posts.filter((p) => p.videoId === id);
      },
    ),
    updatePost: vi.fn<StudioApi["updatePost"]>(async (id, platform, update) => {
      posts = posts.map((p) =>
        p.videoId === id && p.platform === platform
          ? {
              ...p,
              postedAt:
                update.posted === undefined
                  ? p.postedAt
                  : update.posted
                    ? new Date().toISOString()
                    : null,
              link: update.link === undefined ? p.link : update.link,
            }
          : p,
      );
      return posts.filter((p) => p.videoId === id);
    }),
  } satisfies StudioApi;
  return api;
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === PHONE,
    addEventListener() {},
    removeEventListener() {},
  }));
});
afterEach(async () => {
  await cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const sheetTitle = () => dialog()?.querySelector("h2")?.textContent;
const input = (selector: string) =>
  dialog()!.querySelector<HTMLInputElement>(selector)!;
const postCard = (title: string) =>
  [...document.querySelectorAll(".post-card")].find((post) =>
    post.textContent?.includes(title),
  );

test("the phone lists finished videos above days and shows the previous seven on request", async () => {
  const api = fixture([postOf(due, "instagram", after(-1))]);
  const { container } = await render(api, "/calendar");
  await until(() => expect(button(`Plan ${ready.title}`)).toBeTruthy());
  const free = container.querySelector(".phone-cal-ready")!;
  const days = container.querySelector(".phone-cal-days")!;
  expect(free.compareDocumentPosition(days)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(days.querySelectorAll(".phone-cal-day")).toHaveLength(14);
  expect(container.querySelector(".week")).toBeNull();
  expect(postCard(due.title)).toBeUndefined();
  await click(button("The last 7 days"));
  expect(days.querySelectorAll(".phone-cal-day")).toHaveLength(21);
  expect(postCard(due.title)?.getAttribute("draggable")).toBe("false");
  await click(button("Hide the last 7 days"));
  expect(postCard(due.title)).toBeUndefined();

  const tomorrow = new Date(after(1));
  await click(button(`Plan a video on ${shortDay(tomorrow)}`));
  expect(sheetTitle()).toBe(`Plan on ${shortDay(tomorrow)}`);
  await click(button(ready.title));
  await until(() => expect(sheetTitle()).toBe("Plan this video"));
  expect(input('[type="date"]').value).toBe(dayOf(tomorrow));
  await click(button("Close"));
  await until(() => expect(dialog()).toBeNull());
  expect(api.planPosts).not.toHaveBeenCalled();
});

test("a planning deep link supports choosing platforms, moving, removing and undoing", async () => {
  const api = fixture();
  await render(api, `/calendar?video=${ready.videoId}`);
  await until(() => expect(sheetTitle()).toBe("Plan this video"));
  expect(dialog()?.textContent).toContain(ready.title);

  const platforms = dialog()!.querySelectorAll('input[type="checkbox"]');
  for (const platform of platforms) await click(platform);
  expect(button("Plan it")?.disabled).toBe(true);
  await click(platforms[0]);
  await type(input('[type="date"]'), dayOf(new Date(after(-1))));
  expect(button("Plan it")?.disabled).toBe(true);
  expect(dialog()?.textContent).toContain("This hour has passed");
  const tomorrow = new Date(after(1));
  await click(button(shortDay(tomorrow)));
  await click(button("20:00"));
  await click(button("Plan it"));
  await until(() => {
    expect(dialog()).toBeNull();
    expect(postCard(ready.title)?.textContent).toContain("20:00");
  });
  const first = { platforms: ["instagram"], plannedAt: after(1, "20:00") };
  expect(api.planPosts).toHaveBeenLastCalledWith(ready.videoId, first);
  expect(location()).toBe("/calendar");

  await click(postCard(ready.title));
  await until(() => expect(sheetTitle()).toBe("Post"));
  await click(button("Move"));
  expect(sheetTitle()).toBe("Move this post");
  expect(button("Move it")?.disabled).toBe(true);
  await click(button("Close"));
  expect(sheetTitle()).toBe("Post");
  await click(button("Move"));
  await type(input('[type="date"]'), dayOf(new Date(after(30))));
  await type(input('[type="time"]'), "09:15");
  await click(button("Move it"));
  await until(() => {
    expect(dialog()).toBeNull();
    expect(postCard(ready.title)?.textContent).toContain("09:15");
  });
  const moved = { ...first, plannedAt: after(30, "09:15") };
  expect(api.planPosts).toHaveBeenLastCalledWith(ready.videoId, moved);

  await click(postCard(ready.title));
  await until(() => expect(button("Remove from the calendar")).toBeTruthy());
  await click(button("Remove from the calendar"));
  await until(() => {
    expect(dialog()).toBeNull();
    expect(button(`Plan ${ready.title}`)).toBeTruthy();
  });
  expect(api.planPosts).toHaveBeenLastCalledWith(ready.videoId, {
    ...moved,
    plannedAt: null,
  });
  await click(
    [...document.querySelectorAll("button")]
      .filter((b) => b.textContent === "Undo")
      .at(-1),
  );
  await until(() => expect(postCard(ready.title)).toBeTruthy());
  expect(api.planPosts).toHaveBeenLastCalledWith(ready.videoId, moved);
  await click(button("Go to today"));
  await until(() => expect(postCard(ready.title)).toBeUndefined());
});

test("a due post has downloads, HTTP copy, platform ticks and links", async () => {
  const at = after(-9);
  const api = fixture([
    postOf(due, "instagram", at),
    postOf(due, "youtube_shorts", at),
  ]);
  const copied: string[] = [];
  expect(navigator.clipboard).toBeUndefined();
  Object.defineProperty(document, "execCommand", {
    configurable: true,
    value: (command: string) => {
      expect(command).toBe("copy");
      copied.push((document.activeElement as HTMLTextAreaElement).value);
      return true;
    },
  });
  try {
    await render(api, "/calendar");
    await until(() => expect(button("Start")).toBeTruthy());
    await click(button("Start"));
    await until(() =>
      expect(link("Video")?.href).toBe(
        "https://files.example/move-a-commit-final.mp4",
      ),
    );
    expect(link("Cover")?.href).toBe(
      "https://files.example/move-a-commit-cover.png",
    );
    for (const label of [
      "Instagram caption",
      "YouTube Shorts title",
      "YouTube Shorts description",
    ]) {
      await click(button(`Copy the ${label}`));
      expect(button(`Copy the ${label}`)?.textContent).toBe("Copied");
    }
    expect(copied).toEqual([
      "Keep your work. Comment GIT.\n\n#git #devtips #terminal",
      "Keep your work",
      "Comment GIT.\n\n#git #devtips #terminal",
    ]);

    await click(input('[aria-label="Posted on Instagram"]'));
    await until(() => expect(dialog()?.textContent).toContain("1 of 2 posted"));
    await type(
      input('[aria-label="Link of the Instagram post"]'),
      "https://example.com/post",
    );
    await click(button("Save"));
    await until(() =>
      expect(
        dialog()?.querySelector('a[aria-label="Open the Instagram post"]'),
      ).toBeTruthy(),
    );
    expect(api.updatePost).toHaveBeenLastCalledWith(due.videoId, "instagram", {
      link: "https://example.com/post",
    });
    await click(input('[aria-label="Posted on YouTube Shorts"]'));
    await until(() => {
      expect(dialog()?.querySelector(".status")?.textContent).toBe("Posted");
      expect(button("Move")).toBeUndefined();
      expect(button("Remove from the calendar")).toBeUndefined();
    });
    await act(async () =>
      dialog()!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    await until(() => expect(dialog()).toBeNull());
    expect(text()).not.toContain("ready to post");
  } finally {
    Reflect.deleteProperty(document, "execCommand");
  }
});
