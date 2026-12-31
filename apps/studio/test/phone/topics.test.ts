import { afterAll, beforeAll, expect } from "vitest";
import { trendScan, trendTopic } from "../../src/db/schema.js";
import { NEW_CHANNEL } from "../../src/web/channel-form.js";
import { chrome, openStudio, there, type Lab } from "./browser.js";

// #462: Topics from a small phone to a desktop, with the longest words it can
// meet, in a real browser (check.ts), since jsdom has no layout.

const LONG = "Donaudampfschifffahrtsgesellschaftskapitaensmuetze";

let studio: Awaited<ReturnType<typeof openStudio>>;
let list: string;
let one: string;
const look = (...args: string[]) => studio.look("--themes", "dark", ...args);

beforeAll(async () => {
  if (chrome) studio = await openStudio(fill);
}, 60_000);
afterAll(() => studio?.close());

async function fill(lab: Lab) {
  const { api, db } = lab;
  const channels = [];
  for (const [i, name] of [LONG, "Short"].entries())
    channels.push(
      await api.createChannel({
        ...NEW_CHANNEL,
        ...{ slug: `topics-${i}`, name, ctaKeyword: "TOPICS" },
      }),
    );
  const channelId = channels[0]!.id;
  const [scan] = await db
    .insert(trendScan)
    .values({
      ...{ channelId, status: "done", input: {} as never },
      date: new Date().toISOString().slice(0, 10),
      completedAt: new Date(),
      sources: [
        {
          source: { type: "hacker_news" },
          ...{ status: "failed", items: 0 },
          detail: `https://example.org/${LONG}${LONG}${LONG}`,
        },
      ],
    })
    .returning();
  const [topic] = await db
    .insert(trendTopic)
    .values({
      ...{ scanId: scan!.id, channelId, rank: 1, score: 90 },
      title: "How deep sea creatures make their own light",
      ...{ url: "https://example.org/a", signal: "12 points" },
      source: { type: "hacker_news" },
      ...{ why: "Because.", angle: "Show it.", keys: ["light"] },
    })
    .returning();
  list = `/topics?channel=${channelId}`;
  one = `/topics/${channelId}/${topic!.id}`;
}

there(
  "nothing of Topics is wider than the window or squeezed to nothing",
  { timeout: 90_000 },
  async () => {
    expect(chrome, "CI needs a Chrome").toBeTruthy();
    const { said, code } = await look(
      ...["--pages", `${list},${one}`, "--sizes", "320,390,768,900,1440"],
      ...["--only", "sideways,squeezed"],
    );
    expect(said.match(/✓/g), said).toHaveLength(10);
    expect(code, said).toBe(0);
  },
);

there(
  "a day's header is large enough for a finger",
  { timeout: 60_000 },
  async () => {
    const { said, code } = await look(
      ...["--pages", list, "--sizes", "320,390", "--only", "small"],
      ...["--in", ".topic-group h2, .topic-tabs"],
    );
    expect(code, said).toBe(0);
  },
);
