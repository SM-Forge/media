// @vitest-environment jsdom
import {
  AvatarLook,
  generateLook,
  sameAvatar,
  HAIR_STYLES,
  EXPRESSIONS,
  fullLook,
  MouthCue,
  PRESENTER_POSES,
  PresenterBeat,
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
import { FACES, MOVE_MS, poseOf, presenterAt } from "../src/avatar/pose.js";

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

test("a look can set how often it blinks; a blink takes as long (V12-09)", () => {
  const shut = (every: number) =>
    Array.from({ length: 12_000 }, (_, ms) => ms).filter(
      (ms) => eyeOpenness(ms, every) === 0,
    );
  expect(shut(2000)).toEqual([80, 2322, 4080, 6322, 8080, 10_322]);
  expect(shut(6000)).toEqual([80, 6807]);
  expect(eyeOpenness(40, 6000)).toBe(eyeOpenness(40));
});

let container: HTMLDivElement | undefined;
afterEach(() => container?.remove());

async function draw(
  look: AvatarLook,
  cues: Cue[],
  frame: number,
  startMs = 0,
  beats?: PresenterBeat[],
): Promise<SVGSVGElement> {
  container = document.createElement("div");
  document.body.append(container);
  const Scene: FC = () => (
    <BrandProvider kit={DEFAULT_BRAND_KIT}>
      <AvatarProvider look={look} cues={cues} {...(beats ? { beats } : {})}>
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

describe("poses and expressions (V11-02f)", () => {
  const look = generateLook("mock", brand);
  const beats: PresenterBeat[] = [
    { startMs: 1000, pose: "point-up", expression: "excited" },
    { startMs: 3000, pose: "present", expression: "smile" },
  ];

  test("a beat is a pose and an expression from a time on", () => {
    expect(PresenterBeat.safeParse(beats[0]).success).toBe(true);
    for (const bad of [
      { ...beats[0], pose: "dab" },
      { ...beats[0], expression: "angry" },
      { ...beats[0], startMs: -1 },
    ])
      expect(PresenterBeat.safeParse(bad).success).toBe(false);
    // Every pose and expression has its data.
    for (const pose of PRESENTER_POSES) expect(poseOf(pose).left).toBeDefined();
    for (const e of EXPRESSIONS) expect(FACES[e]).toBeDefined();
  });

  test("presenterAt: at rest before the first beat, then eased into each pose", () => {
    const rest = presenterAt(beats, 500);
    expect(rest.pose).toEqual(presenterAt([], 0).pose);
    expect(rest.face).toEqual(FACES.neutral);
    // Settled once the move is over.
    const up = presenterAt(beats, 1000 + MOVE_MS);
    expect(up.pose.right.hand).toEqual(poseOf("point-up").right.hand);
    expect(up.pose.right.shape).toBe("point");
    expect(up.face).toEqual(FACES.excited);
    // Halfway: between the two, and the hand changes shape there.
    const mid = presenterAt(beats, 3000 + MOVE_MS / 2);
    const from = poseOf("point-up").left.hand;
    const to = poseOf("present").left.hand;
    expect(mid.pose.left.hand.x).toBeCloseTo((from.x + to.x) / 2, 5);
    expect(presenterAt(beats, 3000 + MOVE_MS / 2 - 1).pose.right.shape).toBe(
      "point",
    );
    expect(mid.face.smile).toBe(1);
  });

  test("one-armed poses raise the right arm; both arms mirror each other", () => {
    const up = poseOf("point-up");
    expect(up.left).toEqual(poseOf("idle").left);
    const both = poseOf("hands-up");
    expect(both.left.hand.x).toBe(400 - both.right.hand.x);
    expect(both.left.turn).toBe(-both.right.turn);
    // Presenting is done toward the viewer's left.
    expect(poseOf("present").right).toEqual(poseOf("idle").right);
    expect(poseOf("chin").right.front).toBe(true);
  });

  test("the Avatar draws arms only with beats, and only head and shoulders", async () => {
    const plain = await draw(look, [], 45);
    expect(plain.hasAttribute("data-pose")).toBe(false);
    expect(plain.querySelectorAll("[data-arm]")).toHaveLength(0);
    const posed = await draw(look, [], 45, 0, beats);
    expect(posed.hasAttribute("data-pose")).toBe(true);
    expect(posed.querySelectorAll("[data-arm]")).toHaveLength(2);
    const head = await draw({ ...look, framing: "head" }, [], 45, 0, beats);
    expect(head.querySelectorAll("[data-arm]")).toHaveLength(0);
    // The hand on the chin is drawn after the head: over the face.
    const chin = await draw(look, [], 15, 0, [
      { startMs: 0, pose: "chin", expression: "thinking" },
    ]);
    const parts = [...chin.children];
    expect(parts.at(-1)!.querySelector("[data-arm]")).not.toBeNull();
  });

  test("the face: a sweat drop when worried; the smile only at rest", async () => {
    const worried = await draw(look, [], 15, 0, [
      { startMs: 0, pose: "idle", expression: "worried" },
    ]);
    expect(worried.querySelector("[data-sweat]")).not.toBeNull();
    expect((await draw(look, [], 15)).querySelector("[data-sweat]")).toBeNull();
    const smiling = [
      { startMs: 0, pose: "idle", expression: "smile" },
    ] as const;
    const atRest = await draw(look, [], 15, 0, [...smiling]);
    const plain = await draw(look, [], 15);
    expect(atRest.innerHTML).not.toBe(plain.innerHTML);
    // Speaking, the lip-sync shape wins over the smile.
    const talking: Cue[] = [{ startMs: 0, endMs: 10_000, shape: "D" }];
    expect((await draw(look, talking, 15, 0, [...smiling])).dataset.mouth).toBe(
      "D",
    );
    const surprised = await draw(look, [], 15, 0, [
      { startMs: 0, pose: "idle", expression: "surprised" },
    ]);
    expect(surprised.innerHTML).not.toBe(plain.innerHTML);
  });

  test("a wave swings the hand over time", async () => {
    const wave: PresenterBeat[] = [
      { startMs: 0, pose: "wave", expression: "smile" },
    ];
    const a = await draw(look, [], 15, 0, wave);
    const b = await draw(look, [], 18, 0, wave);
    const hand = (svg: SVGSVGElement) =>
      svg.querySelectorAll("[data-arm] > g")[1]!.getAttribute("transform");
    expect(hand(a)).not.toBe(hand(b));
  });
});

describe("the rich style (V11-02f)", () => {
  const flat = { ...generateLook("mock", brand), glasses: true, beard: true };
  const rich: AvatarLook = { ...flat, style: "rich" };
  const beats: PresenterBeat[] = [
    { startMs: 0, pose: "point-up", expression: "excited" },
  ];

  test("a look is flat or rich; looks stored before have no style", () => {
    expect(AvatarLook.parse(flat).style).toBeUndefined();
    expect(AvatarLook.safeParse(rich).success).toBe(true);
    expect(AvatarLook.safeParse({ ...flat, style: "3d" }).success).toBe(false);
    // The generator is unchanged: published looks stay as they were (ADR-M3).
    expect(generateLook("mock", brand).style).toBeUndefined();
  });

  test("flat draws none of it; rich adds outlines, halftone, a collar and glints", async () => {
    const plain = await draw(flat, [], 15, 0, beats);
    for (const part of ["ink", "halo", "collar", "glint"])
      expect(plain.querySelector(`[data-${part}]`)).toBeNull();
    expect(plain.querySelector("pattern")).toBeNull();
    const svg = await draw(rich, [], 15, 0, beats);
    expect(svg.dataset.style).toBe("rich");
    for (const part of ["ink", "halo", "collar", "glint"])
      expect(svg.querySelector(`[data-${part}]`)).not.toBeNull();
    // The outlines are in the look's ink; the dots fill from the pattern.
    for (const g of svg.querySelectorAll("[data-ink]"))
      expect(g.getAttribute("stroke")).toBe(rich.ink);
    const id = svg.querySelector("pattern")!.id;
    expect(id).toMatch(/^halftone-[a-zA-Z0-9]+$/);
    expect(svg.querySelector("[data-halo]")!.getAttribute("fill")).toBe(
      `url(#${id})`,
    );
    // Arms are outlined too: each hand drawn twice, ink first.
    for (const arm of svg.querySelectorAll("[data-arm]"))
      expect(arm.querySelector("[data-ink]")).not.toBeNull();
  });

  test("without the halo: no dots at all, the rest as it was; flat never had any", async () => {
    const bare = await draw({ ...rich, halo: false }, [], 15, 0, beats);
    expect(bare.querySelector("[data-halo], pattern")).toBeNull();
    expect(bare.outerHTML).not.toContain("url(#");
    for (const part of ["ink", "collar", "glint"])
      expect(bare.querySelector(`[data-${part}]`)).not.toBeNull();
    const same = (halo: boolean) => ({
      seed: "x",
      look: { ...flat, halo },
      presence: "scenes" as const,
    });
    expect(sameAvatar(same(true), same(false))).toBe(true);
    const plain = await draw({ ...flat, halo: true }, [], 15, 0, beats);
    expect(plain.querySelector("[data-halo], pattern")).toBeNull();
  });

  test("head only: no collar; no glints without glasses", async () => {
    const head = await draw({ ...rich, framing: "head" }, [], 15);
    expect(head.querySelector("[data-collar]")).toBeNull();
    expect(head.querySelector("[data-halo]")).not.toBeNull();
    const bare = await draw({ ...rich, glasses: false }, [], 15);
    expect(bare.querySelector("[data-glint]")).toBeNull();
  });

  test("the mouth is on the cue's frame, as in the flat style (T3: within 1 frame)", async () => {
    const cues: Cue[] = [
      { startMs: 100, endMs: 300, shape: "D" },
      { startMs: 300, endMs: 340, shape: "F" },
      { startMs: 340, endMs: 600, shape: "B" },
    ];
    for (let frame = 0; frame < 24; frame++) {
      const shape = (await draw(rich, cues, frame, 0, beats)).dataset.mouth;
      expect(shape).toBe(mouthAt(cues, (frame / FPS) * 1000));
      expect(shape).toBe(
        (await draw(flat, cues, frame, 0, beats)).dataset.mouth,
      );
    }
  });
});

describe("the designer's choices (V12-09, FR-AV-3)", () => {
  const plain = { ...generateLook("mock", brand), beard: true };
  const beats: PresenterBeat[] = [
    { startMs: 0, pose: "hands-up", expression: "smile" },
  ];
  /** Without the ids React gives, which differ from one drawing to the next. */
  const markup = (svg: SVGSVGElement) =>
    svg.outerHTML.replace(/halftone-[a-zA-Z0-9]+/g, "halftone");

  test.each(["flat", "rich"] as const)(
    "a %s look without them is drawn as before: a shirt, the usual motion",
    async (style) => {
      const look: AvatarLook = { ...plain, style };
      const before = markup(await draw(look, [], 40, 0, beats));
      const same = markup(await draw(fullLook(look), [], 40, 0, beats));
      expect(same).toBe(before);
      expect(before).not.toContain("data-outfit");
    },
  );

  test.each(["hoodie", "blazer"] as const)(
    "a %s, in the look's own colours, replaces the shirt's collar",
    async (outfit) => {
      const look: AvatarLook = { ...plain, style: "rich", outfit };
      const svg = await draw(look, [], 15, 0, beats);
      const worn = svg.querySelector(`[data-outfit="${outfit}"]`)!;
      expect(worn.querySelector("[data-ink]")).not.toBeNull();
      expect(svg.querySelector("[data-collar]")).toBeNull();
      for (const el of worn.querySelectorAll("[fill]"))
        expect(
          [look.shirt, look.skin, look.light, "none"].some((c) =>
            el.getAttribute("fill")!.includes(c),
          ),
        ).toBe(true);
      const flat = await draw({ ...look, style: "flat" }, [], 15);
      expect(flat.querySelector("[data-outfit]")).not.toBeNull();
      expect(flat.querySelector("[data-ink]")).toBeNull();
      const head = await draw({ ...look, framing: "head" }, [], 15);
      expect(head.querySelector("[data-outfit]")).toBeNull();
    },
  );

  test("movement: none holds the head still, more moves it further", async () => {
    const at = async (movement: number, frame: number) =>
      (await draw({ ...plain, movement }, [], frame))
        .querySelector(":scope > g:last-of-type")!
        .getAttribute("transform");
    expect(await at(0, 10)).toBe(await at(0, 50));
    expect(await at(100, 10)).not.toBe(await at(100, 50));
    expect(await at(160, 10)).not.toBe(await at(100, 10));
  });

  test("the choices have limits", () => {
    for (const bad of [
      { outfit: "tuxedo" },
      { blinkMs: 500 },
      { blinkMs: 2500.5 },
      { movement: 161 },
      { movement: -1 },
    ])
      expect(AvatarLook.safeParse({ ...plain, ...bad }).success).toBe(false);
  });
});
