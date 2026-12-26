ALTER TABLE "job_run" DROP CONSTRAINT "job_run_step_id_unique";--> statement-breakpoint
ALTER TABLE "step" ADD COLUMN "draft" jsonb;