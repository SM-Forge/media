CREATE TABLE "avatar_version" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"avatar" jsonb NOT NULL,
	"approved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "avatar_version_identity" UNIQUE("channel_id","version"),
	CONSTRAINT "avatar_version_positive" CHECK ("avatar_version"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "avatar_version" ADD CONSTRAINT "avatar_version_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- An avatar set before the designer is the owner's choice already: version 1, approved.
INSERT INTO "avatar_version" ("channel_id", "version", "avatar", "approved_at")
SELECT "id", 1, "avatar", now() FROM "channel" WHERE jsonb_typeof("avatar") = 'object';
