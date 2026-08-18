-- 0000: group roles, schema privileges, session-context helpers.
--
-- Two application-facing group roles (backend spec §1.3):
--   app_role        - tenant-scoped access; every query filtered by RLS on
--                     current_setting('app.tenant_id').
--   superadmin_role - carries grants for the super-admin surface; RLS bypass
--                     itself comes from the BYPASSRLS attribute on the login
--                     role, never from policies.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_role') THEN
    CREATE ROLE app_role NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'superadmin_role') THEN
    CREATE ROLE superadmin_role NOLOGIN;
  END IF;
  -- Dev/test login roles exist in local clusters (db/init/01-roles.sql);
  -- membership grants are skipped cleanly where they don't.
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'lmax_app') THEN
    GRANT app_role TO lmax_app;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'lmax_superadmin') THEN
    GRANT superadmin_role TO lmax_superadmin;
  END IF;
END $$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO app_role, superadmin_role;

-- Fail-closed tenant context: NULL when no context has been set, which makes
-- every RLS predicate filter out every row.
CREATE OR REPLACE FUNCTION app_tenant_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$;

-- Location scoping (backend spec §1.3.4): tenant-wide principals carry no
-- app.location_ids setting (NULL -> unrestricted); location-scoped personas
-- (counter staff, gate validator, theater manager) always have it set.
CREATE OR REPLACE FUNCTION app_has_location_access(loc uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.location_ids', true), '') IS NULL
      OR loc = ANY (string_to_array(current_setting('app.location_ids', true), ',')::uuid[])
$$;

CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;
