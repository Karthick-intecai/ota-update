-- Release rules: tenant isolation for the two new tables, today's production rule for existing
-- apps, and the lookup the request guard runs before any tenant transaction.
ALTER TABLE "environment_releasers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "environment_releasers" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "environment_releasers" AS PERMISSIVE FOR ALL TO public
  USING ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid)
  WITH CHECK ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "deployment_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "deployment_requests" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "deployment_requests" AS PERMISSIVE FOR ALL TO public
  USING ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid)
  WITH CHECK ("org_id" = nullif(current_setting('ota.org_id', true), '')::uuid);--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "environment_releasers", "deployment_requests" TO ota_app;--> statement-breakpoint
-- Existing apps keep today's rule: only admins and the owner release to production.
UPDATE "environments" SET "release_access" = 'admins' WHERE "name" = 'production';--> statement-breakpoint
-- Keyed on the organization the guard already resolved, so it reads under tenant_isolation with
-- ota.org_id set to that organization (restored on return by SET ota.org_id = '', as in 0002).
CREATE FUNCTION auth_env_release_rule(
  p_org_id uuid, p_project_slug text, p_app_slug text, p_env text, p_user_id text
)
RETURNS TABLE (release_access text, require_approval boolean, picked boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET ota.org_id = ''
AS $$
BEGIN
  PERFORM set_config('ota.org_id', p_org_id::text, true);
  RETURN QUERY
  SELECT e.release_access, e.require_approval,
         EXISTS (SELECT 1 FROM environment_releasers r
                  WHERE r.environment_id = e.id AND r.user_id = p_user_id)
    FROM projects p
    JOIN apps a ON a.project_id = p.id AND a.org_id = p.org_id
    JOIN environments e ON e.app_id = a.id AND e.org_id = a.org_id
   WHERE p.org_id = p_org_id AND p.slug = p_project_slug AND a.slug = p_app_slug
     AND e.name = p_env;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION auth_env_release_rule(uuid, text, text, text, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION auth_env_release_rule(uuid, text, text, text, text) TO ota_app;
