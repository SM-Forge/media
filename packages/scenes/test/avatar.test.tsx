// @vitest-environment jsdom
import {
  AvatarLook,
  generateLook,
  HAIR_STYLES,
  MouthCue,
  type MouthCue as Cue,
} from "@media/schema";
import { Thumbnail } from "@remotion/player";
import { act, type FC } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test } from "vitest";
import {
  Avatar,
  AvatarProvider,
  BrandProvider,
  cuesFromWords,
  DEFAULT_BRAND_KIT,
  eyeOpenness,
  mouthAt,
  SceneStart,
} from "../src/index.js";

// V11-02a (PRD FR-AV-1): the avatar's look is data drawn once from a seed;
// its mouth follows cues on the take's clock; it blinks and sways.

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const FPS = 30;
const brand = {
  accent: DEFAULT_BRAND_KIT.palette.accent,
  fg: DEFAULT_BRAND_KIT.palette.fg,
};

describe("the look (FR-AV-1)", () => {
  test("the same seed and brand always give the same look; the shirt and ink are the brand's", () => {
    const a = generateLook("mock-shell-shortcuts", brand);
    expect(generateLook("mock-shell-shortcuts", brand)).toEqual(a);
    expect(AvatarLook.parse(a)).toEqual(a);
    expect(a.shirt).toBe(brand.accent.toLowerCase());
    expect(a.ink).toBe(brand.fg.toLowerCase());
    expect(a.framing).toBe("bust");
  });

  test("seeds spread over every hair style, with and without glasses or beard", () => {
    const looks = Array.from({ length: 200 }, (_, i) =>
      generateLook(`channel-${i}`, brand),
    );
    expect(new Set(looks.map((l) => l.hairStyle))).toEqual(
      new Set(HAIR_STYLES),
    );
    expect(new Set(looks.map((l) => l.glasses))).toEqual(
      new Set([true, false]),
    );
    expect(new Set(looks.map((l) => l.beard))).toEqual(new Set([true, false]));
    expect(new Set(looks.map((l) => l.skin)).size).toBeGreaterThan(3);
  });

  test("a look refuses colours that are not #rrggbb, and cues that end before they start", () => {
    const look = generateLook("x", brand);
    expect(AvatarLook.safeParse({ ...look, skin: "pink" }).success).toBe(false);
    expect(
      MouthCue.safeParse({ startMs: 100, endMs: 100, shape: "A" }).success,
    ).toBe(false);
  });
});

describe("the mouth", () => {
  const cues: Cue[] = [
    { startMs: 0, endMs: 100, shape: "A" },
    { startMs: 100, endMs: 250, shape: "D" },
    { startMs: 400, endMs: 500, shape: "E" },
  ];

  test("mouthAt: the cue that covers the time, at rest outside any cue", () => {
    expect(mouthAt(cues, 0)).toBe("A");
    expect(mouthAt(cues, 99)).toBe("A");
    expect(mouthAt(cues, 100)).toBe("D");
    expect(mouthAt(cues, 300)).toBe("X");
    expect(mouthAt(cues, 450)).toBe("E");
    expect(mouthAt(cues, 500)).toBe("X");
    expect(mouthAt([], 10)).toBe("X");
  });

  test("cuesFromWords: letters become shapes spread over each word; rest between words", () => {
    const got = cuesFromWords([
      { text: "Bonjour", startMs: 0, endMs: 400 },
      { text: "—", startMs: 400, endMs: 450 },
      { text: "file", startMs: 600, endMs: 640 },
      { text: "là", startMs: 700, endMs: 700 },
    ]);
    // b o n j o u r → A E B E F B (repeats collapsed); 400 ms fits 5 shapes.
    expect(got.slice(0, 5).map((c) => c.shape)).toEqual([
      "A",
      "E",
      "B",
      "E",
      "F",
    ]);
    expect(got[0]).toEqual({ startMs: 0, endMs: 80, shape: "A" });
    expect(got[4]!.endMs).toBe(400);
    // A short word keeps one shape; punctuation and empty spans give none.
    expect(got.slice(5)).toEqual([{ startMs: 600, endMs: 640, shape: "G" }]);
    expect(mouthAt(got, 500)).toBe("X");
    for (const c of got) expect(MouthCue.safeParse(c).success).toBe(true);
  });

  test("every letter group has its shape", () => {
    expect(
      cuesFromWords([{ text: "a e o u m f l t", startMs: 0, endMs: 2000 }]).map(
        (c) => c.shape,
      ),
    ).toEqual(["D", "C", "E", "F", "A", "G", "H", "B"]);
  });

  test("accents are read as their letter (French)", () => {
    expect(
      cuesFromWords([{ text: "été", startMs: 0, endMs: 300 }]).map(
        (c) => c.shape,
      ),
    ).toEqual(["C", "B", "C"]);
  });
});

