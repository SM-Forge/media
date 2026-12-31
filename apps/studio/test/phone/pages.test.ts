import { afterAll, beforeAll, expect } from "vitest";
import { chrome, openStudio, there } from "./browser.js";
import { fill } from "./fill.js";

// PRD FR-UI-12: no page scrolls sideways on a phone.

let studio: Awaited<ReturnType<typeof openStudio>>;
const look = (...args: string[]) => studio.look(...args);

beforeAll(async () => {
  if (chrome) studio = await openStudio(fill);
}, 60_000);
afterAll(() => studio?.close());

there(
  "no page scrolls sideways, whatever it shows",
  { timeout: 90_000 },
  async () => {
    expect(chrome, "CI needs a Chrome").toBeTruthy();
    const { said, code } = await look(
      ...["--sizes", "360,430", "--themes", "dark", "--only", "sideways"],
    );
    expect(said).toMatch(/✓ \/channels\/[0-9a-f-]+\?tab=references 360/);
    expect(said).toMatch(/✓ \/posts\/[0-9a-f-]+\/\w+ 360/);
    expect(said).toMatch(/✓ \/videos\/[0-9a-f-]+\?view=statistics 360/);
    expect(said).toMatch(/✓ \/channels\/[0-9a-f-]+\?tab=statistics 360/);
    expect(said).toMatch(/✓ \/autopilot\/[0-9a-f-]+\/week 360/);
    expect(said).toMatch(/✓ \/topics 360/);
    expect(said).toMatch(/✓ \/topics\/[0-9a-f-]+\/[0-9a-f-]+ 360/);
    expect(code, said).toBe(0);
  },
);

there(
  "every step of the new channel form fits, and it finds what does not",
  { timeout: 60_000 },
  async () => {
    const next = ".wizard [type=submit]";
    const steps = ["[name=name]:=Rust tips", next, next, next, next];
    const form = await look(
      ...["--pages", "/channels/new", "--sizes", "360", "--themes", "light"],
      ...["--each", "--tap", steps.join(",")],
    );
    expect(form.said.match(/✓/g), form.said).toHaveLength(6);
    expect(form.code).toBe(0);
    // A computer's width has the computer's small buttons: a fault, so a 1.
    const { said, code } = await look(
      ...["--pages", "/settings", "--sizes", "1440", "--themes", "dark"],
    );
    expect(said).toContain("✗ /settings 1440 dark");
    expect(code).toBe(1);
  },
);
