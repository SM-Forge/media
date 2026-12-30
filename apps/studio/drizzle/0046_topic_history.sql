CREATE TABLE "topic_history" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"channel_id" uuid NOT NULL,
	"topic_id" uuid NOT NULL,
	"video_id" uuid,
	"kind" text NOT NULL,
	"actor" text NOT NULL,
	"agent" text,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "trend_topic" ADD COLUMN "summary" text;--> statement-breakpoint
ALTER TABLE "trend_topic" ADD COLUMN "scoring" jsonb;--> statement-breakpoint
ALTER TABLE "topic_history" ADD CONSTRAINT "topic_history_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "topic_history" ADD CONSTRAINT "topic_history_topic_id_trend_topic_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."trend_topic"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "topic_history_channel_idx" ON "topic_history" USING btree ("channel_id","at","id");--> statement-breakpoint
CREATE INDEX "topic_history_topic_idx" ON "topic_history" USING btree ("topic_id","at","id");--> statement-breakpoint
CREATE INDEX "topic_history_video_idx" ON "topic_history" USING btree ("video_id","at","id");--> statement-breakpoint
CREATE INDEX "trend_topic_video_idx" ON "trend_topic" USING btree ("video_id");--> statement-breakpoint
-- V15-04: only what is known. A topic's finding and score are dated by its row;
-- the rest is copied from the records that name it, or its video while that is
-- still there. Dismissals with no record of their topic stay a status only.
INSERT INTO "topic_history" ("at", "channel_id", "topic_id", "video_id", "kind", "actor", "agent", "data")
SELECT * FROM (
	SELECT t."created_at" AS "at", t."channel_id", t."id", NULL::uuid, 'discovered', 'worker', NULL::text,
		jsonb_build_object('rank', t."rank")
	FROM "trend_topic" t
	UNION ALL
	SELECT t."created_at", t."channel_id", t."id", NULL, 'scored', 'agent', NULL,
		jsonb_build_object('score', t."score")
	FROM "trend_topic" t
	UNION ALL
	SELECT e."at", t."channel_id", t."id", e."video_id",
		e."type", e."actor", e."agent",
		e."data" || CASE WHEN e."step_kind" IS NULL THEN '{}'::jsonb
			ELSE jsonb_build_object('stepKind', e."step_kind") END
	FROM "event" e
	JOIN "trend_topic" t ON t."video_id" = e."video_id"
	WHERE e."type" IN ('video_created', 'video_start_moved', 'video_started', 'step_approved', 'video_done',
		'video_rejected', 'step_failed', 'post_planned', 'post_moved', 'post_removed', 'post_stopped',
		'post_published', 'post_failed', 'post_asked', 'post_stuck')
	UNION ALL
	SELECT d."at", t."channel_id", t."id", d."video_id",
		CASE d."kind" WHEN 'topic_refused' THEN 'dismissed' ELSE 'chosen' END,
		'owner', NULL, '{}'::jsonb
	FROM "autopilot_decision" d
	JOIN "trend_topic" t ON t."id" = d."topic_id"
	WHERE d."kind" IN ('topic_refused', 'topic_chosen')
	UNION ALL
	SELECT d."at", t."channel_id", t."id", d."video_id", 'declined', 'owner', NULL, '{}'::jsonb
	FROM "autopilot_decision" d
	JOIN "trend_topic" t ON t."video_id" = d."video_id"
	WHERE d."kind" = 'declined'
	UNION ALL
	-- A yes of the Autopilot's page or of Telegram, also for posts done by hand.
	SELECT d."at", t."channel_id", t."id", d."video_id", 'post_approved', 'owner', NULL, '{}'::jsonb
	FROM "autopilot_decision" d
	JOIN "trend_topic" t ON t."video_id" = d."video_id"
	WHERE d."kind" = 'approved'
	UNION ALL
	-- What a post's own story says of the owner; not a yes counted above.
	SELECT s."at", t."channel_id", t."id", s."video_id",
		CASE s."what" WHEN 'approved' THEN 'post_approved' ELSE 'post_by_hand' END,
		'owner', NULL, jsonb_build_object('platforms', jsonb_agg(s."platform"))
	FROM (
		SELECT p."video_id", p."platform", line->>'what' AS "what", (line->>'at')::timestamptz AS "at"
		FROM "post" p, jsonb_array_elements(p."story") AS line
		WHERE line->>'what' IN ('approved', 'left_to_owner')
	) s
	JOIN "trend_topic" t ON t."video_id" = s."video_id"
	WHERE s."what" <> 'approved' OR NOT EXISTS (
		SELECT 1 FROM "autopilot_decision" d
		WHERE d."video_id" = s."video_id" AND d."kind" = 'approved'
			AND d."at" BETWEEN s."at" - interval '1 minute' AND s."at" + interval '1 minute'
	)
	GROUP BY s."video_id", s."what", s."at", t."channel_id", t."id"
) AS known
ORDER BY "at";