test("the eyes blink briefly, twice in each 6.6 s cycle", () => {
  expect(eyeOpenness(0)).toBe(1);
  expect(eyeOpenness(80)).toBe(0);
  expect(eyeOpenness(40)).toBe(0.5);
  expect(eyeOpenness(200)).toBe(1);
  expect(eyeOpenness(2000)).toBe(1);
  expect(eyeOpenness(3780)).toBe(0);
  expect(eyeOpenness(6600 + 80)).toBe(0);
});

let container: HTMLDivElement | undefined;
afterEach(() => container?.remove());

async function draw(
  look: AvatarLook,
  cues: Cue[],
  frame: number,
  startMs = 0,
): Promise<SVGSVGElement> {
  container = document.createElement("div");
  document.body.append(container);
  const Scene: FC = () => (
    <BrandProvider kit={DEFAULT_BRAND_KIT}>
      <AvatarProvider look={look} cues={cues}>
        <SceneStart ms={startMs}>
          <Avatar height={800} />
        </SceneStart>
      </AvatarProvider>
    </BrandProvider>
  );
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <Thumbnail
        component={Scene}
        compositionWidth={1080}
        compositionHeight={1920}
        durationInFrames={300}
        fps={FPS}
        frameToDisplay={frame}
        inputProps={{}}
      />,
    );
  });
  return container.querySelector("svg[aria-label=avatar]")!;
}

describe("the Avatar component", () => {
  const look = generateLook("mock", brand);
  const cues: Cue[] = [
    { startMs: 1000, endMs: 1200, shape: "D" },
    { startMs: 1200, endMs: 1400, shape: "F" },
  ];

  test("its mouth follows the cues on the take's clock, not the scene's", async () => {
    expect((await draw(look, cues, 0)).dataset.mouth).toBe("X");
    expect((await draw(look, cues, 30)).dataset.mouth).toBe("D"); // 1000 ms
    expect((await draw(look, cues, 39)).dataset.mouth).toBe("F"); // 1300 ms
    // The same frame, in a scene that starts 1 s into the take.
    expect((await draw(look, cues, 0, 1000)).dataset.mouth).toBe("D");
  });

  test.each(["A", "B", "C", "D", "E", "F", "G", "H", "X"] as const)(
    "draws mouth shape %s",
    async (shape) => {
      const svg = await draw(look, [{ startMs: 0, endMs: 10_000, shape }], 5);
      expect(svg.dataset.mouth).toBe(shape);
    },
  );

  test.each(
    HAIR_STYLES.flatMap((hairStyle) =>
      (["head", "bust"] as const).map((framing) => ({ hairStyle, framing })),
    ),
  )(
    "draws $hairStyle hair, $framing framing",
    async ({ hairStyle, framing }) => {
      const svg = await draw(
        { ...look, hairStyle, framing, glasses: true, beard: true },
        [],
        3,
      );
      expect(svg.getAttribute("viewBox")).toBe(
        framing === "bust" ? "0 0 400 520" : "60 20 280 330",
      );
      // Its colours are the look's: the shirt only in head-and-shoulders.
      const fills = [...svg.querySelectorAll("[fill]")].map((e) =>
        e.getAttribute("fill"),
      );
      expect(fills).toContain(look.skin);
      expect(fills.includes(look.shirt)).toBe(framing === "bust");
    },
  );

  test("without a channel avatar, a look is drawn from the brand", async () => {
    container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const Scene: FC = () => (
      <BrandProvider kit={DEFAULT_BRAND_KIT}>
        <Avatar height={400} />
      </BrandProvider>
    );
    await act(async () => {
      root.render(
        <Thumbnail
          component={Scene}
          compositionWidth={1080}
          compositionHeight={1920}
          durationInFrames={30}
          fps={FPS}
          frameToDisplay={0}
          inputProps={{}}
        />,
      );
    });
    const svg = container.querySelector("svg[aria-label=avatar]")!;
    const fallback = generateLook("avatar", brand);
    expect(
      [...svg.querySelectorAll("[fill]")].map((e) => e.getAttribute("fill")),
    ).toContain(fallback.skin);
  });
});
