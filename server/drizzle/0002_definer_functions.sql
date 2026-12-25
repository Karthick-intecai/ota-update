-- The allowlisted SECURITY DEFINER functions (spec 5.8): the few lookups that run before
-- ota.org_id is known, or across organizations. src/db/definer.ts wraps them, and
-- test/db-guard.test.ts fails if any other SECURITY DEFINER function exists.
--
-- Each function is owned by ota_owner (this migration runs as ota_owner), pins search_path,
-- takes the minimum input, returns the minimum columns, and is executable by ota_app only, through
-- an EXECUTE grant.
--
-- Getting past FORCE ROW LEVEL SECURITY: ota_owner is NOBYPASSRLS, so these functions see no
-- tenant row until ota.org_id is set, and most lookups are keyed on something else (a token hash,
-- a slug, a user across organizations, an invitation hash).
--   * Reads go through the definer_select policies below: SELECT only, TO ota_owner only, on the
--     four tables the functions read. ota_app is not a member of ota_owner, so they never apply to
--     the server's own queries. The functions still filter by their own arguments: the policy
--     lets them see rows, it never decides which rows they return.
--   * Writes run under tenant_isolation: the function sets ota.org_id to the organization it is
--     writing into with set_config(..., true). Those functions declare SET ota.org_id = '', so
--     Postgres restores the caller's value when they return and nothing leaks into the caller's
--     transaction. No INSERT/UPDATE policy for ota_owner is needed.
CREATE POLICY "definer_select" ON "organizations" AS PERMISSIVE FOR SELECT TO ota_owner USING (true);--> statement-breakpoint
CREATE POLICY "definer_select" ON "memberships" AS PERMISSIVE FOR SELECT TO ota_owner USING (true);--> statement-breakpoint
CREATE POLICY "definer_select" ON "invitations" AS PERMISSIVE FOR SELECT TO ota_owner USING (true);--> statement-breakpoint
CREATE POLICY "definer_select" ON "ci_tokens" AS PERMISSIVE FOR SELECT TO ota_owner USING (true);--> statement-breakpoint

