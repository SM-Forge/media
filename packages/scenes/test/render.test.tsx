// @vitest-environment jsdom
import type { BrandKit } from "@media/schema";
import { Thumbnail } from "@remotion/player";
import { act, type FC } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test } from "vitest";
import {
  BrandProvider,
  DEFAULT_BRAND_KIT,
  refOf,
  SCENES,
  type SceneDefinition,
} from "../src/index.js";

// Every scene renders at its first, middle and last frame, and takes its
// colours from the brand kit it is given (TRD §4.4). Pixels: snapshots.test.ts.

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const FPS = 30;
const OTHER_KIT: BrandKit = {
  ...DEFAULT_BRAND_KIT,
  palette: {
    bg: "#101010",
    grid: "#202020",
    fg: "#fafafa",
    muted: "#909090",
    card: "#181818",
    accent: "#ff6600",
    accentSoft: "#552200",
    warn: "#ffcc00",
  },
  font: "Space Grotesk",
  mono: "Fira Code",
};

let container: HTMLDivElement | undefined;
afterEach(() => container?.remove());

async function render(
  scene: SceneDefinition,
  frame: number,
  kit: BrandKit,
  props: unknown = scene.defaultProps,
): Promise<HTMLElement> {
  container = document.createElement("div");
  document.body.append(container);
  const Scene = scene.component as FC<unknown>;
  const Branded: FC<Record<string, unknown>> = (p) => (
    <BrandProvider kit={kit}>
      <Scene {...p} />
    </BrandProvider>
  );
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <Thumbnail
        component={Branded}
        compositionWidth={1080}
        compositionHeight={1920}
        durationInFrames={Math.round((scene.maxMs / 1000) * FPS)}
        fps={FPS}
        frameToDisplay={frame}
        inputProps={props as Record<string, unknown>}
      />,
    );
  });
  const node = container;
  return Object.assign(node, {
    unmount: () => act(() => root.unmount()),
  });
}

/** jsdom writes colours as rgb(r, g, b). */
const rgb = (hex: string) =>
  `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;

const styles = (el: HTMLElement) =>
  [...el.querySelectorAll<HTMLElement>("*")]
    .map((e) => e.getAttribute("style") ?? "")
    .join("\n");

describe.each(SCENES.map((s) => [refOf(s), s] as const))("%s", (_ref, s) => {
  const last = Math.round((s.minMs / 1000) * FPS) - 1;

  test.each([0, Math.floor(last / 2), last])(
    "renders frame %i",
    async (frame) => {
      const el = await render(s, frame, DEFAULT_BRAND_KIT);
      expect(el.textContent?.length ?? 0).toBeGreaterThan(0);
    },
  );

  test("uses the brand kit's colours and font", async () => {
    const el = await render(s, last, OTHER_KIT);
    const css = styles(el);
    expect(css).toContain(rgb(OTHER_KIT.palette.bg));
    expect(css).not.toContain(rgb(DEFAULT_BRAND_KIT.palette.bg));
    expect(css).toContain("Space Grotesk");
  });
});

describe("prop variants", () => {
  const scene = (key: string) => SCENES.find((s) => s.key === key)!;

  test("a title without a subtitle", async () => {
    const el = await render(scene("title-card"), 20, DEFAULT_BRAND_KIT, {
      title: "Only a title",
      subtitle: null,
    });
    expect(el.textContent).toBe("Only a title");
  });

  test("kinetic text without emphasis, and with an emphasised word", async () => {
    const plain = await render(scene("kinetic-text"), 40, DEFAULT_BRAND_KIT, {
      words: "No word stands out",
      emphasis: null,
    });
    expect(plain.textContent).toBe("Nowordstandsout");
    const loud = await render(scene("kinetic-text"), 40, OTHER_KIT, {
      words: "This one, really",
      emphasis: "one",
    });
    expect(styles(loud)).toContain(rgb(OTHER_KIT.palette.accentSoft)); // behind "one,"
  });

  test("a code snippet types its code, with or without a caption", async () => {
    const s = scene("code-snippet");
    const early = await render(s, 2, DEFAULT_BRAND_KIT);
    expect(early.querySelector("pre")?.textContent).toBe("git ");
    const bare = await render(s, 200, DEFAULT_BRAND_KIT, {
      language: "ts",
      code: "const x = 1;",
      caption: null,
    });
    expect(bare.querySelector("pre")?.textContent).toBe("const x = 1;");
    expect(bare.textContent).toBe("tsconst x = 1;");
  });

  test("every icon draws", async () => {
    for (const icon of ["bolt", "cpu"]) {
      const el = await render(scene("icon-callout"), 30, DEFAULT_BRAND_KIT, {
        icon,
        text: icon,
      });
      expect(
        el.querySelector("path")?.getAttribute("d")?.length,
      ).toBeGreaterThan(5);
    }
  });
});
