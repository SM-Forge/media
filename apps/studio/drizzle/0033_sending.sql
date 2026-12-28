CREATE TABLE "posting_run" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"seen_at" timestamp with time zone NOT NULL,
	"away_from" timestamp with time zone,
	"away_to" timestamp with time zone,
	"silent" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "posting_run_single_row" CHECK ("posting_run"."id" = 1)
);
--> statement-breakpoint
ALTER TABLE "account" ADD COLUMN "closing_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "asset" ADD COLUMN "kept_for_post" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "post" ADD COLUMN "remote" text;--> statement-breakpoint
ALTER TABLE "post" ADD COLUMN "doing" text;--> statement-breakpoint
ALTER TABLE "post" ADD COLUMN "called_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "post" ADD COLUMN "busy_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "post" ADD COLUMN "busy_key" uuid;--> statement-breakpoint
ALTER TABLE "post" ADD COLUMN "remote_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "post" ADD COLUMN "remote_texts" text;--> statement-breakpoint
ALTER TABLE "post" ADD COLUMN "looked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "post" ADD COLUMN "cover_asset_id" uuid;--> statement-breakpoint
ALTER TABLE "post" ADD COLUMN "upload_key" uuid;--> statement-breakpoint
ALTER TABLE "post" ADD COLUMN "upload_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "post" ADD COLUMN "upload_tries" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "post" ADD COLUMN "problem" text;--> statement-breakpoint
ALTER TABLE "post" ADD COLUMN "stuck_at" timestamp with time zone;