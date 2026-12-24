CREATE TABLE "voice" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"language" "language" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "voice_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "voice_take" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"voice_id" uuid,
	"language" "language" NOT NULL,
	"text" text NOT NULL,
	"config" jsonb NOT NULL,
	"pace" jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"output" jsonb,
	"failure" jsonb,
	"speech_key" text NOT NULL,
	"audio_asset_id" uuid,
	"speech_asset_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "voice_version" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"voice_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"config" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "voice_version_identity" UNIQUE("voice_id","version"),
	CONSTRAINT "voice_version_positive" CHECK ("voice_version"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "job_run" DROP CONSTRAINT "job_run_one_subject";--> statement-breakpoint
ALTER TABLE "channel" ADD COLUMN "voice_version_id" uuid;--> statement-breakpoint
ALTER TABLE "job_run" ADD COLUMN "take_id" uuid;--> statement-breakpoint
ALTER TABLE "voice_take" ADD CONSTRAINT "voice_take_voice_id_voice_id_fk" FOREIGN KEY ("voice_id") REFERENCES "public"."voice"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_take" ADD CONSTRAINT "voice_take_audio_asset_id_asset_id_fk" FOREIGN KEY ("audio_asset_id") REFERENCES "public"."asset"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_take" ADD CONSTRAINT "voice_take_speech_asset_id_asset_id_fk" FOREIGN KEY ("speech_asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_version" ADD CONSTRAINT "voice_version_voice_id_voice_id_fk" FOREIGN KEY ("voice_id") REFERENCES "public"."voice"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "voice_take_created_idx" ON "voice_take" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "voice_take_speech_idx" ON "voice_take" USING btree ("speech_key");--> statement-breakpoint
ALTER TABLE "channel" ADD CONSTRAINT "channel_voice_version_id_voice_version_id_fk" FOREIGN KEY ("voice_version_id") REFERENCES "public"."voice_version"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_run" ADD CONSTRAINT "job_run_take_id_voice_take_id_fk" FOREIGN KEY ("take_id") REFERENCES "public"."voice_take"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_run" ADD CONSTRAINT "job_run_take_id_unique" UNIQUE("take_id");--> statement-breakpoint
ALTER TABLE "job_run" ADD CONSTRAINT "job_run_one_subject" CHECK (num_nonnulls("job_run"."step_id", "job_run"."scan_id", "job_run"."take_id") = 1);