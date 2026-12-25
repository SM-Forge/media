// @vitest-environment jsdom
import {
  generateLook,
  safeZoneFor,
  type AvatarLook,
  type CaptionWord,
  type Storyboard,
} from "@media/schema";
import { Player, Thumbnail } from "@remotion/player";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import { PRESENTER_CAPTION_BOTTOM, PRESENTER_LAYOUT } from "../src/layout.js";
import { CAPTION_CLEARANCE } from "../src/scenes/avatar-talk.js";
import {
  CAPTION_MAX_PX,
  CAPTION_MIN_PX,
  captionAt,
  captionFontSize,
  DEFAULT_BRAND_KIT,
  StoryboardVideo,
  storyboardFrames,
  type StoryboardVideoProps,
} from "../src/index.js";

// V1-19: a Storyboard plays as one video: scenes in sequence, the take, and
// word-by-word captions in the safe zone (PRD FR-RD-1, FR-RD-3; TRD §8).

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const word = (text: string, startMs: number, endMs: number): CaptionWord => ({
  text,
  startMs,
  endMs,
  highlight: false,
});
const WORDS = [
  word("Three", 0, 300),
  word("aliases,", 300, 900),
  word("one", 900, 1100),
  word("minute,", 1100, 1500),
  word("less", 1500, 1800),
  word("typing.", 1800, 2500),
];
const storyboard = (style = "pop"): Storyboard => ({
  schemaVersion: 1,
  channelId: "6f1c1b7e-0000-4000-8000-0000000000c1",
  language: "en",
  width: 1080,
  height: 1920,
  fps: 30,
  audio: { assetId: "6f1c1b7e-0000-4000-8000-0000000000a1", durationMs: 4000 },
  captions: { style, words: WORDS },
  scenes: [
    {
      id: "s1",
      scene: "title-card@1",
      startMs: 0,
      endMs: 2000,
      props: { title: "Git aliases", subtitle: null },
    },
    {
      id: "s2",
      scene: "kinetic-text@1",
      startMs: 2000,
      endMs: 4000,
      props: { words: "Type less", emphasis: null },
    },
  ],
});

let container: HTMLDivElement | undefined;
afterEach(() => {
  container?.remove();
  vi.unstubAllEnvs();
});

async function frame(
  sb: Storyboard,
  at: number,
  avatar?: AvatarLook,
  presenter = false,
): Promise<HTMLElement> {
  container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <Thumbnail
        component={StoryboardVideo}
        compositionWidth={1080}
        compositionHeight={1920}
        durationInFrames={storyboardFrames(sb)}
        fps={30}
        frameToDisplay={at}
        inputProps={{
          storyboard: sb,
          brandKit: DEFAULT_BRAND_KIT,
          audioSrc: null,
          zone: safeZoneFor(["instagram", "tiktok"]),
          avatar,
          presenter,
        }}
      />,
    );
  });
  return container;
}
const current = (el: HTMLElement) =>
  el.querySelector('[aria-current="true"]')?.textContent;

describe("the storyboard video", () => {
  test("lasts as long as the take", () => {
    expect(storyboardFrames(storyboard())).toBe(120);
  });
  test("plays each scene in turn, with the spoken word highlighted", async () => {
    const first = await frame(storyboard(), 10); // 333 ms: "aliases,"
    expect(first.textContent).toContain("Git aliases");
    expect(current(first)).toBe("aliases,");
    expect(first.textContent).toContain("Threealiases,one");
    const second = await frame(storyboard(), 75); // 2500 ms: after "typing."
    expect(second.textContent).toContain("Type");
    expect(second.textContent).not.toContain("Git aliases");
    // Between words the last group stays, with no word highlighted.
    expect(second.textContent).toContain("minute,lesstyping.");
    expect(current(second)).toBeUndefined();
  });
  test("captions sit inside the safe zone; calm shows more words", async () => {
    const el = await frame(storyboard("calm"), 10);
    const zone = el.querySelector<HTMLElement>("[data-caption-zone]")!;
    expect(zone.style.padding).toBe("260px 150px 420px 90px");
    expect(el.textContent).toContain("Threealiases,oneminute,less");
  });
});

