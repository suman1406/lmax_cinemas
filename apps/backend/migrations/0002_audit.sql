-- 0002: audit_event — append-only, per-tenant hash chain.
--
-- PRD §8.2/§14 require immutable audit logs for every privileged action.
-- Mutability class AO (spec §1.5): INSERT and SELECT grants only, so neither
-- the application nor a compromised request can rewrite history.
--
-- Tamper evidence is a hash chain: each row stores the previous row's hash for
-- the same tenant, plus its own. Altering a row out of band breaks every
-- subsequent link. The spec (§3.9) flags that if independently verifiable
-- tamper evidence is required instead, that must be confirmed — this is
-- detection, not prevention.
CREATE TABLE audit_event (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id),
  occurred_at        timestamptz NOT NULL DEFAULT now(),
  actor_type         text NOT NULL
                     CHECK (actor_type IN ('CUSTOMER', 'STAFF', 'DEVICE', 'SO', 'SYSTEM')),
  actor_id           uuid,
  location_id        uuid REFERENCES location(id),
  entity_type        text NOT NULL,
  entity_id          uuid,
  action             text NOT NULL,
  before             jsonb,
  after              jsonb,
  reason             text,
  correlation_id     text,
  support_session_id uuid,
  prev_hash          text,
  row_hash           text NOT NULL
);
CREATE INDEX audit_event_tenant_time_idx ON audit_event (tenant_id, occurred_at DESC);
CREATE INDEX audit_event_entity_idx ON audit_event (tenant_id, entity_type, entity_id);
-- Chain head lookup: newest row for a tenant.
CREATE INDEX audit_event_chain_idx ON audit_event (tenant_id, id DESC);

ALTER TABLE audit_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_event FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_event_tenant_isolation ON audit_event
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());

-- AO: no UPDATE, no DELETE. Not granted, therefore impossible.
GRANT SELECT, INSERT ON audit_event TO app_role;
GRANT SELECT, INSERT ON audit_event TO superadmin_role;
