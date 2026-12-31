import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

// #483: docs/DESIGN.md sends people to colour tokens: each one must exist.
const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");

test("every colour token named in DESIGN.md is in styles.css", () => {
  const colours = /^- \*\*Colours:\*\*[\s\S]*?(?=^- \*\*Exempt)/m.exec(
    read("../../../../docs/DESIGN.md"),
  )?.[0];
  const named = [...(colours ?? "").matchAll(/`(--[\w-]+)`/g)].map(
    (m) => m[1]!,
  );
  expect(named).toContain("--accent");
  const css = read("../../src/web/styles.css");
  expect(named.filter((token) => !css.includes(`\n  ${token}:`))).toEqual([]);
});
