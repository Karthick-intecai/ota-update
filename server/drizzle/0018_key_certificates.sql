ALTER TABLE "app_keys" ADD COLUMN "serial" integer;--> statement-breakpoint
ALTER TABLE "app_keys" ADD COLUMN "key_certificate" text;--> statement-breakpoint
ALTER TABLE "app_keys" ADD COLUMN "key_certificate_signature" text;--> statement-breakpoint
ALTER TABLE "app_keys" ADD COLUMN "certificate_chain_pem" text;--> statement-breakpoint
ALTER TABLE "app_keys" ADD COLUMN "certificate_not_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app_keys" ADD COLUMN "certified_by_holder" integer;--> statement-breakpoint
ALTER TABLE "app_keys" ADD CONSTRAINT "app_keys_serial_check" CHECK ("app_keys"."serial" is null or "app_keys"."serial" >= 1);