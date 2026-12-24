CREATE TABLE "post" (
	"video_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"planned_at" timestamp with time zone NOT NULL,
	"noticed_at" timestamp with time zone,
	"reminded_at" timestamp with time zone,
	"posted_at" timestamp with time zone,
	"link" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "post_video_id_platform_pk" PRIMARY KEY("video_id","platform"),
	CONSTRAINT "post_link_when_posted" CHECK ("post"."link" IS NULL OR "post"."posted_at" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "post_reminders" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "post" ADD CONSTRAINT "post_video_id_video_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."video"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "post_planned_at_idx" ON "post" USING btree ("planned_at");