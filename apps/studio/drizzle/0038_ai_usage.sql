CREATE TABLE "ai_usage" (
	"at" timestamp with time zone PRIMARY KEY NOT NULL,
	"limits" jsonb NOT NULL
);
