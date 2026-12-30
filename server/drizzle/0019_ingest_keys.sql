-- Phase 3.1 §9: one public, write-only ingest key per app. Crash and error reports authenticate
-- with it alone, so the device resolver below maps a key to its org, project and app.
ALTER TABLE "apps" ADD COLUMN "ingest_key" text;--> statement-breakpoint
-- The owner has no UPDATE policy under FORCE ROW LEVEL SECURITY, so lift it for the back-fill only
-- (the migration runs in one transaction) and put it back straight after.
ALTER TABLE "apps" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- Back-fill existing apps. No pgcrypto here, so the random bytes come from two gen_random_uuid()
-- values per row (strong randomness; the small modulo bias doesn't matter for a public key).
UPDATE "apps" a SET "ingest_key" = k.key
  FROM (
    SELECT x.id, 'oik_' || string_agg(
             substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz',
                    (get_byte(x.b, i) % 62) + 1, 1), '' ORDER BY i) AS key
      FROM (
        SELECT id, decode(replace(gen_random_uuid()::text, '-', '')
                          || replace(gen_random_uuid()::text, '-', ''), 'hex') AS b
          FROM "apps"
      ) x
      CROSS JOIN generate_series(0, 31) AS i
     GROUP BY x.id
  ) k
 WHERE a.id = k.id;--> statement-breakpoint
ALTER TABLE "apps" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "apps" ALTER COLUMN "ingest_key" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "apps" ADD CONSTRAINT "apps_ingest_key_unique" UNIQUE("ingest_key");--> statement-breakpoint

CREATE FUNCTION device_resolve_ingest_key(p_key text)
RETURNS TABLE (org_id uuid, project_id uuid, app_id uuid, public_id text, platforms text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT a.org_id, a.project_id, a.id, a.public_id, a.platforms
    FROM apps a
   WHERE a.ingest_key = p_key
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION device_resolve_ingest_key(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION device_resolve_ingest_key(text) TO ota_app;
