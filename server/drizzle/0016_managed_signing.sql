ALTER TABLE "app_keys" ADD COLUMN "custody" text DEFAULT 'customer' NOT NULL;--> statement-breakpoint
ALTER TABLE "app_keys" ADD COLUMN "certificate_pem" text;--> statement-breakpoint
ALTER TABLE "app_keys" ADD CONSTRAINT "app_keys_custody_check" CHECK ("app_keys"."custody" in ('managed', 'customer'));