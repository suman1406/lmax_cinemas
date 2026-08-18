-- 0001: tenancy — tenant, tenant_domain, location.
-- Policies and grants live in the SAME migration as the table (schema-wide
-- rule: a T table without its RLS policy must never exist, spec §3.10.1).

-- tenant ---------------------------------------------------------------
CREATE TABLE tenant (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  name       text NOT NULL,
  status     text NOT NULL DEFAULT 'ACTIVE'
             CHECK (status IN ('ACTIVE', 'SUSPENDED')),
  settings   jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER tenant_set_updated_at BEFORE UPDATE ON tenant
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE tenant ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant FORCE ROW LEVEL SECURITY;
-- An app principal sees exactly its own tenant row.
CREATE POLICY tenant_self ON tenant
  USING (id = app_tenant_id());
GRANT SELECT ON tenant TO app_role;
GRANT SELECT, INSERT, UPDATE ON tenant TO superadmin_role;

-- tenant_domain --------------------------------------------------------
CREATE TABLE tenant_domain (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id  uuid NOT NULL REFERENCES tenant(id),
  host       text NOT NULL,
  is_primary boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX tenant_domain_host_key ON tenant_domain (lower(host));
CREATE INDEX tenant_domain_tenant_idx ON tenant_domain (tenant_id);

ALTER TABLE tenant_domain ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_domain FORCE ROW LEVEL SECURITY;
-- Deliberate exception (spec §1.3.3): public routes resolve tenant FROM the
-- request host BEFORE any tenant context exists, so reads are unrestricted.
-- Host->tenant mappings are not tenant-confidential; writes are super-admin
-- only (app_role holds no INSERT/UPDATE/DELETE grant).
CREATE POLICY tenant_domain_read ON tenant_domain
  FOR SELECT USING (true);
GRANT SELECT ON tenant_domain TO app_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON tenant_domain TO superadmin_role;

-- location -------------------------------------------------------------
CREATE TABLE location (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id  uuid NOT NULL REFERENCES tenant(id),
  name       text NOT NULL,
  address    jsonb NOT NULL DEFAULT '{}'::jsonb,
  timezone   text NOT NULL DEFAULT 'Asia/Kolkata',
  contact    jsonb NOT NULL DEFAULT '{}'::jsonb,
  policies   jsonb NOT NULL DEFAULT '{}'::jsonb,
  status     text NOT NULL DEFAULT 'ACTIVE'
             CHECK (status IN ('ACTIVE', 'INACTIVE')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX location_tenant_idx ON location (tenant_id);
CREATE TRIGGER location_set_updated_at BEFORE UPDATE ON location
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE location ENABLE ROW LEVEL SECURITY;
ALTER TABLE location FORCE ROW LEVEL SECURITY;
-- The location LIST is tenant-scoped only: discovery is public within a
-- tenant (CUS-005). Row-level location scoping via app_has_location_access()
-- applies to L tables (screen, seat, show, ...) in later migrations.
CREATE POLICY location_tenant_isolation ON location
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE ON location TO app_role;
GRANT SELECT, INSERT, UPDATE ON location TO superadmin_role;
