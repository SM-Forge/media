import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { build } from "vite";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  account,
  channelReference,
  post,
  trendScan,
  trendTopic,
  video,
} from "../../src/db/schema.js";
import { NEW_CHANNEL } from "../../src/web/channel-form.js";
import { startLab } from "../helpers/lab.js";
import { soundChoice } from "../helpers/sounds.js";
import { addMany, addPosted } from "../helpers/statistics-world.js";
import { styleOutput } from "../helpers/style.js";

// PRD FR-UI-12: no page scrolls sideways on a phone. check.ts opens every page
// in a real browser, since jsdom has no layout. GitHub's runners have Chrome;
// elsewhere, CHROME says where one is, and without it the test is skipped.

const chrome =
  process.env.CHROME ??
  ["/usr/bin/google-chrome"].find((path) => existsSync(path));
const run = promisify(execFile);

let lab: Awaited<ReturnType<typeof startLab>>;
let web: string;

beforeAll(async () => {
  if (!chrome) return;
  web = mkdtempSync(join(tmpdir(), "media-phone-"));
  lab = await startLab();
  await build({
    root: fileURLToPath(new URL("../..", import.meta.url)),
    logLevel: "error",
    build: { outDir: web, emptyOutDir: true },
  });
  await fill();
}, 60_000);
afterAll(async () => {
  if (web) rmSync(web, { recursive: true, force: true });
  await lab?.stop();
});

/** Something on every page, with words that are long and hard to break. */
async function fill() {
  const { api, db } = lab;
  await api.addSample();
  const { id: channelId } = await api.createChannel({
    ...NEW_CHANNEL,
    slug: "long-words",
    name: "Aaa Internationalisierungsmöglichkeiten",
    ctaKeyword: "INTERNATIONALISATION",
  });
  for (const [i, measures] of styleOutput().measures.entries()) {
    const name = `a_reference_video_with_a_long_name_${i}.mp4`;
    const file = new Blob([name], { type: "video/mp4" });
    const assetId = await api.uploadAsset("reference", file);
    await db
      .insert(channelReference)
      .values({ assetId, channelId, name, measures });
  }
  // Posting hours, and two posts the Studio is to make: one waits for a yes.
  const platforms = ["instagram", "youtube_shorts"] as const;
  await db.insert(account).values(
    platforms.map((platform) => ({
      channelId,
      platform,
      externalId: `account-${platform}`,
      name: "Internationalisierungsmöglichkeiten",
      sealed: "sealed",
      state: "connected" as const,
      connectedAt: new Date(),
      checkedAt: new Date(),
    })),
  );
  await api.changePosting(channelId, {
    hours: [{ time: "18:00", days: [1, 2, 3, 4, 5, 6, 7] }],
    timeZone: "America/Argentina/ComodRivadavia",
    before: "yes",
    noticeHours: 4,
    lateHours: 3,
  });
  for (const hours of [1, 26]) {
    const title = `Donaudampfschifffahrtsgesellschaft number ${hours}`;
    const [v] = await db
      .insert(video)
      .values({
        channelId,
        title,
        topic: { type: "text", text: title },
        status: "done",
      })
      .returning();
    await db.insert(post).values(
      platforms.map((platform) => ({
        videoId: v!.id,
        channelId,
        platform,
        plannedAt: new Date(Date.now() + hours * 3_600_000),
        state: "planned" as const,
      })),
    );
  }
  // Found topics with words that are hard to break: the library and its page.
  const [scan] = await db
    .insert(trendScan)
    .values({
      channelId,
      date: new Date().toISOString().slice(0, 10),
      status: "done",
      input: {} as never,
      completedAt: new Date(),
    })
    .returning();
  const long = "Rindfleischetikettierungsueberwachungsaufgabenuebertragung";
  await db.insert(trendTopic).values({
    scanId: scan!.id,
    channelId,
    rank: 1,
    title: `${long} ${long}`,
    url: `https://example.org/${long}${long}`,
    source: { type: "hacker_news" },
    signal: long,
    score: 90,
    why: long,
    angle: long,
    keys: [`title:${long}`],
  });
  // A channel with numbers: the charts and the tables of the statistics.
  await addMany(db, channelId, 21);
  await addPosted(db, channelId, {
    title: "Donaudampfschifffahrtsgesellschaftskapitän",
    age: 9,
    until: 5,
    times: 1000,
    problem: "gone",
  });
  await api.createVoice({
    name: "The voice of Internationalisierungsmöglichkeiten",
    language: "en",
    voice: NEW_CHANNEL.voice,
    takeIds: [],
  });
  // One blind test that waits for a vote, and one with its result.
  for (const voted of [false, true]) {
    const { id } = await api.createBlindTest({
      language: "en",
      entries: [{ libraryVoice: "af_heart" }, { libraryVoice: "bm_george" }],
      sentences: ["Donaudampfschifffahrtsgesellschaft, said aloud."],
    });
    await lab.speak();
    await lab.speak();
    if (voted) await api.voteBlind(id, { round: 0, vote: "a" });
  }
  const { sound, title, collection, source, licence, credit, page } =
    soundChoice("cc0-a-key", {
      title: "sfx100v2_a_very_long_title_without_any_space_01",
    });
  await api.banSound({
    about: { sound, title, collection, source, licence, credit, page },
    banned: true,
  });
}

/** What it says, and the code it ends with. */
async function look(...args: string[]) {
  const { port } = lab.app.server.address() as AddressInfo;
  return run(process.execPath, [
    "--experimental-strip-types",
    fileURLToPath(new URL("check.ts", import.meta.url)),
    ...["--chrome", chrome!, "--web", web],
    ...["--api", `http://127.0.0.1:${port}`],
    ...args,
  ]).then(
    ({ stdout }) => ({ code: 0, said: stdout }),
    (error: { code: number; stdout: string; stderr: string }) => ({
      code: error.code,
      said: error.stdout + error.stderr,
    }),
  );
}

const there = test.skipIf(!chrome && !process.env.CI);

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
