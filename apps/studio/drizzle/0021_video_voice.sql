ALTER TABLE "video" ADD COLUMN "voice" jsonb;--> statement-breakpoint
ALTER TABLE "video" ADD COLUMN "voice_version_id" uuid;--> statement-breakpoint
ALTER TABLE "video" ADD CONSTRAINT "video_voice_version_id_voice_version_id_fk" FOREIGN KEY ("voice_version_id") REFERENCES "public"."voice_version"("id") ON DELETE set null ON UPDATE no action;