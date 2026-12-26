-- The patch worker's one cross-organization lookup (spec §6.6): which organizations have work due
-- (a queued patch job whose run_after has passed, or a draft past expires_at). It returns
-- organization ids only, never job or release data; the worker then opens an org-scoped
-- transaction and does everything else under tenant_isolation.
-- Reads pass FORCE ROW LEVEL SECURITY through definer_select policies (SELECT, TO ota_owner only),
-- as in 0002_definer_functions.sql.
CREATE POLICY "definer_select" ON "patch_jobs" AS PERMISSIVE FOR SELECT TO ota_owner USING (true);--> statement-breakpoint
CREATE POLICY "definer_select" ON "releases" AS PERMISSIVE FOR SELECT TO ota_owner USING (true);--> statement-breakpoint

CREATE FUNCTION patch_due_orgs(p_max int)
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT due.org_id FROM (
    SELECT j.org_id FROM patch_jobs j WHERE j.status = 'queued' AND j.run_after <= now()
    UNION
    SELECT r.org_id FROM releases r WHERE r.status = 'draft' AND r.expires_at <= now()
  ) due
  LIMIT greatest(p_max, 0)
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION patch_due_orgs(int) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION patch_due_orgs(int) TO ota_app;
