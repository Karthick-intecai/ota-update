-- Row-level security and grants for the release pipeline tables (Phase 2.2), same rule as 0001.
ALTER TABLE "blobs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "blobs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "blobs" AS PERMISSIVE FOR ALL TO public
  USING ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid)
  WITH CHECK ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "app_sequences" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app_sequences" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "app_sequences" AS PERMISSIVE FOR ALL TO public
  USING ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid)
  WITH CHECK ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "releases" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "releases" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "releases" AS PERMISSIVE FOR ALL TO public
  USING ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid)
  WITH CHECK ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "release_files" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "release_files" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "release_files" AS PERMISSIVE FOR ALL TO public
  USING ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid)
  WITH CHECK ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "deployments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "deployments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "deployments" AS PERMISSIVE FOR ALL TO public
  USING ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid)
  WITH CHECK ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "patch_jobs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "patch_jobs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "patch_jobs" AS PERMISSIVE FOR ALL TO public
  USING ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid)
  WITH CHECK ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "patches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "patches" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "patches" AS PERMISSIVE FOR ALL TO public
  USING ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid)
  WITH CHECK ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid);--> statement-breakpoint
-- ota_app reads and writes every new table, as 0001 grants for the others (test/db-guard.test.ts).
GRANT SELECT, INSERT, UPDATE, DELETE ON "blobs", "app_sequences", "releases", "release_files", "deployments", "patch_jobs", "patches" TO ota_app;
