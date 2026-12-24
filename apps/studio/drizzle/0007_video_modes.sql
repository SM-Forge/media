ALTER TABLE "video" ADD COLUMN "modes" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
-- V12-06a (#153): a step's own mode moves to its video, so the owner can set
-- it before the step starts. The latest version of each step held it.
UPDATE "video" SET "modes" = own."modes"
FROM (
  SELECT "video_id", jsonb_object_agg("kind", "mode_override") AS "modes"
  FROM (
    SELECT DISTINCT ON ("video_id", "kind") "video_id", "kind", "mode_override"
    FROM "step"
    ORDER BY "video_id", "kind", "version" DESC
  ) AS latest
  WHERE "mode_override" IS NOT NULL
  GROUP BY "video_id"
) AS own
WHERE own."video_id" = "video"."id";--> statement-breakpoint
ALTER TABLE "step" DROP COLUMN "mode_override";--> statement-breakpoint
DROP TYPE "public"."mode";
