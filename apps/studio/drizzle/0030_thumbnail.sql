ALTER TYPE "public"."asset_kind" ADD VALUE 'thumbnail';--> statement-breakpoint
ALTER TYPE "public"."asset_kind" ADD VALUE 'thumbnail_jpeg';--> statement-breakpoint
ALTER TYPE "public"."step_kind" ADD VALUE 'thumbnail' BEFORE 'final';