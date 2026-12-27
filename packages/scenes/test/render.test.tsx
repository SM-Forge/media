// @vitest-environment jsdom
import type { BrandKit } from "@media/schema";
import { Thumbnail } from "@remotion/player";
import { act, type FC } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test } from "vitest";
import { MAC_TERMINAL } from "@media/schema";
import {
  BrandProvider,
  contrast,
  DEFAULT_BRAND_KIT,
  LOGO_SLUGS,
  LOGOS,
  logoColour,
  refOf,
  SCENES,
  terminalTimeline,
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
      expect(el.querySelectorAll("*").length).toBeGreaterThan(3);
      // V12-25: what a scene shows may wait for its word.
      if (frame === last || s.retired)
        expect(el.textContent?.length ?? 0).toBeGreaterThan(0);
    },
  );

  test("uses the brand kit's colours and font", async () => {
    const el = await render(s, last, OTHER_KIT);
    const css = styles(el);
    expect(css).toContain(rgb(OTHER_KIT.palette.bg));
    expect(css).not.toContain(rgb(DEFAULT_BRAND_KIT.palette.bg));
    // Or its mono; the italic serif goes with every brand (V11-02g).
    expect(css).toMatch(/Space Grotesk|Fira Code|Instrument Serif/);
  });
});

describe("prop variants", () => {
  const scene = (key: string) => SCENES.find((s) => s.key === key)!;

  test("the terminal types each command after its prompt, then shows the output (V1-29c)", async () => {
    const s = scene("terminal");
    const lines = (
      s.defaultProps as { lines: { kind: string; text: string }[] }
    ).lines;
    const timeline = terminalTimeline(
      lines as { kind: "command" | "output"; text: string }[],
    );
    // Mid-command: the prompt, part of the command, no output yet.
    const typing = await render(s, timeline[0]!.start + 5, DEFAULT_BRAND_KIT);
    expect(typing.querySelectorAll("[data-prompt-arrow]")).toHaveLength(1);
    expect(typing.textContent).toContain("  my-app git:(main) git conf");
    expect(typing.textContent).not.toContain("git config");
    expect(typing.textContent).not.toContain("On branch main");
    // At the end: every line, and a fresh prompt.
    const done = await render(s, 200, DEFAULT_BRAND_KIT);
    expect(done.textContent).toContain("git st");
    expect(done.textContent).toContain("nothing to commit, working tree clean");
    expect(done.querySelectorAll("[data-prompt-arrow]")).toHaveLength(3);
    // Real terminal colours, from data: the window and its three buttons.
    const css = styles(done);
    for (const c of [
      MAC_TERMINAL.window,
      MAC_TERMINAL.close,
      MAC_TERMINAL.minimise,
      MAC_TERMINAL.zoom,
    ])
      expect(css).toContain(rgb(c));
    // Outside a repository: no git label.
    const bare = await render(s, 200, DEFAULT_BRAND_KIT, {
      folder: "tmp",
      branch: null,
      lines: [{ kind: "command", text: "ls" }],
      caption: null,
    });
    expect(bare.textContent).not.toContain("git:(");
    expect(bare.textContent).toContain("tmp — zsh");
  });

  test("a word being typed holds its whole place from the first letter, so it never jumps to the next line (V12-98)", async () => {
    for (const [key, frame] of [
      ["terminal", 15],
      ["code-snippet", 4],
    ] as const) {
      const of = (version: number) =>
        SCENES.find((s) => s.key === key && s.version === version)!;
      const unseen = (el: HTMLElement) =>
        [...el.querySelectorAll<HTMLElement>("span")]
          .filter((e) => e.style.visibility === "hidden")
          .map((e) => e.textContent);
      // "git conf" is typed; the published version stays as it was.
      const now = await render(of(2), frame, DEFAULT_BRAND_KIT);
      expect(now.textContent).toContain("git config");
      expect(unseen(now)).toEqual(["ig"]);
      const before = await render(of(1), frame, DEFAULT_BRAND_KIT);
      expect(before.textContent).not.toContain("git config");
      expect(unseen(before)).toEqual([]);
    }
  });

  test("terminal lines: a beat after each command and after its output; the first line is a command", () => {
    expect(
      terminalTimeline([
        { kind: "command", text: "ab" },
        { kind: "output", text: "x" },
        { kind: "output", text: "y" },
        { kind: "command", text: "cd" },
      ]),
    ).toEqual([
      { start: 10, done: 12 },
      { start: 20, done: 20 },
      { start: 20, done: 20 },
      { start: 28, done: 30 },
    ]);
    const props = scene("terminal").propsSchema;
    expect(
      props.safeParse({
        folder: "a",
        branch: null,
        lines: [{ kind: "output", text: "x" }],
        caption: null,
      }).success,
    ).toBe(false);
    expect(
      props.safeParse({
        folder: "a",
        branch: null,
        lines: Array.from({ length: 6 }, () => ({
          kind: "command",
          text: "x".repeat(80),
        })),
        caption: null,
      }).success,
    ).toBe(false);
  });

  test("a real logo in its own colour, or the text colour where it would not show (V1-29c)", async () => {
    const s = scene("logo-callout");
    const git = await render(s, 40, DEFAULT_BRAND_KIT);
    expect(git.querySelector("svg")?.getAttribute("aria-label")).toBe("Git");
    expect(git.querySelector("path")?.getAttribute("fill")).toBe(
      `#${LOGOS.git.hex.toLowerCase()}`,
    );
    // GitHub is black: on a dark card it takes the kit's text colour.
    const dark = await render(s, 40, OTHER_KIT, {
      logo: "github",
      text: "Open a PR",
    });
    expect(dark.querySelector("path")?.getAttribute("fill")).toBe(
      OTHER_KIT.palette.fg,
    );
    expect(logoColour("000000", "#ffffff", "#16181d")).toBe("#000000");
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21);
    expect(contrast("#ffffff", "#ffffff")).toBe(1);
  });

  test("every logo has a title, a 24 × 24 path and a brand colour", () => {
    expect(LOGO_SLUGS.length).toBeGreaterThanOrEqual(50);
    for (const slug of LOGO_SLUGS) {
      const logo = LOGOS[slug];
      expect(logo.title.length, slug).toBeGreaterThan(0);
      expect(logo.path, slug).toMatch(/^[Mm]/);
      expect(logo.hex, slug).toMatch(/^[0-9A-F]{6}$/i);
    }
  });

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