-- The CI token with this hash, revoked and expired ones included: the caller rejects those.
CREATE FUNCTION auth_resolve_ci_token(p_hash text)
RETURNS TABLE (token_id uuid, org_id uuid, project_id uuid, scopes jsonb,
               expires_at timestamptz, revoked_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT t.id, t.org_id, t.project_id, t.scopes, t.expires_at, t.revoked_at
    FROM ci_tokens t
   WHERE t.token_hash = p_hash
$$;--> statement-breakpoint

-- The organizations the user belongs to, with the user's role in each.
CREATE FUNCTION auth_member_orgs(p_user_id text)
RETURNS TABLE (org_id uuid, public_id text, slug text, name text, role text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT o.id, o.public_id, o.slug, o.name, m.role
    FROM memberships m
    JOIN organizations o ON o.id = m.org_id
   WHERE m.user_id = p_user_id
   ORDER BY o.slug
$$;--> statement-breakpoint

-- The user's membership in the organization with this slug. Zero rows when not a member.
CREATE FUNCTION auth_resolve_membership(p_org_slug text, p_user_id text)
RETURNS TABLE (org_id uuid, role text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT o.id, m.role
    FROM organizations o
    JOIN memberships m ON m.org_id = o.id
   WHERE o.slug = p_org_slug AND m.user_id = p_user_id
$$;--> statement-breakpoint

-- Creates an organization with the user as its owner. A taken slug raises unique_violation.
-- The public ID is `org_` + 26 lowercase base32 characters, as newPublicId() in src/ids.ts makes
-- them: each character is a random byte mod 32. The bytes come from two gen_random_uuid() values
-- (a cryptographic source), skipping bytes 6 and 8, which carry the UUID version and variant bits.
CREATE FUNCTION auth_create_org(p_user_id text, p_name text, p_slug text)
RETURNS TABLE (org_id uuid, public_id text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp SET ota.org_id = ''
AS $$
DECLARE
  v_org_id uuid := gen_random_uuid();
  v_public_id text := 'org_';
  v_bytes bytea := ''::bytea;
  v_uuid bytea;
BEGIN
  FOR i IN 1..2 LOOP
    v_uuid := uuid_send(gen_random_uuid());
    v_bytes := v_bytes || substring(v_uuid FROM 1 FOR 6) || substring(v_uuid FROM 8 FOR 1)
                       || substring(v_uuid FROM 10 FOR 7);
  END LOOP;
  FOR i IN 0..25 LOOP
    v_public_id := v_public_id
      || substr('abcdefghijklmnopqrstuvwxyz234567', get_byte(v_bytes, i) % 32 + 1, 1);
  END LOOP;

  PERFORM set_config('ota.org_id', v_org_id::text, true);
  INSERT INTO organizations (id, public_id, slug, name) VALUES (v_org_id, v_public_id, p_slug, p_name);
  INSERT INTO memberships (org_id, user_id, role) VALUES (v_org_id, p_user_id, 'owner');
  RETURN QUERY SELECT v_org_id, v_public_id;
END
$$;--> statement-breakpoint

-- Accepts the invitation with this token hash for the user. It must be pending (not expired,
-- revoked or accepted) and sent to the user's verified email, compared as lower(trim()).
-- Outcomes: accepted (with the invited role), already_member (with the user's current role;
-- nothing changes, the invitation stays pending) or not_found (org_id and role null).
CREATE FUNCTION auth_accept_invitation(p_token_hash text, p_user_id text, p_verified_email text)
RETURNS TABLE (org_id uuid, role text, outcome text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp SET ota.org_id = ''
AS $$
DECLARE
  v_invitation_id uuid;
  v_org_id uuid;
  v_role text;
BEGIN
  SELECT i.id, i.org_id INTO v_invitation_id, v_org_id
    FROM invitations i
   WHERE i.token_hash = p_token_hash
     AND lower(trim(i.email)) = lower(trim(p_verified_email))
     AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now();
  IF NOT FOUND THEN
    RETURN QUERY SELECT NULL::uuid, NULL::text, 'not_found'::text;
    RETURN;
  END IF;

  -- From here on, write under tenant_isolation in the invitation's organization. Lock the
  -- invitation and check again, so two accepts at once can't both succeed.
  PERFORM set_config('ota.org_id', v_org_id::text, true);
  SELECT i.role INTO v_role
    FROM invitations i
   WHERE i.id = v_invitation_id
     AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT NULL::uuid, NULL::text, 'not_found'::text;
    RETURN;
  END IF;

  INSERT INTO memberships (org_id, user_id, role) VALUES (v_org_id, p_user_id, v_role)
    ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN
    RETURN QUERY
      SELECT v_org_id, m.role, 'already_member'::text
        FROM memberships m
       WHERE m.org_id = v_org_id AND m.user_id = p_user_id;
    RETURN;
  END IF;

  UPDATE invitations i SET accepted_at = now() WHERE i.id = v_invitation_id;
  RETURN QUERY SELECT v_org_id, v_role, 'accepted'::text;
END
$$;--> statement-breakpoint

-- Mirrors a security event into the audit log of each organization the user belongs to (spec
-- 5.7): one audit_events row per membership. details.ip and details.userAgent also fill the
-- row's ip and user_agent. Returns the number of rows written.
CREATE FUNCTION audit_mirror_security_event(p_user_id text, p_action text, p_details jsonb)
RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp SET ota.org_id = ''
AS $$
DECLARE
  v_org_ids uuid[];
  v_org_id uuid;
BEGIN
  SELECT coalesce(array_agg(m.org_id ORDER BY m.org_id), '{}') INTO v_org_ids
    FROM memberships m
   WHERE m.user_id = p_user_id;

  FOREACH v_org_id IN ARRAY v_org_ids LOOP
    PERFORM set_config('ota.org_id', v_org_id::text, true);
    INSERT INTO audit_events (org_id, actor, action, target_type, target_id, changes, ip, user_agent)
    VALUES (v_org_id, jsonb_build_object('type', 'user', 'userId', p_user_id), p_action,
            'user', p_user_id, p_details, p_details ->> 'ip', p_details ->> 'userAgent');
  END LOOP;
  RETURN cardinality(v_org_ids);
END
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION auth_resolve_ci_token(text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION auth_member_orgs(text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION auth_resolve_membership(text, text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION auth_create_org(text, text, text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION auth_accept_invitation(text, text, text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION audit_mirror_security_event(text, text, jsonb) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION auth_resolve_ci_token(text) TO ota_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION auth_member_orgs(text) TO ota_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION auth_resolve_membership(text, text) TO ota_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION auth_create_org(text, text, text) TO ota_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION auth_accept_invitation(text, text, text) TO ota_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION audit_mirror_security_event(text, text, jsonb) TO ota_app;
