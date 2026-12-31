import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, test } from "vitest";

// #481: what causes most layout faults, read from the CSS (css-rules.js).

const file = (name: string) => fileURLToPath(new URL(name, import.meta.url));
let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "css-rules-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** The rules that this CSS breaks, as `rule: count`. */
function broken(css: string) {
  writeFileSync(join(dir, "a.css"), css);
  const known = join(dir, "known.json");
  writeFileSync(known, "{}");
  const { stdout } = spawnSync(
    process.execPath,
    [file("css-rules.js"), dir, "--known", known],
    { encoding: "utf8" },
  );
  return [...stdout.matchAll(/a\.css: ([\w-]+) rose from 0 to (\d+)/g)].map(
    ([, rule, count]) => `${rule}: ${count}`,
  );
}

test.each([
  ["a { grid-template-columns: 200px 1fr }", ["grid-1fr: 1", "side-panel: 1"]],
  ["a { grid-template-columns: auto minmax(0, 1fr) }", []],
  [
    "a { grid-template-columns: repeat(auto-fill, minmax(min(100%, 230px), 1fr)) }",
    [],
  ],
  [
    "@container (width > 900px) { a { grid-template-columns: 240px minmax(0, 1fr) } }",
    [],
  ],
  ["a { white-space: nowrap }", ["nowrap-alone: 1"]],
  ["a { white-space: nowrap; overflow: hidden; text-overflow: ellipsis }", []],
  ["a { color: #fff; border: 1px solid rgb(0 0 0) }", ["colour: 2"]],
  [":root { --fg: #fff } a { color: var(--fg) }", []],
  ["a { font-size: 13.5px } b { font-size: 13px }", ["font-size: 1"]],
  ["@media (width < 900px) { a { margin: 0 } }", ["breakpoint: 1"]],
  ["@media (width < 768px) { a { margin: 0 } }", []],
  ["a { z-index: 50 } b { z-index: 2 }", ["z-index: 1"]],
  ["/* a { z-index: 50 } @media (width < 900px) */", []],
  ["a { z-index: 50 !important }", ["z-index: 1"]],
  ["a { grid-template-columns: minmax(auto, 1fr) }", ["grid-1fr: 1"]],
  ["a { grid-template: auto 1fr / minmax(0, 1fr) }", []],
  ["a { font: 500 13.5px/1.4 var(--font) }", ["font-size: 1"]],
  ["a { color: white; background: hsl(0 0% 0%) }", ["colour: 2"]],
  ["a { white-space: nowrap; text-overflow: ellipsis }", ["nowrap-alone: 1"]],
  ["@media (width >= 768px) and (height < 500px) { a { margin: 0 } }", []],
])("%s", (css, rules) => {
  expect(broken(css)).toEqual(rules);
});

test("the Studio's CSS breaks no rule more often than known, nor less", () => {
  const said = spawnSync(
    process.execPath,
    [
      file("css-rules.js"),
      file("../../src/web"),
      ...["--known", file("known-css.json")],
    ],
    { encoding: "utf8" },
  );
  expect(said.status, said.stdout).toBe(0);
});

test("a count that fell has to be stored", () => {
  const known = join(dir, "known.json");
  writeFileSync(join(dir, "a.css"), "a { z-index: 50 }");
  writeFileSync(known, JSON.stringify({ "a.css": { "z-index": 2 } }));
  const args = [file("css-rules.js"), dir, "--known", known];
  expect(spawnSync(process.execPath, args).status).toBe(1);
  execFileSync(process.execPath, [...args, "--write"]);
  expect(spawnSync(process.execPath, args).status).toBe(0);
});

test("the guide shows the colours that the Studio has", () => {
  const tokens = (path: string) => {
    const css = readFileSync(file(path), "utf8");
    // The dark ones, then the light ones: two blocks, in this order.
    return [":root {", '[data-theme="light"] {'].map((start) => {
      const from = css.indexOf(start);
      expect(from, `${path} has ${start}`).toBeGreaterThan(-1);
      const block = css.slice(from, css.indexOf("}", from));
      return Object.fromEntries(
        [...block.matchAll(/(--[\w-]+):\s*(#[0-9a-f]+);/g)].map((m) =>
          m.slice(1),
        ),
      );
    });
  };
  const guide = tokens("../../../../docs/design-guide.html");
  expect(Object.keys(guide[0]!).length).toBeGreaterThan(15);
  expect(tokens("../../src/web/styles.css")).toMatchObject(guide);
});
