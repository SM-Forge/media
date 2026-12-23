CREATE TYPE "public"."topic_status" AS ENUM('new', 'used', 'dismissed');--> statement-breakpoint
CREATE TYPE "public"."trend_scan_status" AS ENUM('queued', 'running', 'paused_usage_limit', 'done', 'failed');--> statement-breakpoint
CREATE TABLE "trend_scan" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_id" uuid NOT NULL,
	"date" date NOT NULL,
	"status" "trend_scan_status" DEFAULT 'queued' NOT NULL,
	"input" jsonb NOT NULL,
	"candidates" integer,
	"sources" jsonb,
	"failure" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "trend_topic" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scan_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"rank" integer NOT NULL,
	"title" text NOT NULL,
	"url" text NOT NULL,
	"source" jsonb NOT NULL,
	"signal" text NOT NULL,
	"published_at" timestamp with time zone,
	"score" smallint NOT NULL,
	"why" text NOT NULL,
	"angle" text NOT NULL,
	"keys" text[] NOT NULL,
	"status" "topic_status" DEFAULT 'new' NOT NULL,
	"video_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trend_topic_rank" UNIQUE("scan_id","rank"),
	CONSTRAINT "trend_topic_score_range" CHECK ("trend_topic"."score" BETWEEN 0 AND 100)
);
--> statement-breakpoint
ALTER TABLE "channel" ADD COLUMN "topic_brief" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "trend_scan" ADD CONSTRAINT "trend_scan_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trend_topic" ADD CONSTRAINT "trend_topic_scan_id_trend_scan_id_fk" FOREIGN KEY ("scan_id") REFERENCES "public"."trend_scan"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trend_topic" ADD CONSTRAINT "trend_topic_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trend_topic" ADD CONSTRAINT "trend_topic_video_id_video_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."video"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "trend_scan_channel_idx" ON "trend_scan" USING btree ("channel_id","created_at");--> statement-breakpoint
CREATE INDEX "trend_topic_channel_idx" ON "trend_topic" USING btree ("channel_id","created_at");