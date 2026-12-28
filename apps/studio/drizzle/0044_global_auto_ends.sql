-- V14-8 (ADR-M30): Autopilot takes the place of the switch "Global auto". What it
-- did for a video in work is written down on that video, so it runs on as it did:
-- every step passes, but for the final of a video that was set to start at an hour
-- and keeps it (FR-PL-12). If the switch was off, nothing here changes anything.
UPDATE "video" v
SET "modes" = '{"research":"auto","script":"auto","storyboard":"auto","voice":"auto","preview":"auto","thumbnail":"auto","final":"auto","publish_pack":"auto"}'::jsonb
  || CASE WHEN v."start_at" IS NOT NULL AND v."modes"->>'final' = 'manual'
       THEN '{"final":"manual"}'::jsonb ELSE '{}'::jsonb END
FROM "channel" c, "settings" s
WHERE s."global_auto" AND c."id" = v."channel_id" AND NOT c."sample"
  AND (v."status" = 'in_progress' OR (v."status" = 'done' AND EXISTS (
    SELECT 1 FROM "step" t WHERE t."video_id" = v."id"
      AND t."status" IN ('pending', 'running', 'paused_usage_limit', 'stale')
      AND t."version" = (SELECT max(l."version") FROM "step" l WHERE l."video_id" = t."video_id" AND l."kind" = t."kind"))));--> statement-breakpoint
-- The owner is told once, in the notifications.
INSERT INTO "event" ("type", "actor", "data")
SELECT 'global_auto_changed', 'system', '{"on": false}'::jsonb FROM "settings" WHERE "global_auto";--> statement-breakpoint
UPDATE "settings" SET "global_auto" = false WHERE "global_auto";
