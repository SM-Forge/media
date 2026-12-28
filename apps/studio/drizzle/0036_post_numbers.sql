CREATE TABLE "account_followers" (
	"channel_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"external_id" text NOT NULL,
	"day" date NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"followers" bigint,
	CONSTRAINT "account_followers_channel_id_platform_external_id_day_pk" PRIMARY KEY("channel_id","platform","external_id","day")
);
--> statement-breakpoint
CREATE TABLE "post_numbers" (
	"video_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"source" text NOT NULL,
	"external_id" text NOT NULL,
	"ref" text,
	"next_at" timestamp with time zone,
	"read_at" timestamp with time zone,
	"views" bigint,
	"likes" bigint,
	"comments" bigint,
	"shares" bigint,
	"saves" bigint,
	"average_watch_ms" bigint,
	"after_3s" real,
	"final" boolean DEFAULT false NOT NULL,
	"watching" real[],
	"older" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"problem" text,
	CONSTRAINT "post_numbers_video_id_platform_pk" PRIMARY KEY("video_id","platform")
);
--> statement-breakpoint
CREATE TABLE "post_numbers_day" (
	"video_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"day" date NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"views" bigint,
	"likes" bigint,
	"comments" bigint,
	"shares" bigint,
	"saves" bigint,
	"average_watch_ms" bigint,
	"after_3s" real,
	"final" boolean DEFAULT false NOT NULL,
	CONSTRAINT "post_numbers_day_video_id_platform_day_pk" PRIMARY KEY("video_id","platform","day")
);
--> statement-breakpoint
ALTER TABLE "account" ADD COLUMN "followers_next_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "account" ADD COLUMN "numbers_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "account_followers" ADD CONSTRAINT "account_followers_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_numbers" ADD CONSTRAINT "post_numbers_post_fk" FOREIGN KEY ("video_id","platform") REFERENCES "public"."post"("video_id","platform") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_numbers_day" ADD CONSTRAINT "post_numbers_day_numbers_fk" FOREIGN KEY ("video_id","platform") REFERENCES "public"."post_numbers"("video_id","platform") ON DELETE cascade ON UPDATE no action;