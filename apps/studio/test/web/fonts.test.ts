// @vitest-environment jsdom
import { expect, test } from "vitest";
import { loadSceneFonts } from "../../src/web/fonts.js";

// V1-19: the preview draws with the scenes' bundled fonts, under the brand kit's names.
test("registers Inter and JetBrains Mono from the bundled files", () => {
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
  expect(added.map((f) => f.family)).toEqual(["Inter", "JetBrains Mono"]);
  expect(added.every((f) => /^url\(.+\.woff2\)$/.test(f.source))).toBe(true);
});
