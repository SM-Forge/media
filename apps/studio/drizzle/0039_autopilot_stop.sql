CREATE TABLE "autopilot_start" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"channel_id" uuid,
	"video_id" uuid,
	"started_at" timestamp with time zone NOT NULL,
	"ended" text,
	CONSTRAINT "autopilot_start_video_id_unique" UNIQUE("video_id"),
	CONSTRAINT "autopilot_start_ended" CHECK ("autopilot_start"."ended" in ('failed', 'done'))
);
--> statement-breakpoint
ALTER TABLE "channel_posting" ADD COLUMN "stopped_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel_posting" ADD COLUMN "paused_alone" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_posting" ADD COLUMN "went_on_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "stopped_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "posting_stopped_alone" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "went_on_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "video" ADD COLUMN "by_hand_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "autopilot_channel" ADD COLUMN "failures" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "autopilot_channel" ADD COLUMN "paused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "autopilot_start" ADD CONSTRAINT "autopilot_start_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "autopilot_start" ADD CONSTRAINT "autopilot_start_video_id_video_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."video"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "autopilot_start_at_idx" ON "autopilot_start" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "autopilot_start_channel_idx" ON "autopilot_start" USING btree ("channel_id");--> statement-breakpoint
ALTER TABLE "channel_posting" ADD CONSTRAINT "channel_posting_stop_pauses" CHECK ("channel_posting"."stopped_at" is null or "channel_posting"."paused");--> statement-breakpoint
ALTER TABLE "settings" ADD CONSTRAINT "settings_stop_stops_posting" CHECK ("settings"."stopped_at" is null or "settings"."posting_stopped");