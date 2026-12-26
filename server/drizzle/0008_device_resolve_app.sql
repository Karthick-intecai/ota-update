-- Device routes (spec Phase 2.3 §6.1) carry no credential: an Expo or native app only knows its
-- app's public id. This resolves that id to what routing needs (organization, internal id,
-- framework, platforms) so the request can then run under tenant_isolation like any other.
-- Reads pass FORCE ROW LEVEL SECURITY through a definer_select policy (SELECT, TO ota_owner only),
-- as in 0002_definer_functions.sql and 0007_patch_due_orgs.sql.
CREATE POLICY "definer_select" ON "apps" AS PERMISSIVE FOR SELECT TO ota_owner USING (true);--> statement-breakpoint

CREATE FUNCTION device_resolve_app(p_public_id text)
RETURNS TABLE (org_id uuid, app_id uuid, framework text, platforms text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT a.org_id, a.id, a.framework, a.platforms
    FROM apps a
   WHERE a.public_id = p_public_id
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION device_resolve_app(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION device_resolve_app(text) TO ota_app;
