CREATE TABLE "release_devices" (
	"org_id" uuid NOT NULL,
	"release_id" uuid NOT NULL,
	"device_id" text NOT NULL,
	"offered_at" timestamp with time zone,
	"running_at" timestamp with time zone,
	"failed_at" timestamp with time zone,
	CONSTRAINT "release_devices_pk" PRIMARY KEY("release_id","device_id")
);
--> statement-breakpoint
CREATE TABLE "release_downloads" (
	"org_id" uuid NOT NULL,
	"release_id" uuid NOT NULL,
	"day" date NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "release_downloads_pk" PRIMARY KEY("release_id","day")
);
--> statement-breakpoint
ALTER TABLE "app_sequences" ALTER COLUMN "next_sequence" SET DEFAULT 2;--> statement-breakpoint
ALTER TABLE "release_devices" ADD CONSTRAINT "release_devices_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_devices" ADD CONSTRAINT "release_devices_release_fk" FOREIGN KEY ("release_id","org_id") REFERENCES "public"."releases"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_downloads" ADD CONSTRAINT "release_downloads_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_downloads" ADD CONSTRAINT "release_downloads_release_fk" FOREIGN KEY ("release_id","org_id") REFERENCES "public"."releases"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "release_devices_device_idx" ON "release_devices" USING btree ("org_id","device_id");--> statement-breakpoint
CREATE INDEX "release_files_org_sha256_idx" ON "release_files" USING btree ("org_id","sha256");--> statement-breakpoint
-- Row-level security and grants for the funnel tables (Phase 2.6), same rule as 0001 and 0006.
ALTER TABLE "release_devices" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "release_devices" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "release_devices" AS PERMISSIVE FOR ALL TO public
  USING ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid)
  WITH CHECK ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "release_downloads" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "release_downloads" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "release_downloads" AS PERMISSIVE FOR ALL TO public
  USING ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid)
  WITH CHECK ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid);--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "release_devices", "release_downloads" TO ota_app;--> statement-breakpoint
-- The daily cleanup's one cross-organization lookup (spec §8.9): which organizations have funnel
-- rows older than the retention. It returns organization ids only; the cleanup then deletes inside
-- an org-scoped transaction under tenant_isolation, as the patch worker does with patch_due_orgs.
CREATE POLICY "definer_select" ON "release_devices" AS PERMISSIVE FOR SELECT TO ota_owner USING (true);--> statement-breakpoint
CREATE POLICY "definer_select" ON "release_downloads" AS PERMISSIVE FOR SELECT TO ota_owner USING (true);--> statement-breakpoint
CREATE FUNCTION funnel_cleanup_orgs(p_days int)
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT d.org_id FROM release_devices d
   WHERE coalesce(d.offered_at, d.running_at, d.failed_at) < now() - make_interval(days => greatest(p_days, 1))
  UNION
  SELECT w.org_id FROM release_downloads w WHERE w.day < current_date - greatest(p_days, 1)
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION funnel_cleanup_orgs(int) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION funnel_cleanup_orgs(int) TO ota_app;
