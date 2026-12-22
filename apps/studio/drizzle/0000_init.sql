CREATE TYPE "public"."asset_kind" AS ENUM('reference', 'voice_sample', 'brand', 'channel_export', 'voice_take', 'frames', 'final', 'publish_pack');--> statement-breakpoint
CREATE TYPE "public"."language" AS ENUM('en', 'fr');--> statement-breakpoint
CREATE TYPE "public"."library_item_kind" AS ENUM('scene', 'font', 'icon', 'music', 'sfx', 'caption_style', 'palette', 'prompt');--> statement-breakpoint
CREATE TYPE "public"."library_scope" AS ENUM('global', 'channel');--> statement-breakpoint
CREATE TYPE "public"."mode" AS ENUM('manual', 'auto');--> statement-breakpoint
CREATE TYPE "public"."step_kind" AS ENUM('topic', 'research', 'script', 'storyboard', 'voice', 'preview', 'final', 'publish_pack');--> statement-breakpoint
CREATE TYPE "public"."step_status" AS ENUM('pending', 'running', 'waiting_owner', 'approved', 'failed', 'paused_usage_limit', 'stale');--> statement-breakpoint
CREATE TYPE "public"."ttl_class" AS ENUM('keep', '14d', '60d');--> statement-breakpoint
CREATE TYPE "public"."video_status" AS ENUM('in_progress', 'done', 'rejected');--> statement-breakpoint
CREATE TABLE "asset" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "asset_kind" NOT NULL,
	"object_key" text NOT NULL,
	"ttl_class" "ttl_class" NOT NULL,
	"bytes" bigint NOT NULL,
	"sha256" text NOT NULL,
	"mime" text NOT NULL,
	"verified_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"video_id" uuid,
	"channel_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_object_key_unique" UNIQUE("object_key"),
	CONSTRAINT "asset_bytes_positive" CHECK ("asset"."bytes" > 0),
	CONSTRAINT "asset_keep_never_expires" CHECK ("asset"."ttl_class" <> 'keep' OR "asset"."expires_at" IS NULL)
);
--> statement-breakpoint
CREATE TABLE "channel" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"language" "language" NOT NULL,
	"platforms" text[] NOT NULL,
	"brand_kit" jsonb NOT NULL,
	"style_md" text DEFAULT '' NOT NULL,
	"cta_keyword" text NOT NULL,
	"voice" jsonb NOT NULL,
	"avatar" jsonb,
	"agent_order" text[] NOT NULL,
	"default_modes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"topic_sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "library_item" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope" "library_scope" NOT NULL,
	"channel_id" uuid,
	"kind" "library_item_kind" NOT NULL,
	"key" text NOT NULL,
	"version" integer NOT NULL,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"asset_id" uuid,
	"licence" text NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "library_item_identity" UNIQUE NULLS NOT DISTINCT("scope","channel_id","kind","key","version"),
	CONSTRAINT "library_item_version_positive" CHECK ("library_item"."version" >= 1),
	CONSTRAINT "library_item_scope_channel" CHECK (("library_item"."scope" = 'global' AND "library_item"."channel_id" IS NULL) OR ("library_item"."scope" = 'channel' AND "library_item"."channel_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"global_auto" boolean DEFAULT false NOT NULL,
	"ttl" jsonb DEFAULT '{"14d":14,"60d":60}'::jsonb NOT NULL,
	"telegram_chat_ref" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "settings_single_row" CHECK ("settings"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "step" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"video_id" uuid NOT NULL,
	"kind" "step_kind" NOT NULL,
	"version" integer NOT NULL,
	"status" "step_status" DEFAULT 'pending' NOT NULL,
	"mode_override" "mode",
	"input" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"output" jsonb,
	"comment" text,
	"rationale" text,
	"stale" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "step_identity" UNIQUE("video_id","kind","version"),
	CONSTRAINT "step_version_positive" CHECK ("step"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "video" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_id" uuid NOT NULL,
	"title" text NOT NULL,
	"topic" jsonb NOT NULL,
	"status" "video_status" DEFAULT 'in_progress' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "asset" ADD CONSTRAINT "asset_video_id_video_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."video"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset" ADD CONSTRAINT "asset_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "library_item" ADD CONSTRAINT "library_item_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "library_item" ADD CONSTRAINT "library_item_asset_id_asset_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."asset"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "step" ADD CONSTRAINT "step_video_id_video_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."video"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "video" ADD CONSTRAINT "video_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "asset_expires_at_idx" ON "asset" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "asset_video_id_idx" ON "asset" USING btree ("video_id");--> statement-breakpoint
CREATE INDEX "video_channel_id_idx" ON "video" USING btree ("channel_id","created_at");