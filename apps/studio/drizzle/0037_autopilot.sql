CREATE TABLE "autopilot" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"daily_max" smallint DEFAULT 2 NOT NULL,
	"week_share" smallint DEFAULT 70 NOT NULL,
	CONSTRAINT "autopilot_single_row" CHECK ("autopilot"."id" = 1),
	CONSTRAINT "autopilot_daily_max" CHECK ("autopilot"."daily_max" between 1 and 3),
	CONSTRAINT "autopilot_week_share" CHECK ("autopilot"."week_share" between 30 and 90)
);
--> statement-breakpoint
CREATE TABLE "autopilot_channel" (
	"channel_id" uuid PRIMARY KEY NOT NULL,
	"switched_on" boolean DEFAULT false NOT NULL,
	"mode" text DEFAULT 'show' NOT NULL,
	"changes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "autopilot_channel_mode" CHECK ("autopilot_channel"."mode" in ('ask', 'show', 'full'))
);
--> statement-breakpoint
CREATE TABLE "autopilot_decision" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"channel_id" uuid,
	"video_id" uuid,
	"topic_id" uuid,
	"hour" timestamp with time zone,
	"kind" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "autopilot_channel" ADD CONSTRAINT "autopilot_channel_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "autopilot_decision" ADD CONSTRAINT "autopilot_decision_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "autopilot_decision" ADD CONSTRAINT "autopilot_decision_video_id_video_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."video"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "autopilot_decision" ADD CONSTRAINT "autopilot_decision_topic_id_trend_topic_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."trend_topic"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "autopilot_decision_channel_idx" ON "autopilot_decision" USING btree ("channel_id","id");--> statement-breakpoint
CREATE INDEX "autopilot_decision_video_idx" ON "autopilot_decision" USING btree ("video_id","id");--> statement-breakpoint
CREATE INDEX "autopilot_decision_topic_idx" ON "autopilot_decision" USING btree ("topic_id");