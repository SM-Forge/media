ALTER TABLE "autopilot_channel" ADD COLUMN "planned_through" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "autopilot_channel" ADD COLUMN "pending" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "autopilot_channel" ADD COLUMN "notices" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "autopilot_start" ADD COLUMN "sensitive" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "autopilot_decision_hour_idx" ON "autopilot_decision" USING btree ("channel_id","hour");