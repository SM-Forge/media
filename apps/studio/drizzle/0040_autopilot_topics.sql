CREATE TABLE "autopilot_mark" (
	"channel_id" uuid NOT NULL,
	"text" text NOT NULL,
	"mark" jsonb NOT NULL,
	CONSTRAINT "autopilot_mark_channel_id_text_pk" PRIMARY KEY("channel_id","text")
);
--> statement-breakpoint
ALTER TABLE "trend_topic" ADD COLUMN "mark" jsonb;--> statement-breakpoint
ALTER TABLE "autopilot_mark" ADD CONSTRAINT "autopilot_mark_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;