describe("the sound effects (FR-SD-3, V12-31)", () => {
  const sound = (n: number, startMs: number) => ({
    assetId: `6f1c1b7e-0000-4000-8000-0000000000e${n}`,
    url: `http://storage/sound-${n}`,
    startMs,
    durationMs: 500,
    gainDb: -8,
  });
  /** The files the browser has at a frame: sounds need the real player. */
  async function playing(
    at: number,
    sounds?: StoryboardVideoProps["sounds"],
  ): Promise<string[]> {
    container = document.createElement("div");
    document.body.append(container);
    // Remotion lists its media for its own tests, which a player has no place for.
    vi.stubEnv("NODE_ENV", "development");
    await act(async () => {
      createRoot(container!).render(
        <Player
          component={StoryboardVideo}
          compositionWidth={1080}
          compositionHeight={1920}
          durationInFrames={storyboardFrames(storyboard())}
          fps={30}
          initialFrame={at}
          numberOfSharedAudioTags={0}
          acknowledgeRemotionLicense
          inputProps={{
            storyboard: storyboard(),
            brandKit: DEFAULT_BRAND_KIT,
            audioSrc: null,
            zone: safeZoneFor(["instagram", "tiktok"]),
            ...(sounds && { sounds }),
          }}
        />,
      );
    });
    return [...container.querySelectorAll("audio")].map((a) =>
      a.src.replace(/#.*/, ""),
    );
  }

  test("each one is ready ahead of its moment and gone after it", async () => {
    const [early, late] = [sound(1, -100), sound(2, 2000)];
    // One that starts before the video plays from there.
    expect(await playing(3, [early, late])).toEqual([early.url, late.url]);
    expect(await playing(65, [early, late])).toEqual([late.url]);
    expect(await playing(110, [early, late])).toEqual([]);
    expect(await playing(65)).toEqual([]);
  });
});

describe("the avatar in a storyboard (V11-02a)", () => {
  const look = generateLook("mock-shell-shortcuts", {
    accent: "#3d5afe",
    fg: "#16181d",
  });
  const withAvatar = (): Storyboard => ({
    ...storyboard(),
    scenes: [
      {
        id: "s1",
        scene: "title-card@1",
        startMs: 0,
        endMs: 1000,
        props: { title: "Git aliases", subtitle: null },
      },
      {
        id: "s2",
        scene: "avatar-talk@1",
        startMs: 1000,
        endMs: 4000,
        props: { headline: null },
      },
    ],
  });
  const svg = (el: HTMLElement) =>
    el.querySelector<SVGSVGElement>("svg[aria-label=avatar]")!;

  test("the channel's look, and the mouth moving with the words on the take's clock", async () => {
    // 1200 ms: "minute," is spoken (1100–1500), 200 ms into the avatar scene.
    const talking = svg(await frame(withAvatar(), 36, look));
    expect(talking.dataset.mouth).not.toBe("X");
    expect(
      [...talking.querySelectorAll("[fill]")].map((e) =>
        e.getAttribute("fill"),
      ),
    ).toContain(look.skin);
    // 3000 ms: after the last word, the mouth rests.
    expect(svg(await frame(withAvatar(), 90, look)).dataset.mouth).toBe("X");
  });

  test("avatar-talk@2 keeps the face above the captions (issue 111)", async () => {
    for (const headline of [null, "Here is the trick"]) {
      const sb = withAvatar();
      sb.scenes[1] = {
        ...sb.scenes[1]!,
        scene: "avatar-talk@2",
        props: { headline },
      };
      const el = await frame(sb, 36, look);
      const window = el.querySelector<HTMLElement>("[data-avatar-window]")!;
      const bottom =
        240 + (headline ? 220 : 0) + parseFloat(window.style.height);
      expect(bottom).toBeLessThanOrEqual(1920 - CAPTION_CLEARANCE);
      expect(svg(el).dataset.mouth).not.toBe("X");
    }
  });

  test("a presenter for the whole video: the scenes above it, the captions between (V11-02e)", async () => {
    // The first scene is not an avatar scene: the presenter is still there.
    const el = await frame(withAvatar(), 10, look, true);
    const presenter = el.querySelector("[data-presenter]")!;
    expect(presenter.querySelector("svg[aria-label=avatar]")).not.toBeNull();
    const box = el.querySelector<HTMLElement>("[data-content-box]")!;
    expect(
      Number(/scale\(([\d.]+)\)/.exec(box.style.transform)![1]),
    ).toBeCloseTo(PRESENTER_LAYOUT.scale, 5);
    const zone = el.querySelector<HTMLElement>("[data-caption-zone]");
    if (zone)
      expect(zone.style.padding).toContain(`${PRESENTER_CAPTION_BOTTOM}px`);
    // Without the channel's look there is no presenter, and no scaling.
    const none = await frame(withAvatar(), 10, undefined, true);
    expect(none.querySelector("[data-presenter]")).toBeNull();
    expect(none.querySelector("[data-content-box]")).toBeNull();
  });

  test("the presenter acts out the storyboard's beats; avatar scenes keep standing still (V11-02f)", async () => {
    const posed: Storyboard = {
      ...withAvatar(),
      presenterBeats: [{ startMs: 0, pose: "point-up", expression: "excited" }],
    };
    const el = await frame(posed, 15, look, true);
    const svg = el.querySelector("[data-presenter] svg[aria-label=avatar]")!;
    expect(svg.hasAttribute("data-pose")).toBe(true);
    expect(svg.querySelectorAll("[data-arm]")).toHaveLength(2);
    // Without a presenter on screen, the beats are not used.
    const plain = await frame(posed, 15, look, false);
    expect(plain.querySelector("[data-pose]")).toBeNull();
  });

  test("the take's mouth cues win over the words (V11-02b)", async () => {
    const sb: Storyboard = {
      ...withAvatar(),
      mouthCues: [
        { startMs: 0, endMs: 1150, shape: "X" },
        { startMs: 1150, endMs: 1300, shape: "F" },
        { startMs: 1300, endMs: 4000, shape: "X" },
      ],
    };
    // 1200 ms: "minute," is spoken, but the cues say F.
    expect(svg(await frame(sb, 36, look)).dataset.mouth).toBe("F");
    // 1500 ms: the words would still move the mouth; the cues rest it.
    expect(svg(await frame(sb, 45, look)).dataset.mouth).toBe("X");
  });

  test("without the channel's avatar the scene still draws one, with a resting mouth", async () => {
    expect(svg(await frame(withAvatar(), 36)).dataset.mouth).toBe("X");
  });
});

describe("caption groups and size", () => {
  test("the group of the spoken word, nothing before the first word", () => {
    expect(captionAt(WORDS, 1600, 3)).toEqual({
      words: WORDS.slice(3, 6),
      current: 1,
    });
    expect(captionAt([word("Hi", 500, 900)], 100, 3)).toBeUndefined();
  });
  test("long words shrink to fit the safe zone, never below the minimum (T4 finding 3)", () => {
    const inner = 1080 - 90 - 150;
    expect(captionFontSize(["Git", "is", "fast"], inner)).toBe(CAPTION_MAX_PX);
    const long = captionFontSize(
      ["0123456789abcdef", "hexadecimal", "characters"],
      inner,
    );
    expect(long).toBeLessThan(CAPTION_MAX_PX);
    expect(long * (16 * 0.62 + 1)).toBeLessThanOrEqual(inner);
    expect(captionFontSize(["a".repeat(80)], inner)).toBe(CAPTION_MIN_PX);
  });
});
