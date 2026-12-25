ALTER TABLE "rate_limit_hits" ADD COLUMN "in_flight" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "rate_limit_hits" ADD COLUMN "reserved_at" timestamp with time zone;