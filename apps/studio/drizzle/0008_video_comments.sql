CREATE TABLE "video_comment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"video_id" uuid NOT NULL,
	"step_id" uuid NOT NULL,
	"at_ms" integer NOT NULL,
	"text" text NOT NULL,
	"context" jsonb NOT NULL,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "video_comment_at_positive" CHECK ("video_comment"."at_ms" >= 0)
);
--> statement-breakpoint
ALTER TABLE "video_comment" ADD CONSTRAINT "video_comment_video_id_video_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."video"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "video_comment" ADD CONSTRAINT "video_comment_step_id_step_id_fk" FOREIGN KEY ("step_id") REFERENCES "public"."step"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "video_comment_video_idx" ON "video_comment" USING btree ("video_id","at_ms");