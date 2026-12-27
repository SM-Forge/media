// @vitest-environment jsdom
import { expect, test } from "vitest";
import { loadSceneFonts } from "../../src/web/fonts.js";

// V1-19: the preview draws with the scenes' bundled fonts, under the brand kit's names.
test("registers Inter, JetBrains Mono and the serifs from the bundled files", () => {
  const added: { family: string; source: string }[] = [];
  globalThis.FontFace = class {
    constructor(
      readonly family: string,
      readonly source: string,
    ) {}
  } as unknown as typeof FontFace;
  Object.defineProperty(document, "fonts", {
    value: { add: (f: { family: string; source: string }) => added.push(f) },
    configurable: true,
  });
  loadSceneFonts();
  expect(added.map((f) => f.family)).toEqual([
    "Inter",
    "JetBrains Mono",
    "Instrument Serif", // headline captions' accent words (V11-02g)
    "Instrument Serif Upright", // thumbnails (V12-100)
  ]);
  expect(added.every((f) => /^url\(.+\.woff2\)$/.test(f.source))).toBe(true);
});
