CREATE TABLE "channel_reference" (
	"asset_id" uuid PRIMARY KEY NOT NULL,
	"channel_id" uuid NOT NULL,
	"name" text NOT NULL,
	"measures" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "style_run" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_id" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"input" jsonb NOT NULL,
	"guide" jsonb,
	"failure" jsonb,
	"decision" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "job_run" DROP CONSTRAINT "job_run_one_subject";--> statement-breakpoint
ALTER TABLE "job_run" ADD COLUMN "style_run_id" uuid;--> statement-breakpoint
ALTER TABLE "channel_reference" ADD CONSTRAINT "channel_reference_asset_id_asset_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."asset"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_reference" ADD CONSTRAINT "channel_reference_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "style_run" ADD CONSTRAINT "style_run_channel_id_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channel"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "channel_reference_channel_idx" ON "channel_reference" USING btree ("channel_id","created_at");--> statement-breakpoint
CREATE INDEX "style_run_channel_idx" ON "style_run" USING btree ("channel_id","created_at");--> statement-breakpoint
ALTER TABLE "job_run" ADD CONSTRAINT "job_run_style_run_id_style_run_id_fk" FOREIGN KEY ("style_run_id") REFERENCES "public"."style_run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_run" ADD CONSTRAINT "job_run_style_run_id_unique" UNIQUE("style_run_id");--> statement-breakpoint
ALTER TABLE "job_run" ADD CONSTRAINT "job_run_one_subject" CHECK (num_nonnulls("job_run"."step_id", "job_run"."scan_id", "job_run"."take_id", "job_run"."style_run_id") = 1);