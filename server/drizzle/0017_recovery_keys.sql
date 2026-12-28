CREATE TABLE "recovery_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"holder" integer NOT NULL,
	"ed25519_public_key" text NOT NULL,
	"certificate_pem" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"last_checked_at" timestamp with time zone,
	"challenge_nonce" text,
	"challenge_expires_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"retired_at" timestamp with time zone,
	CONSTRAINT "recovery_keys_holder_check" CHECK ("recovery_keys"."holder" in (1, 2)),
	CONSTRAINT "recovery_keys_status_check" CHECK ("recovery_keys"."status" in ('active', 'retired'))
);
--> statement-breakpoint
ALTER TABLE "recovery_keys" ADD CONSTRAINT "recovery_keys_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_keys" ADD CONSTRAINT "recovery_keys_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "recovery_keys_one_active_holder" ON "recovery_keys" USING btree ("org_id","holder") WHERE "recovery_keys"."status" = 'active';--> statement-breakpoint
ALTER TABLE "recovery_keys" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "recovery_keys" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "recovery_keys" AS PERMISSIVE FOR ALL TO public
  USING ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid)
  WITH CHECK ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid);--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "recovery_keys" TO ota_app;
