CREATE TABLE "ai_probe" (
	"id" smallint PRIMARY KEY NOT NULL,
	"requested_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_usage" (
	"at" timestamp with time zone PRIMARY KEY NOT NULL,
	"limits" jsonb NOT NULL
);
