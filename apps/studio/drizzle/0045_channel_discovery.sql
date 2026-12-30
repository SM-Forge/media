CREATE TABLE "channel_discovery" (
	"channel_id" uuid PRIMARY KEY NOT NULL,
	"daily_scan" boolean NOT NULL,
	"scan_time" text NOT NULL,
	"result_limit" smallint NOT NULL,
	"eligible_days" smallint NOT NULL,
	"retention_days" smallint NOT NULL,
	"wait_for_search" boolean NOT NULL,
	"older_fallback" boolean NOT NULL,
	"lock_confirmed" boolean NOT NULL,
	CONSTRAINT "channel_discovery_result_limit" CHECK ("channel_discovery"."result_limit" between 1 and 10),
	CONSTRAINT "channel_discovery_days" CHECK ("channel_discovery"."eligible_days" between 1 and "channel_discovery"."retention_days" and "channel_discovery"."retention_days" <= 365)
);
--> statement-breakpoint
ALTER TABLE "channel_discovery" ADD CONSTRAINT "channel_discovery_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;