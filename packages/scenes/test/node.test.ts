import { describe, expect, test } from "vitest";
import { renderBundleDir } from "../src/node.js";

describe("renderBundleDir", () => {
  test("points at the package's built Remotion bundle", () => {
    const dir = renderBundleDir();
    expect(dir).toMatch(/[\\/]packages[\\/]scenes[\\/]dist[\\/]bundle[\\/]$/);
  });
});
