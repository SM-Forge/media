import type { Db } from "../../src/db/client.js";
import { channel, video } from "../../src/db/schema.js";
import { channelInput } from "./fixtures.js";

const topic = { type: "text" as const, text: "Git rebase in 60 seconds" };

/** Two live channels, one archived, and videos with distinct creation times (oldest first). */
export async function seedCatalog(db: Db) {
  const [devShorts, chaine, archived] = await db
    .insert(channel)
    .values([
      { ...channelInput("dev-shorts"), name: "Dev Shorts" },
      {
        ...channelInput("chaine-fr"),
        name: "Chaîne FR",
        language: "fr",
        platforms: ["youtube_shorts"],
      },
      {
        ...channelInput("smoke-test"),
        name: "Smoke test",
        archivedAt: new Date("2026-12-01T00:00:00Z"),
      },
    ])
    .returning();
  const at = (minute: number) =>
    new Date(`2026-12-20T10:${String(minute).padStart(2, "0")}:00Z`);
  const videos = await db
    .insert(video)
    .values([
      {
        channelId: devShorts!.id,
        title: "Git rebase",
        topic,
        createdAt: at(1),
      },
      {
        channelId: chaine!.id,
        title: "Git en français",
        topic,
        status: "done",
        createdAt: at(2),
      },
      {
        channelId: devShorts!.id,
        title: "Git bisect",
        topic,
        status: "rejected",
        createdAt: at(3),
      },
      { channelId: archived!.id, title: "Smoke", topic, createdAt: at(4) },
    ])
    .returning();
  return {
    devShorts: devShorts!,
    chaine: chaine!,
    archived: archived!,
    videos,
  };
}
