import { expect, test } from "vitest";
import { bufferStory } from "./helpers/buffer-story.js";

// #468 (FR-PO-6): the Studio ends before each of its writes, and starts again.

const { play } = bufferStory();

test(
  "wherever the Studio is cut off: one post, and no draft is left",
  { timeout: 120_000 },
  async () => {
    // The quiet runs after it is out are all the same.
    const ends = (await play()).ends.slice(0, 50);
    expect(ends.length).toBeGreaterThan(20);
    for (const kill of ends) {
      const { buffer, row, mostOnline, drafts } = await play({ kill });
      const its = `ended before step ${kill}`;
      expect(mostOnline, its).toBe(1);
      expect(buffer.sends, its).toBe(1);
      expect(drafts, its).toBe(0);
      expect(row, its).toMatchObject({ remote: "online", doing: null });
    }
  },
);
