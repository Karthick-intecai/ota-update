-- The membership resolver also returns the organization's name and its "Require 2FA for all
-- members" setting, which the request guard needs before any tenant transaction.
DROP FUNCTION auth_resolve_membership(text, text);--> statement-breakpoint
CREATE FUNCTION auth_resolve_membership(p_org_slug text, p_user_id text)
RETURNS TABLE (org_id uuid, role text, org_name text, require_two_factor boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT o.id, m.role, o.name, o.require_two_factor
    FROM organizations o
    JOIN memberships m ON m.org_id = o.id
   WHERE o.slug = p_org_slug AND m.user_id = p_user_id
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION auth_resolve_membership(text, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION auth_resolve_membership(text, text) TO ota_app;
