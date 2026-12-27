CREATE TABLE "account" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"external_id" text NOT NULL,
	"name" text NOT NULL,
	"sealed" text NOT NULL,
	"ends_at" timestamp with time zone,
	"state" text DEFAULT 'connected' NOT NULL,
	"connected_at" timestamp with time zone NOT NULL,
	"checked_at" timestamp with time zone NOT NULL,
	CONSTRAINT "account_channel_platform" UNIQUE("channel_id","platform")
);
--> statement-breakpoint
CREATE TABLE "channel_posting" (
	"channel_id" uuid PRIMARY KEY NOT NULL,
	"hours" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"time_zone" text DEFAULT 'UTC' NOT NULL,
	"before" text DEFAULT 'yes' NOT NULL,
	"notice_hours" smallint DEFAULT 4 NOT NULL,
	"late_hours" smallint DEFAULT 3 NOT NULL,
	"ai_label" boolean DEFAULT true NOT NULL,
	"paused" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
ALTER TABLE "post" ADD COLUMN "state" text DEFAULT 'hand' NOT NULL;--> statement-breakpoint
ALTER TABLE "post" ADD COLUMN "approved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "post" ADD COLUMN "remote_ref" text;--> statement-breakpoint
ALTER TABLE "post" ADD COLUMN "sealed_upload" text;--> statement-breakpoint
ALTER TABLE "post" ADD COLUMN "tries" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "post" ADD COLUMN "retry_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "post" ADD COLUMN "story" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "posting_stopped" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_posting" ADD CONSTRAINT "channel_posting_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;