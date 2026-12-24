CREATE TABLE "blind_test" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"language" "language" NOT NULL,
	"entries" jsonb NOT NULL,
	"rounds" jsonb NOT NULL,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "voice_take" ADD COLUMN "blind_test_id" uuid;--> statement-breakpoint
ALTER TABLE "voice_take" ADD COLUMN "round" smallint;--> statement-breakpoint
ALTER TABLE "voice_take" ADD COLUMN "entry" smallint;--> statement-breakpoint
ALTER TABLE "voice_take" ADD CONSTRAINT "voice_take_blind_test_id_blind_test_id_fk" FOREIGN KEY ("blind_test_id") REFERENCES "public"."blind_test"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "voice_take_blind_test_idx" ON "voice_take" USING btree ("blind_test_id");