-- 0003: identity — customers, staff, roles/capabilities, sessions.
--
-- Customers and staff never share a table, a credential model, or a token
-- audience (spec §3.10.10). They have different lifecycles, different
-- account-creation paths (customer self-service vs invite-only, ACC-004) and
-- different personal-data retention. Keeping them apart makes it structurally
-- impossible for a customer record to acquire staff privileges.

-- ── Customers ────────────────────────────────────────────────────────────
CREATE TABLE customer (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id    uuid NOT NULL REFERENCES tenant(id),
  display_name text,
  status       text NOT NULL DEFAULT 'ACTIVE'
               CHECK (status IN ('ACTIVE', 'SUSPENDED', 'DELETED')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX customer_tenant_idx ON customer (tenant_id);
CREATE TRIGGER customer_set_updated_at BEFORE UPDATE ON customer
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE customer ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer FORCE ROW LEVEL SECURITY;
CREATE POLICY customer_tenant_isolation ON customer
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE ON customer TO app_role;
GRANT SELECT ON customer TO superadmin_role;

-- ACC-001: identifier is phone OR email. Both are supported; which one is
-- mandatory is an open PRD question, so neither is required at schema level.
CREATE TABLE customer_identifier (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id   uuid NOT NULL REFERENCES tenant(id),
  customer_id uuid NOT NULL REFERENCES customer(id),
  kind        text NOT NULL CHECK (kind IN ('PHONE', 'EMAIL')),
  value       text NOT NULL,
  verified_at timestamptz,
  is_primary  boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);
-- One account per identifier within a tenant. The same phone number may exist
-- under a different tenant — tenants are separate businesses.
CREATE UNIQUE INDEX customer_identifier_unique
  ON customer_identifier (tenant_id, kind, value);
CREATE UNIQUE INDEX customer_identifier_one_primary
  ON customer_identifier (customer_id) WHERE is_primary;
CREATE INDEX customer_identifier_customer_idx ON customer_identifier (customer_id);

ALTER TABLE customer_identifier ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_identifier FORCE ROW LEVEL SECURITY;
CREATE POLICY customer_identifier_tenant_isolation ON customer_identifier
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());
-- No DELETE grant yet: removing a secondary identifier is a later endpoint.
GRANT SELECT, INSERT, UPDATE ON customer_identifier TO app_role;
GRANT SELECT ON customer_identifier TO superadmin_role;

-- ACC-002: OTP requests and login attempts are rate-limited and
-- abuse-monitored. Attempts and issuance history live here so the limits are
-- enforced against durable state, not process memory.
CREATE TABLE otp_challenge (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id),
  identifier_value text NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('PHONE', 'EMAIL')),
  purpose          text NOT NULL DEFAULT 'LOGIN'
                   CHECK (purpose IN ('LOGIN', 'ADD_IDENTIFIER')),
  customer_id      uuid REFERENCES customer(id),
  code_hash        text NOT NULL,
  expires_at       timestamptz NOT NULL,
  attempts         integer NOT NULL DEFAULT 0,
  consumed_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX otp_challenge_lookup_idx
  ON otp_challenge (tenant_id, kind, identifier_value, created_at DESC);

ALTER TABLE otp_challenge ENABLE ROW LEVEL SECURITY;
ALTER TABLE otp_challenge FORCE ROW LEVEL SECURITY;
CREATE POLICY otp_challenge_tenant_isolation ON otp_challenge
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE ON otp_challenge TO app_role;

-- ── Roles and capabilities ───────────────────────────────────────────────
-- Capability keys are global platform vocabulary (spec: capability(key)), so
-- this table is not tenant-scoped. Roles ARE tenant-scoped: each tenant gets
-- its own role rows, so one tenant's role edits cannot affect another's.
CREATE TABLE capability (
  key         text PRIMARY KEY,
  description text NOT NULL
);
GRANT SELECT ON capability TO app_role, superadmin_role;

CREATE TABLE role (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id  uuid NOT NULL REFERENCES tenant(id),
  key        text NOT NULL,
  name       text NOT NULL,
  -- Which roles require MFA is an OPEN DECISION: ACC-005 mandates it for
  -- super-admin, while PRD §14 says "privileged roles" without defining them.
  -- Spec §2.2 proposes LMAX admin + theater manager and asks for confirmation.
  -- Storing it per role keeps that answer configuration, not code.
  requires_mfa boolean NOT NULL DEFAULT false,
  is_system    boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX role_key_unique ON role (tenant_id, key);

ALTER TABLE role ENABLE ROW LEVEL SECURITY;
ALTER TABLE role FORCE ROW LEVEL SECURITY;
CREATE POLICY role_tenant_isolation ON role
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());
-- Role definitions are managed by super-admin (role.manage); the tenant-scoped
-- application only reads them.
GRANT SELECT ON role TO app_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON role TO superadmin_role;

CREATE TABLE role_capability (
  role_id        uuid NOT NULL REFERENCES role(id) ON DELETE CASCADE,
  capability_key text NOT NULL REFERENCES capability(key),
  tenant_id      uuid NOT NULL REFERENCES tenant(id),
  PRIMARY KEY (role_id, capability_key)
);

