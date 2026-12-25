-- Row-level security and grants for the server role (spec 5.7, 5.8).
--
-- Wall 2 of tenant isolation: every table with an org_id column has row-level security enabled
-- and FORCEd (so it also binds the owner, ota_owner), with one policy for all commands. A row is
-- visible and writable only when org_id equals the transaction's ota.org_id, which withTenant()
-- sets with set_config(..., true). With no setting the comparison is NULL, so nothing is visible.
-- test/db-guard.test.ts fails if a table with org_id lacks this.
ALTER TABLE "organizations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "organizations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "organizations" AS PERMISSIVE FOR ALL TO public
  USING ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid)
  WITH CHECK ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "memberships" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "memberships" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "memberships" AS PERMISSIVE FOR ALL TO public
  USING ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid)
  WITH CHECK ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "invitations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "invitations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "invitations" AS PERMISSIVE FOR ALL TO public
  USING ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid)
  WITH CHECK ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "projects" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "projects" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "projects" AS PERMISSIVE FOR ALL TO public
  USING ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid)
  WITH CHECK ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "apps" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "apps" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "apps" AS PERMISSIVE FOR ALL TO public
  USING ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid)
  WITH CHECK ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "environments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "environments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "environments" AS PERMISSIVE FOR ALL TO public
  USING ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid)
  WITH CHECK ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "channels" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "channels" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "channels" AS PERMISSIVE FOR ALL TO public
  USING ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid)
  WITH CHECK ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "app_keys" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app_keys" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "app_keys" AS PERMISSIVE FOR ALL TO public
  USING ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid)
  WITH CHECK ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "ci_tokens" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ci_tokens" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "ci_tokens" AS PERMISSIVE FOR ALL TO public
  USING ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid)
  WITH CHECK ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "audit_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audit_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "audit_events" AS PERMISSIVE FOR ALL TO public
  USING ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid)
  WITH CHECK ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid);--> statement-breakpoint
-- ota_app, the role the server connects as, reads and writes every table, except that the audit
-- and security logs are append-only: INSERT and SELECT, never UPDATE, DELETE or TRUNCATE. Tables
-- added by later migrations need their own grants (no default privileges, so nothing is granted
-- by accident).
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ota_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "audit_events", "security_events" FROM ota_app;--> statement-breakpoint
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO ota_app;
