ALTER TABLE "account" ADD COLUMN "picture_asset_id" uuid;--> statement-breakpoint
ALTER TABLE "channel" ADD COLUMN "picture_asset_id" uuid;--> statement-breakpoint
ALTER TABLE "channel" ADD COLUMN "picture_source" text;