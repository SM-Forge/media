ALTER TABLE "autopilot_start" ADD COLUMN "repairs" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "autopilot_start" ADD COLUMN "check_state" text;--> statement-breakpoint
ALTER TABLE "autopilot_start" ADD COLUMN "check_step" text;--> statement-breakpoint
ALTER TABLE "autopilot_start" ADD CONSTRAINT "autopilot_start_repaired_once" CHECK ("autopilot_start"."repairs" between 0 and 1);--> statement-breakpoint
ALTER TABLE "autopilot_start" ADD CONSTRAINT "autopilot_start_check" CHECK (("autopilot_start"."check_state" is null) = ("autopilot_start"."check_step" is null) and "autopilot_start"."check_state" in ('repair', 'asked', 'left_out') and "autopilot_start"."check_step" in ('research', 'final'));