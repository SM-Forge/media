ALTER TABLE "autopilot_start" ADD COLUMN "hour" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "autopilot_start" ADD COLUMN "waits" text;--> statement-breakpoint
ALTER TABLE "autopilot_start" ADD COLUMN "held" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "autopilot_start" ADD COLUMN "refused" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "autopilot_start" ADD COLUMN "yes" jsonb;--> statement-breakpoint
ALTER TABLE "autopilot_start" ADD COLUMN "yes_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "autopilot_start" ADD COLUMN "told" jsonb;--> statement-breakpoint
ALTER TABLE "autopilot_start" ADD COLUMN "told_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "autopilot_start" ADD COLUMN "no_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "autopilot_start" ADD CONSTRAINT "autopilot_start_yes" CHECK (("autopilot_start"."yes" is null) = ("autopilot_start"."yes_at" is null) and ("autopilot_start"."told" is null) = ("autopilot_start"."told_at" is null) and ("autopilot_start"."yes_at" is null or "autopilot_start"."no_at" is null));