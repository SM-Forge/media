-- V11-01d (#103): the owner dropped subreddits from the trend sources
-- (PRD FR-TP-2). The schema no longer accepts the `subreddit` type, so the
-- saved data loses it too.
-- Channels keep their other sources.
UPDATE "channel"
SET "topic_sources" = COALESCE(
  (SELECT jsonb_agg(s) FROM jsonb_array_elements("topic_sources") AS s
   WHERE s->>'type' <> 'subreddit'),
  '[]'::jsonb)
WHERE "topic_sources" @> '[{"type":"subreddit"}]'::jsonb;
--> statement-breakpoint
-- Suggestions that came from Reddit go; a used one's video keeps its keys, so
-- later scans still skip that item.
DELETE FROM "trend_topic" WHERE "source"->>'type' = 'subreddit';
--> statement-breakpoint
-- Scan inputs and source reports lose their Reddit entries.
UPDATE "trend_scan"
SET "input" = jsonb_set("input", '{sources}', COALESCE(
  (SELECT jsonb_agg(s) FROM jsonb_array_elements("input"->'sources') AS s
   WHERE s->>'type' <> 'subreddit'),
  '[]'::jsonb))
WHERE "input"->'sources' @> '[{"type":"subreddit"}]'::jsonb;
--> statement-breakpoint
UPDATE "trend_scan"
SET "sources" = COALESCE(
  (SELECT jsonb_agg(r) FROM jsonb_array_elements("sources") AS r
   WHERE r->'source'->>'type' <> 'subreddit'),
  '[]'::jsonb)
WHERE "sources" @> '[{"source":{"type":"subreddit"}}]'::jsonb;
--> statement-breakpoint
-- A scan that is not finished and had only Reddit has nothing left to fetch.
UPDATE "trend_scan"
SET "status" = 'failed',
    "failure" = '{"reason":"error","detail":"its only sources were subreddits, which are no longer supported (V11-01d)"}'::jsonb,
    "completed_at" = now()
WHERE "status" IN ('queued', 'running', 'paused_usage_limit')
  AND jsonb_array_length("input"->'sources') = 0;
