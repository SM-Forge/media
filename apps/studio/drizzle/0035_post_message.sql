CREATE TABLE "post_message" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"about" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"platforms" jsonb NOT NULL,
	"seen" jsonb NOT NULL,
	"title" text NOT NULL,
	"channel_id" uuid NOT NULL,
	"message_id" bigint,
	"shown" jsonb,
	"muted" boolean NOT NULL,
	"done_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "posting_run" ADD COLUMN "heard_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "post_message_open_once" ON "post_message" USING btree ("kind","about","at") WHERE "post_message"."done_at" is null;