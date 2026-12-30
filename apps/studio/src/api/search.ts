import {
  FOLD_FROM,
  FOLD_TO,
  SEARCH_LIMIT,
  SearchQuery,
  searchWords,
  type ScriptOutput,
  type SearchResults,
} from "@media/schema";
import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { Db } from "../db/client.js";
import { channel, step, trendTopic, video } from "../db/schema.js";
import { RejectedError } from "../errors.js";
import { need } from "./errors.js";
import { topicVisible } from "../trends/eligibility.js";
import { topicText } from "../trends/library.js";

/** Every word is in the text, whatever the case and the accents. */
export function has(text: SQL, words: readonly string[]): SQL | undefined {
  const folded = sql`lower(translate(${text}, ${FOLD_FROM}, ${FOLD_TO}))`;
  return and(
    ...words.map(
      (w) => sql`${folded} like ${`%${w.replace(/[\\%_]/g, "\\$&")}%`}`,
    ),
  );
}

async function search(db: Db, words: string[]): Promise<SearchResults> {
  const topic = sql`concat_ws(' ', ${video.title}, ${video.topic} ->> 'text', ${video.topic} ->> 'url', ${video.topic} ->> 'repo')`;
  const scripts = db
    .selectDistinctOn([step.videoId], {
      videoId: step.videoId,
      output: step.output,
    })
    .from(step)
    .where(eq(step.kind, "script"))
    .orderBy(step.videoId, desc(step.version))
    .as("scripts");
  const line = sql`section.value ->> 'text'`;
  const [videos, lines, topics] = await Promise.all([
    db
      .select({
        videoId: video.id,
        channelId: video.channelId,
        title: video.title,
        status: video.status,
      })
      .from(video)
      .where(has(topic, words))
      .orderBy(desc(video.createdAt), desc(video.id))
      .limit(SEARCH_LIMIT),
    db
      .select({
        videoId: video.id,
        channelId: video.channelId,
        videoTitle: video.title,
        index: sql<number>`(section.ordinality - 1)::int`,
        kind: sql<
          ScriptOutput["sections"][number]["kind"]
        >`section.value ->> 'kind'`,
        text: sql<string>`${line}`,
      })
      .from(scripts)
      .innerJoin(video, eq(video.id, scripts.videoId))
      // A step has no output while its job runs: no sections, no lines.
      .innerJoin(
        sql`jsonb_array_elements(coalesce(${scripts.output} -> 'sections', '[]'::jsonb)) with ordinality as section(value, ordinality)`,
        has(line, words)!,
      )
      .orderBy(desc(video.createdAt), desc(video.id), sql`section.ordinality`)
      .limit(SEARCH_LIMIT),
    // Every topic the library lists, of every search and state.
    db
      .select({
        topicId: trendTopic.id,
        channelId: trendTopic.channelId,
        channelName: channel.name,
        title: trendTopic.title,
        score: trendTopic.score,
        status: trendTopic.status,
      })
      .from(trendTopic)
      .innerJoin(channel, eq(channel.id, trendTopic.channelId))
      .where(
        and(
          topicVisible(new Date()),
          has(
            topicText(
              sql`${trendTopic.title}`,
              sql`${trendTopic.angle}`,
              sql`${trendTopic.why}`,
              sql`${trendTopic.source}`,
            ),
            words,
          ),
        ),
      )
      .orderBy(desc(trendTopic.score), trendTopic.id)
      .limit(SEARCH_LIMIT),
  ]);
  return { videos, lines, topics };
}

/** PRD FR-UI-6: search the content: titles, topics and script lines. */
export function registerSearchRoutes(
  app: FastifyInstance,
  deps: { db: Db | undefined },
): void {
  app.get("/api/search", async (request): Promise<SearchResults> => {
    const query = SearchQuery.safeParse(request.query);
    if (!query.success)
      throw new RejectedError("invalid query", query.error.issues);
    return search(need(deps.db, "the database"), searchWords(query.data.q));
  });
}
