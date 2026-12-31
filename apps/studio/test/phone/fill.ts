import {
  account,
  channelReference,
  post,
  trendScan,
  trendTopic,
  video,
} from "../../src/db/schema.js";
import { NEW_CHANNEL } from "../../src/web/channel-form.js";
import { soundChoice } from "../helpers/sounds.js";
import { addMany, addPosted } from "../helpers/statistics-world.js";
import { styleOutput } from "../helpers/style.js";
import type { Lab } from "./browser.js";

/** Something on every page, with words that are long and hard to break. */
export async function fill(lab: Lab) {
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
  return channelId;
}
