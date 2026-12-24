CREATE TABLE "event" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"type" text NOT NULL,
	"actor" text NOT NULL,
	"agent" text,
	"channel_id" uuid,
	"video_id" uuid,
	"step_kind" "step_kind",
	"step_version" integer,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"read_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "job_run" (
	"job_id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"step_id" uuid,
	"scan_id" uuid,
	"worker_id" text NOT NULL,
	"attempt" integer NOT NULL,
	"phase" text,
	"percent" smallint,
	"agent" text,
	"started_at" timestamp with time zone NOT NULL,
	"seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "job_run_step_id_unique" UNIQUE("step_id"),
	CONSTRAINT "job_run_scan_id_unique" UNIQUE("scan_id"),
	CONSTRAINT "job_run_one_subject" CHECK (("job_run"."step_id" IS NULL) <> ("job_run"."scan_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "worker" (
	"id" text PRIMARY KEY NOT NULL,
	"runtime" text,
	"commit" text,
	"last_seen_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "event" ADD CONSTRAINT "event_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event" ADD CONSTRAINT "event_video_id_video_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."video"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_run" ADD CONSTRAINT "job_run_step_id_step_id_fk" FOREIGN KEY ("step_id") REFERENCES "public"."step"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_run" ADD CONSTRAINT "job_run_scan_id_trend_scan_id_fk" FOREIGN KEY ("scan_id") REFERENCES "public"."trend_scan"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_run" ADD CONSTRAINT "job_run_worker_id_worker_id_fk" FOREIGN KEY ("worker_id") REFERENCES "public"."worker"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "event_video_idx" ON "event" USING btree ("video_id","id");--> statement-breakpoint
CREATE INDEX "event_channel_idx" ON "event" USING btree ("channel_id","id");--> statement-breakpoint
CREATE INDEX "event_type_idx" ON "event" USING btree ("type","id");