ALTER TABLE role_capability ENABLE ROW LEVEL SECURITY;
ALTER TABLE role_capability FORCE ROW LEVEL SECURITY;
CREATE POLICY role_capability_tenant_isolation ON role_capability
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT ON role_capability TO app_role;
GRANT SELECT, INSERT, DELETE ON role_capability TO superadmin_role;

-- ── Staff ────────────────────────────────────────────────────────────────
-- kind distinguishes LMAX tenant staff from Second Origin operators; they use
-- separate token audiences (spec §1.2) even though both are staff_user rows.
CREATE TABLE staff_user (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id  uuid NOT NULL REFERENCES tenant(id),
  kind       text NOT NULL CHECK (kind IN ('LMAX', 'SO')),
  email      text NOT NULL,
  name       text NOT NULL,
  -- INVITED until the invite is accepted: ACC-004 makes invitation the only
  -- account-creation path, so an account exists before it has a credential.
  status     text NOT NULL DEFAULT 'INVITED'
             CHECK (status IN ('INVITED', 'ACTIVE', 'SUSPENDED', 'REVOKED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX staff_user_email_unique ON staff_user (tenant_id, lower(email));
CREATE TRIGGER staff_user_set_updated_at BEFORE UPDATE ON staff_user
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE staff_user ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_user FORCE ROW LEVEL SECURITY;
CREATE POLICY staff_user_tenant_isolation ON staff_user
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE ON staff_user TO app_role;
GRANT SELECT, INSERT, UPDATE ON staff_user TO superadmin_role;

CREATE TABLE staff_credential (
  staff_user_id       uuid PRIMARY KEY REFERENCES staff_user(id),
  tenant_id           uuid NOT NULL REFERENCES tenant(id),
  password_hash       text NOT NULL,
  -- A REFERENCE to a secret, not the secret: PRD §8.2 requires gateway and
  -- similar secrets in secret storage. In development the reference is an
  -- inline value; production resolves it through the secret manager.
  totp_secret_ref     text,
  mfa_enrolled_at     timestamptz,
  password_changed_at timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER staff_credential_set_updated_at BEFORE UPDATE ON staff_credential
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE staff_credential ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_credential FORCE ROW LEVEL SECURITY;
CREATE POLICY staff_credential_tenant_isolation ON staff_credential
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE ON staff_credential TO app_role;

-- ACC-003: role, tenant and location scopes on every staff account.
CREATE TABLE staff_role (
  staff_user_id uuid NOT NULL REFERENCES staff_user(id),
  role_id       uuid NOT NULL REFERENCES role(id),
  tenant_id     uuid NOT NULL REFERENCES tenant(id),
  location_ids  uuid[] NOT NULL DEFAULT '{}',
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (staff_user_id, role_id)
);

ALTER TABLE staff_role ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_role FORCE ROW LEVEL SECURITY;
CREATE POLICY staff_role_tenant_isolation ON staff_role
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, DELETE ON staff_role TO app_role;

-- ACC-004: the ONLY account-creation path for staff. There is no signup route.
CREATE TABLE staff_invite (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id    uuid NOT NULL REFERENCES tenant(id),
  staff_user_id uuid NOT NULL REFERENCES staff_user(id),
  email        text NOT NULL,
  -- Only the hash is stored. A leaked database therefore does not yield usable
  -- invite links; the same reasoning applies to refresh tokens below.
  token_hash   text NOT NULL,
  expires_at   timestamptz NOT NULL,
  accepted_at  timestamptz,
  invited_by   uuid REFERENCES staff_user(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX staff_invite_token_unique ON staff_invite (token_hash);
CREATE INDEX staff_invite_staff_idx ON staff_invite (staff_user_id);

ALTER TABLE staff_invite ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_invite FORCE ROW LEVEL SECURITY;
CREATE POLICY staff_invite_tenant_isolation ON staff_invite
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE ON staff_invite TO app_role;

-- ── Sessions ─────────────────────────────────────────────────────────────
-- One row per issued refresh token. Access tokens are stateless JWTs and are
-- NOT stored; the session row is what makes revocation (ACC-006) possible.
CREATE TABLE session (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id      uuid NOT NULL REFERENCES tenant(id),
  principal_type text NOT NULL CHECK (principal_type IN ('CUSTOMER', 'STAFF', 'DEVICE')),
  principal_id   uuid NOT NULL,
  audience       text NOT NULL CHECK (audience IN ('customer', 'staff', 'device', 'so')),
  refresh_hash   text NOT NULL,
  device_info    jsonb NOT NULL DEFAULT '{}'::jsonb,
  expires_at     timestamptz NOT NULL,
  revoked_at     timestamptz,
  revoked_reason text,
  -- Refresh rotation: the successor session issued when this token was used.
  -- A second use of an already-rotated token means the token leaked, and is
  -- treated as theft (see AuthSessionService).
  rotated_to     uuid REFERENCES session(id),
  last_used_at   timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX session_refresh_hash_unique ON session (refresh_hash);
CREATE INDEX session_principal_idx ON session (principal_id, revoked_at);

ALTER TABLE session ENABLE ROW LEVEL SECURITY;
ALTER TABLE session FORCE ROW LEVEL SECURITY;
CREATE POLICY session_tenant_isolation ON session
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE ON session TO app_role;
