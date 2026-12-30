ALTER TABLE "channel_discovery" ADD COLUMN "studio_schedule" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- V15-02 wrote 'studio' as the time to say "the Studio's schedule"; the time it
-- replaced is gone, so these get the usual 05:30 (#454).
UPDATE "channel_discovery" SET "studio_schedule" = true, "scan_time" = '05:30' WHERE "scan_time" = 'studio';
