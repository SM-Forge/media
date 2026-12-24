CREATE TABLE "voice_sample" (
	"asset_id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"duration_ms" integer NOT NULL,
	"quality" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "voice_sample" ADD CONSTRAINT "voice_sample_asset_id_asset_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."asset"("id") ON DELETE cascade ON UPDATE no action;